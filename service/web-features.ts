// Stage 4: a service-only web view of the owner-local kept Feature. It never
// invokes a host window action or binds, cancels or detaches a native view.
// The owner catalog is authoritative even when a native view is unresolved.
import { featureCatalog, verifiedFeatureTaskScope } from './feature-catalog.ts';
import { REMOTE_FEATURES_ENABLED, REMOTE_FEATURES_GATED, RemoteFeatureLaunch, linkedFeatureScope, newFeatureIntent } from '../core/feature-launch.js';
import { expectedStamp, remoteChatIo, remoteTerminal, sameSession, remoteFailure, REMOTE_UNREADY } from '../core/remote-session.js';
import { featureRoute, parseFeatureRoute, featureTarget, type FeatureTarget, type FeatureRef } from '../web/shared/feature-route.ts';
import { liveTaskTerminal, sameFeatureBinding, featureTaskBinding } from '../core/task-owner.js';
import { FIND } from '../core/chat-log.js';
import { exec } from './model.ts';
import type { Hub } from './hub.ts';
import type { Compat } from './compat.ts';
import type { PlaceTab, Chat } from '../web/shared/types.ts';

const same = (a: any,b: any) => JSON.stringify(a) === JSON.stringify(b);
const place = (s: FeatureTarget) => `${s.machine}/${s.space}`;
const uuid = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
const message = (e: unknown) => e instanceof Error ? e.message : String(e);
type Listing = { scope: FeatureTarget; status: string; stale: boolean; error?: string; features: any[] | null };
type Verified = Awaited<ReturnType<RemoteFeatureLaunch['verifiedOwner']>>;
type Entry = { ref: FeatureRef; row: any; live?: Verified; taskScope?: Awaited<ReturnType<typeof verifiedFeatureTaskScope>>; error?: string };

function checkedHC(hub: Hub, epoch: number) {
  return async (args: string[]) => {
    if (!hub.connected || hub.connectionEpoch !== epoch) return remoteFailure();
    try {
      const result = args[0] === 'machine' ? await hub.call('machine.list') : args[0] === 'get' ? await hub.call('terminal.get',{terminal:args[1]}) : null;
      if (!result || hub.connectionEpoch !== epoch) return remoteFailure();
      return {code:0,stdout:JSON.stringify(result),stderr:''};
    } catch { return remoteFailure(); }
  };
}

export function webFeatures(hub: Hub, compat: Compat, changed: () => void, allowed:()=>boolean = ()=>true) {
  if (!REMOTE_FEATURES_ENABLED) return null;
  const catalog = featureCatalog(hub);
  return new WebFeatures(compat, () => {
    const epoch = hub.connectionEpoch;
    return new RemoteFeatureLaunch({catalog,hc:checkedHC(hub,epoch),
      exec:async (machine: string,args: string[]) => {
        if (!hub.connected || epoch !== hub.connectionEpoch) return remoteFailure();
        const r = await exec(hub,['sh','-c','exec "$HOME/.local/bin/herdr-task" "$@"','feature-recover',...args.slice(1)],machine,35);
        return epoch === hub.connectionEpoch ? r : remoteFailure();
      },sessionPath:async (t: any,link: any) => {
        const r = await exec(hub,['sh','-c',FIND,'chat',t.foreground.name === 'codex' ? 'codex' : 'claude',String(t.foreground.pid)],link.machine);
        if (r.code || epoch !== hub.connectionEpoch) throw new Error(REMOTE_UNREADY);
        return r.stdout.trim().split('\n').pop();
      }});
  },changed,() => hub.connected && allowed());
}

// Only the production factory checks the static gate. Tests instantiate this
// controller with isolated transports, not a request field or runtime toggle.
export class WebFeatures {
  private listings = new Map<string,Listing>();
  private entries = new Map<string,Entry>();
  private pending = new Map<string,Promise<unknown>>();
  private refreshes = new Map<string,Promise<void>>();
  private prepared = new Map<string,{ request:string; intent:any; input:string }>();
  private visible = new Map<string,FeatureTarget>();
  private connected = new Set<string>();
  private scopeEpochs = new Map<string,number>();
  constructor(private compat: Compat, private controller: () => RemoteFeatureLaunch, private changed: () => void, private enabled = () => true) {}

