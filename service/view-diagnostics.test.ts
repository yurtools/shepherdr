import { beforeEach, expect, mock, test } from 'bun:test';
import { fakeHerdr } from './fake-herdr';
const state=new Map();let writes=0,clock=0,broken=false;
mock.module('herdr',()=>fakeHerdr({shared:(k:string)=>state.get(k),setShared:(k:string,v:any)=>{if(broken)throw Error('fixture write failure');writes++;state.set(k,v);}}));
const {viewTrace,VIEW_DIAGNOSTICS}=await import('../lib/view-diagnostics.js');
beforeEach(()=>{state.clear();writes=clock=0;broken=false;});
test('timing keeps bounded milestones and only publishes when explicitly finished',()=>{
 const trace=viewTrace('native-switch',{terminal:'worker',pid:42,argv:['PRIVATE'],source:'PRIVATE'},()=>clock);
 clock=50;trace.mark('admitted');clock=200;trace.mark('placement-ack');expect(writes).toBe(0);
 clock=350;trace.finish('ready');trace.finish('ready');
 expect(writes).toBe(1);expect(state.get(VIEW_DIAGNOSTICS)[0]).toEqual({kind:'native-switch',at:0,terminal:'worker',pid:42,outcome:'ready',ms:350,steps:[{stage:'admitted',ms:50},{stage:'placement-ack',ms:200}]});
});
test('failures preserve useful reason with redaction, bounded storage and quiet repeat sampling',()=>{
 for(let i=0;i<40;i++){clock=i*10;viewTrace('chat-read',{terminal:'worker',pid:i},()=>clock).finish('error','Read interrupted: Bearer PRIVATE password=PRIVATE');}
 expect(state.get(VIEW_DIAGNOSTICS)).toHaveLength(32);expect(JSON.stringify(state.get(VIEW_DIAGNOSTICS))).not.toContain('PRIVATE');
 const before=writes;clock+=10;viewTrace('chat-read',{terminal:'worker',pid:39},()=>clock).finish('error','Read interrupted: Bearer PRIVATE password=PRIVATE');expect(writes).toBe(before);
 clock+=60001;viewTrace('chat-read',{terminal:'worker',pid:39},()=>clock).finish('error','Read interrupted: Bearer PRIVATE password=PRIVATE');expect(writes).toBe(before+1);
 broken=true;expect(()=>viewTrace('chat-read',{},()=>clock).finish('ready')).not.toThrow();
});
