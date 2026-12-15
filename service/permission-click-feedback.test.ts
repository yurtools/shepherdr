import {expect,test} from 'bun:test';
import {readFileSync} from 'node:fs';
import {presentPermissionStrip} from '../mods/chat/permission-interaction.js';
const source=readFileSync(new URL('../mods/chat/main.js',import.meta.url),'utf8');
function method(name:string){const a=source.indexOf(`  ${name}(`);return source.slice(a,source.indexOf('\n  }',a)+4);}
function fixture(independent=false){
 let verified=0,opened=0,notified=0;const jobs:Function[]=[];
 let release:any;const wait=new Promise(resolve=>release=resolve),ask:any={id:'fixture',req:{},approval:{}};
 const control:any={id:independent?'ask-stop-advice-fixture':'ask-rule-fixture',label:'Create rule…',independent,fn:independent?()=>opened++:async()=>{await wait;opened++}};
 const row:any={permission:{},ask,owner:{host:{presentation:()=>null},pressed(){}},s:{kind:'permission-controls',ctls:[control]}};
 const plan:any={index:new Map([['row',row]])};const deps={presentPermissionStrip,permissionInner:()=>({left:0,right:500}),columnEdges:()=>({}),permissionHit:()=>control,exactPayload:()=>true,requestHash:()=> 'hash',zoomOf:()=>1,inboxSnapshot:()=>({phase:'ready'}),approvalChecking:()=>false,unavailablePermissionStrip:(s:any)=>s,toast(){}};
 const C=new Function(...Object.keys(deps),`return class {${method('historyRowClick')} ${method('permissionPresentation')} ${method('permissionAppearance')}}`)(...Object.values(deps));
 const v:any=Object.assign(new C(),{width:500,decisionRevision:1,column:()=>500,currentPermissionRow:()=>row,history:{snapshot:{}},verifyAskDecision:async()=>{verified++;await wait;}});
 const cx={notify(){notified++},spawn(fn:Function){jobs.push(fn)}};
 const click=()=>{v.permissionPress={plan,enabled:new Set(['row']),revision:1,width:500,column:500,zoom:1,x:50};v.historyRowClick(plan,'row',cx)};
 return{v,row,plan,cx,jobs,click,release,get verified(){return verified},get opened(){return opened},get notified(){return notified}};
}
test('Create rule in a task paints Opening, deduplicates capture and does not require a pending-decision lease',async()=>{
 const h=fixture();h.click();expect(h.notified).toBeGreaterThan(0);expect(h.opened).toBe(0);
 const painted=h.v.permissionPresentation(h.plan,h.row,true);expect(painted.s.ctls[0]).toMatchObject({label:'Opening…',disabled:true});
 h.click();expect(h.jobs).toHaveLength(1);const work=h.jobs[0](h.cx);await Promise.resolve();expect(h.verified).toBe(0);expect(h.opened).toBe(0);
 h.release();await work;expect(h.opened).toBe(1);expect(h.v.permissionOpening.size).toBe(0);
});
test('independent Cancel advice delegates directly to its existing verified-dispatch route',()=>{
 const h=fixture(true);h.click();expect(h.opened).toBe(1);expect(h.jobs).toHaveLength(0);expect(h.verified).toBe(0);
});
