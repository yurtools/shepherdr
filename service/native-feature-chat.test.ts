import {test,expect} from 'bun:test';
import {readFileSync} from 'node:fs';
import {sameSession,terminalStamp,REMOTE_UNREADY} from '../core/remote-session.js';
const source=readFileSync(new URL('../mods/chat/main.js',import.meta.url),'utf8');
const start=source.indexOf('  async locateNativeFeature('),end=source.indexOf('\n  // Shows another terminal',start);
const Chat=new Function('sameSession','terminalStamp','REMOTE_UNREADY',`return class { ${source.slice(start,end)} }`)(sameSession,terminalStamp,REMOTE_UNREADY);
const session='12345678-1234-4321-1234-123456789abc',log=`/owner/profile/sessions/rollout-2026-12-01-${session}.jsonl`;
test('native Feature Chat retains the composer and pending text over failed and exact recovered observations',async()=>{
 const ch:any=new Chat(),msg={id:'held',text:'Retain this unsent draft'};
 Object.assign(ch,{addr:'linked/t1',path:log,kind:'codex',phase:'ready',pending:[],queue:[msg],box:{value:()=> 'unsent composer'},t:{pid:10,foreground:{pid:11}},saved:0,
   reset(){},set(p:string){this.phase=p},saveSoon(){this.saved++},verifyNativeFeature:async()=>{throw Error('Retained shell')}});
 await ch.locateNativeFeature({});
 expect(ch.phase).toBe('unsupported');expect(ch.remoteUnavailable).toBe(true);expect(ch.queue).toEqual([]);
 expect(ch.pending[0]).toMatchObject({msg,notAttempted:true,failed:REMOTE_UNREADY});
 expect(ch.box.value()).toBe('unsent composer');
 const record={id:'f1',session,kind:'codex',home:'/owner/profile',log,argv:['codex']};
 ch.verifyNativeFeature=async()=>({record,terminal:{address:'linked/t1',pid:20,foreground:{pid:21}}});
 await ch.locateNativeFeature({});
 expect(ch.phase).toBe('finding');expect(ch.remoteUnavailable).toBe(false);expect(ch.t.pid).toBe(20);
 expect(ch.featureRecord).toBe(record);expect(ch.pending[0].msg).toBe(msg);expect(ch.box.value()).toBe('unsent composer');expect(ch.queue).toEqual([]);
 // Wrong logical conversation cannot replace the displayed retained record.
 ch.verifyNativeFeature=async()=>({record:{...record,log:log.replace(session,'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa')},terminal:{pid:30,foreground:{pid:31}}});
 await ch.locateNativeFeature({});expect(ch.phase).toBe('unsupported');expect(ch.path).toBe(log);expect(ch.featureRecord).toBe(record);
});


test('SHEP-92 manual Refresh verifies the captured generation read-only; no consume, rebind or late publication',async()=>{
 const ch:any=new Chat(),t={address:'linked/t1',created_ms:5,pid:10,foreground:{pid:11,name:'codex',cwd:'/owner/project'},cwd:'/owner/project',state:'live',labels:{}};
 const rec={id:'f1',session,kind:'codex',home:'/owner/profile',log,sessionOwner:{pid:10,foreground:11}};
 const msg={id:'held',text:'draft'},checked:boolean[]=[];let accept=0;
 Object.assign(ch,{addr:t.address,path:log,kind:'codex',t,featureRecord:rec,phase:'ready',queue:[msg],pending:[],readEpoch:1,
    acceptLog(){accept++},verifyNativeFeature:async(_c:any,readOnly:boolean)=>{checked.push(readOnly);return {record:rec,terminal:t,stamp:terminalStamp(t)}}});
 expect(await ch.locateNativeFeature({},true)).toBe(true);expect(checked).toEqual([true]);expect(accept).toBe(1);expect(ch.queue).toEqual([msg]);
 ch.verifyNativeFeature=async()=>({record:{...rec,sessionOwner:{pid:20,foreground:21}},terminal:{...t,pid:20},stamp:terminalStamp({...t,pid:20})});
 await expect(ch.locateNativeFeature({},true)).rejects.toThrow('needs reopening');expect(ch.queue).toEqual([msg]);expect(ch.t).toBe(t);expect(ch.phase).toBe('ready');
 let resolve!: (x:any)=>void;ch.verifyNativeFeature=()=>new Promise(r=>resolve=r);
 const pending=ch.locateNativeFeature({},true);ch.readEpoch++;resolve({record:rec,terminal:t,stamp:terminalStamp(t)});
 expect(await pending).toBe(false);expect(accept).toBe(1);expect(ch.queue).toEqual([msg]);
});
