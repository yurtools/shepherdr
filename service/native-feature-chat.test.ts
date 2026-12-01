import {test,expect} from 'bun:test';
import {readFileSync} from 'node:fs';
import {sameSession,REMOTE_UNREADY} from '../core/remote-session.js';
const source=readFileSync(new URL('../mods/chat/main.js',import.meta.url),'utf8');
const start=source.indexOf('  async locateNativeFeature(cx) {'),end=source.indexOf('\n  // Shows another terminal',start);
const Chat=new Function('sameSession','REMOTE_UNREADY',`return class { ${source.slice(start,end)} }`)(sameSession,REMOTE_UNREADY);
const session='12345678-1234-4321-1234-123456789abc',log=`/owner/profile/sessions/rollout-2026-12-01-${session}.jsonl`;
test('native Feature Chat retains the composer and pending text over failed and exact recovered observations',async()=>{
 const ch:any=new Chat(),msg={id:'held',text:'Retain this unsent draft'};
 Object.assign(ch,{addr:'linked/t1',path:log,kind:'codex',phase:'ready',pending:[],queue:[msg],box:{value:()=> 'unsent composer'},t:{pid:10,foreground:{pid:11}},
   reset(){},set(p:string){this.phase=p},saveSoon(){this.saved=(this.saved??0)+1},verifyNativeFeature:async()=>{throw Error('Retained shell')}});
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