  // Scopes are taken from the service's selected layout + observed link,
  // never learned from the row or allowed to be chosen by arbitrary client IO.
  observe(spaces: {id:string;machine?:string|null}[], machines: {name:string;state:string;coreId?:string}[]) {
    const next = new Map<string,FeatureTarget>(), online=new Set<string>();
    for (const s of spaces) {
      if (!s.machine) continue;
      const m = machines.find(m => m.name === s.machine);
      const scope = {machine:s.machine,owner:m?.coreId,space:s.id.split('/').pop()};
      if (!featureTarget(scope) || place(scope) !== s.id) continue;
      next.set(s.id,scope);
      if (m?.state === 'connected' && this.enabled()) online.add(this.scopeKey(scope));
      else if(this.connected.has(this.scopeKey(scope))||!this.listings.has(this.scopeKey(scope)))this.offline(scope);
    }
    for(const old of this.visible.values())if(!same(next.get(place(old)),old))this.offline(old);
    this.visible = next;this.connected=online;
  }
  private scopeKey(s: FeatureTarget) { return featureRoute({...s,id:'list'}); }
  private offline(s: FeatureTarget) {
    const k = this.scopeKey(s), old = this.listings.get(k);
    this.scopeEpochs.set(k,(this.scopeEpochs.get(k)??0)+1);
    this.listings.set(k,{scope:s,status:'offline',stale:true,features:old?.features??null,error:'Owner is offline; last known Features are retained.'});
    for (const e of this.entries.values()) if (this.scopeKey(e.ref) === k) { e.live=undefined; e.taskScope=undefined; e.error='Owner offline'; }
  }
  scope(id: string) { return this.visible.get(id); }
  listing(id: string) {
    const s = this.scope(id); if (!s) return undefined;
    const l = this.listings.get(this.scopeKey(s));
    return {target:s,status:l?.status??'unknown',stale:l?.stale??true,error:l?.error};
  }
  private async target(s: FeatureTarget, c: RemoteFeatureLaunch) {
    if (!this.enabled() || !featureTarget(s) || !this.connected.has(this.scopeKey(s)) || !same(this.visible.get(place(s)),s)) throw new Error('The selected Feature owner or space is unavailable or changed.');
    const sp = this.compat.spaceOf(place(s));
    if (!sp || !same(await linkedFeatureScope(c.io.hc,sp),s) || !same(this.visible.get(place(s)),s) || !this.connected.has(this.scopeKey(s))) throw new Error('The selected Feature owner changed.');
    return s;
  }
  entry(key: string) { const e=this.entries.get(key); return e && same(this.visible.get(place(e.ref)),{machine:e.ref.machine,owner:e.ref.owner,space:e.ref.space}) ? e : undefined; }
  private async resolve(key: string, c: RemoteFeatureLaunch) {
    const ref=parseFeatureRoute(key); if (!ref) throw new Error('Invalid Feature route.');
    const {id,...s}=ref; await this.target(s,c); return {ref,s,id};
  }
  async refresh(scope: FeatureTarget) {
    const k=this.scopeKey(scope), busy=this.refreshes.get(k); if(busy)return busy;
    const epoch=this.scopeEpochs.get(k)??0;
    const current=()=>same(this.visible.get(place(scope)),scope)&&(this.scopeEpochs.get(k)??0)===epoch;
    const work=(async()=>{
      const c=this.controller();
      let listing: Listing;
      try { await this.target(scope,c); const r=await c.list(scope); listing={...r,scope}; }
      catch(e) { listing={scope,status:'offline',stale:true,features:this.listings.get(k)?.features??null,error:message(e)}; }
      if(!current())return;
      const old=this.listings.get(k);
      // Only an authoritative successful list may remove known rows. An
      // unsupported/failed helper can lack its own cache (stale:false).
      if(listing.status!=='ok'||listing.stale)listing={...listing,stale:true,features:old?.features??listing.features??null};
      const found=new Set<string>(), next=new Map<string,Entry>();
      for (const row of listing.features??[]) {
        if (!row.creation) continue; // legacy/misplaced records are not native owner launches
        const ref={...scope,id:row.id},key=featureRoute(ref); found.add(key);
        const e:Entry={ref,row};
        if(!listing.stale && row.launch?.request) {
          try {
            // Observe only; no recovery, prompts or native view mutation here.
            e.live=await c.verifiedOwner(scope,row.id,row.launch.request,null,true);
            e.row=e.live.record;
            e.taskScope=await verifiedFeatureTaskScope(c,scope,row.id,row.launch.request);
            if(e.taskScope.address!==e.live.address||!sameFeatureBinding(e.taskScope.featureOwner,featureTaskBinding(scope,e.live.record)))throw new Error('Feature task owner changed.');
          } catch(err) { e.live=undefined; e.taskScope=undefined; e.error=message(err); }
        } else if(listing.stale)e.error=listing.error??'Owner unavailable';
        if(!current())return;
        next.set(key,e);
      }
      if(!current())return;
      this.listings.set(k,listing);
      if(listing.stale)for(const e of this.entries.values())if(this.scopeKey(e.ref)===k){e.live=undefined;e.taskScope=undefined;e.error=listing.error??'Owner unavailable';}
      for(const [key,e] of next)this.entries.set(key,e);
      if(!listing.stale)for(const [key,e] of this.entries)if(this.scopeKey(e.ref)===k&&!found.has(key))this.entries.delete(key);
      this.changed();
    })();
    this.refreshes.set(k,work); try { await work; } finally { if(this.refreshes.get(k)===work)this.refreshes.delete(k); }
  }
  refreshAll() { for(const s of this.visible.values())if(this.connected.has(this.scopeKey(s)))void this.refresh(s); }
  private async refreshAfter(scope:FeatureTarget) {
    const k=this.scopeKey(scope);
    this.scopeEpochs.set(k,(this.scopeEpochs.get(k)??0)+1);
    for(const e of this.entries.values())if(this.scopeKey(e.ref)===k){e.live=undefined;e.taskScope=undefined;}
    await this.refreshes.get(k);await this.refresh(scope);
  }
  tabs(id:string): PlaceTab[] {
    return [...this.entries.entries()].filter(([k,e])=>place(e.ref)===id&&this.entry(k)).map(([key,e])=>({
      term:key,name:e.row.name,named:true,prog:'Feature Assistant',where:e.row.folder,cli:e.row.kind??e.row.launch?.kind??e.row.settings?.agent??'codex',
      state:e.live?.terminal.status?.state??'idle',feature:{status:e.row.status,state:e.live?'running':e.row.launch?.state==='stopped'?'stopped':e.error?'unavailable':e.row.launch?.state??'not-started',error:e.error,stale:this.listings.get(this.scopeKey(e.ref))?.stale??true},
      ...(e.taskScope?{reviewScope:{...e.taskScope,name:e.row.name}}:{})
    }));
  }
  addr(key:string) { const e=this.entry(key);return this.enabled()&&e&&this.connected.has(this.scopeKey(e.ref))?e.live?.address??null:null; }
  taskScope(key:string) { return this.entry(key)?.taskScope; }
  unavailable(key:string): Chat { const e=this.entry(key); return {key,cli:e?.row.kind??'',messages:[],remote:true,notice:'remote-unready',note:e?.error??'The saved Feature is not ready. Reopen its exact conversation.',working:false}; }
  async verify(key:string, reader?:any) {
    const selected=parseFeatureRoute(key);
    if(!selected)throw new Error('Invalid Feature route.');
    const k=this.scopeKey(selected), epoch=this.scopeEpochs.get(k)??0;
    const c=this.controller(), {ref,s,id}=await this.resolve(key,c), e=this.entry(key);
    if(!e?.row.launch?.request)throw new Error('This Feature has no verified launch claim.');
    const before=reader&&[reader.path,reader.pid,reader.historyKey,reader.epoch];
    const live=await c.verifiedOwner(s,id,e.row.launch.request,null,true);
    if(!this.enabled() || epoch!==(this.scopeEpochs.get(k)??0) || !same(this.entry(key)?.ref,ref) || !this.connected.has(this.scopeKey(s)) || e.row.creation!==live.record.creation || (e.row.session && live.record.session!==e.row.session) ||
      (reader && (!same(before,[reader.path,reader.pid,reader.historyKey,reader.epoch])||!reader.path || reader.pid!==live.stamp.foreground || !sameSession(live.record.kind,live.record.log,reader.path))))throw new Error(REMOTE_UNREADY);
    return live;
  }
  async delivery(key:string,hub:Hub,reader:any,history:string,claim=()=>{}) {
    const ref=parseFeatureRoute(key);
    if(!ref || !reader?.historyKey || history!==reader.historyKey)throw new Error(REMOTE_UNREADY);
    const k=this.scopeKey(ref), scopeEpoch=this.scopeEpochs.get(k)??0, epoch=hub.connectionEpoch;
    const readerIdentity=()=>[reader.kind,reader.path,reader.pid,reader.historyKey,reader.epoch];
    const original=readerIdentity();
    const selected=()=>hub.connected&&epoch===hub.connectionEpoch&&this.enabled()&&
      this.connected.has(k)&&scopeEpoch===(this.scopeEpochs.get(k)??0)&&
      same(this.entry(key)?.ref,ref)&&same(readerIdentity(),original);
    const live=await this.verify(key,reader), address=live.address;
    if(!selected())throw new Error(REMOTE_UNREADY);
    const io=remoteChatIo({hc:checkedHC(hub,epoch),send:(a:string,text:string,condition:'idle'|'working')=>{
      if(!selected())return Promise.resolve(remoteFailure());
      // The service records the exact outbox intent before crossing the
      // conditional input boundary. A missing receipt must not replay it.
      claim();
      return hub.send(a,text,condition);
    },sleep:(ms:number)=>Bun.sleep(ms),status:()=>hub.terminals.get(address)?.status?.state??null,
      checkSession:async()=>{if(!selected())return false;const now=await this.verify(key,reader);return selected()&&now.address===address&&same(now.stamp,live.stamp)&&same(now.record.sessionOwner,live.record.sessionOwner);}},address,live.record.kind,expectedStamp(live.terminal));
    await io.verify(); return {address,io};
  }
  async verifyTask(machine:string,expected:any) {
    const ref={machine,owner:expected.owner,space:expected.space,id:expected.feature}, key=featureRoute(ref);
    const c=this.controller(),{s,id}=await this.resolve(key,c);
    const taskScope=await verifiedFeatureTaskScope(c,s,id,expected.request);
    if(!sameFeatureBinding(taskScope.featureOwner,expected))throw new Error('The Feature task owner changed.');
    return taskScope;
  }
  async verifyWorker(taskId:string) {
    const task=this.compat.taskOf(taskId), row=this.compat.taskRow(taskId);
    if(!task?.machine||!task.featureOwner||!row?.worker)throw new Error('No exact Feature worker.');
    await this.verifyTask(task.machine,task.featureOwner);
    const c=this.controller(), live=await remoteTerminal(c.io.hc,row.worker);
    if(live.link.id!==task.featureOwner.owner || !live.stamp.kind || !liveTaskTerminal(live.t,{machine:task.machine,slug:row.slug,id:row.id,folder:row.folder},row) || this.compat.taskRow(taskId)?.worker!==row.worker||this.compat.taskOf(taskId)?.key!==task.key||!sameFeatureBinding(this.compat.taskOf(taskId)?.featureOwner,task.featureOwner))throw new Error('The selected worker changed.');
    return {address:row.worker,stamp:live.stamp,terminal:live.t};
  }
  async action(b:any) {
    const c=this.controller();
    if(b.type==='feature-list') { await this.target(b.target,c); await this.refresh(b.target); return {ok:true}; }
    if(b.type==='feature-create') {
      const s=await this.target(b.target,c);
      if(!uuid(b.id)||!uuid(b.request)||b.id===b.request)throw new Error('Invalid Feature create intent.');
      const key=featureRoute({...s,id:b.id});
      if(typeof b.name!=='string'||b.name.length>80)throw new Error('Use a Feature name of up to 80 characters.');
      const input=JSON.stringify([b.name,b.source??null]);
      return this.exclusive(key,async()=>{
        await c.requireCapability(s,true);
        // A lost create reply is reconciled by the durable request in the
        // exact row, not by re-reading a newer source conversation.
        let row:any;
        try { row=await c.get(s,b.id); } catch(e:any) { if(e.code!=='not-found')throw e; }
        if(row) {
          if(row.launchIntent!==b.request)throw new Error('The Feature belongs to a different create intent.');
        } else {
          let prepared=this.prepared.get(key);
          if(prepared && (prepared.request!==b.request||(!b.reconcileOnly&&prepared.input!==input)))throw new Error('The original create intent changed.');
          if(!prepared) {
            if(b.reconcileOnly)throw new Error("The original reply handoff was not retained. No replacement was started.");
            let fields:any={name:b.name};
            if(b.source) {
              const source=b.source, a=this.compat.addrOf(source.chat), reader=a&&this.compat.reader?.(a);
              if(!a||!reader||reader.historyKey!==source.history||!source.message||typeof source.text!=='string'||source.text.length>2000000)throw new Error('The chosen reply is no longer available.');
              if(source.chat!==this.compat.last?.places.find(p=>p.id===place(s))?.chat && !this.entry(source.chat))throw new Error('Choose a reply from this owner space.');
              const parent=this.entry(source.chat);if(parent){if(place(parent.ref)!==place(s)||parent.ref.owner!==s.owner)throw new Error('Choose a reply from this owner space.');await this.verify(source.chat,reader);}
              fields=await c.replyHandoff(s,{address:a,path:reader.path,kind:reader.kind,items:reader.conv?.items,row:{id:source.message,side:'agent',text:source.text},pane:null});
              const chosen=(reader.conv?.items??[]).filter((x:any)=>x.id===source.message);
              if(this.compat.addrOf(source.chat)!==a||reader.historyKey!==source.history||chosen.length!==1||chosen[0].kind!=='agent'||chosen[0].text!==source.text)throw new Error('The chosen conversation or reply changed.');
              if(b.name) fields={...fields,name:b.name,autoName:false};
            } else if(typeof b.name!=='string'||!b.name.trim()||b.name.trim().length>80)throw new Error('Give the Feature a name (up to 80 characters).');
            const intent=newFeatureIntent(fields, (()=>{let first=true;return()=>{if(first){first=false;return b.id;}return b.request;};})());
            prepared={request:b.request,input,intent};this.prepared.set(key,prepared);
          }
          await this.target(s,c);
          row=await c.create(s,prepared.intent);
        }
        // Reusing the claim after a lost result observes only. Never start
        // an unrelated row or automatically replay its original prompt.
        await this.target(s,c);
        try { const r=await c.start(s,b.id,b.request,row.admissionEpoch); return {ok:true,key,state:r.state}; }
        finally { this.prepared.delete(key); await this.refreshAfter(s); }
      });
    }
    const {s,id,ref}=await this.resolve(b.key,c);
    const row=await c.get(s,id); if(!row.creation)throw new Error('This legacy record has no verified Feature launch.');
    if(b.type==='feature-rename') { await c.rename(s,id,b.name); }
    else if(b.type==='feature-status') { await c.status(s,id,b.status); }
    else if(b.type==='feature-reopen') { await c.restore(s,id,row.launch?.request??'',{resume:true}); }
    else if(b.type==='feature-start') { await c.requireCapability(s,true);if(!row.launchIntent)throw new Error('No original web create intent.');await c.start(s,id,row.launchIntent); }
    else throw new Error('Unknown Feature action.');
    await this.refreshAfter(s); return {ok:true,key:featureRoute(ref)};
  }
  private async exclusive(key:string, fn:()=>Promise<unknown>) {
    if(this.pending.has(key))throw new Error('This Feature request is already in progress. Reconcile it after it finishes.');
    const work=fn();this.pending.set(key,work);try{return await work;}finally{this.pending.delete(key);}
  }
}

export function requireWebFeatures(features: WebFeatures | null) { if(!features)throw new Error(REMOTE_FEATURES_GATED); return features; }
