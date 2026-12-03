import {test,expect} from 'bun:test';
import {freezeOwners,frozenPreparation,stopConfirmation,verifyStopConfirmation,preparationState,rebootControlCall,confirmStopScope,stopConfirmedTarget,STOP_NOW,CHECKPOINT} from './reboot-control.js';

const id='a'.repeat(64), other='b'.repeat(64), operation='prepare-one';
const local={owner:'core-one',machine:null,session:null,reachable:true};
const remote={owner:'core-two',machine:'peer',session:'default',reachable:true};
const offline={owner:'core-three',machine:'offline',session:'default',reachable:false};
const reply=(owner,plan,id)=>({version:1,owner:owner.owner,epoch:1,hold:{operation,cancelled:false},claim:null,ready:false,
  plan:{owner:{core:owner.owner,session:'default',process:{pid:2}},operation,plan,mode:STOP_NOW,epoch:1,drift:false,capability:{available:true,atomic:false},
    counts:{assistant:1,feature:0,worker:0,uncertain:0},targets:[{identity:id,info:{address:'t1'},state:'requested',dispatch:'none'}],confirmation:null}});
const fixture=()=>{
  const a=reply(local,'plan-one',id),b=reply(remote,'plan-two',other),reports={[local.owner]:a,[remote.owner]:b};
  const plan=frozenPreparation(operation,STOP_NOW,[local,remote,offline],reports);
  return {plan,reports,a,b};
};
test('owner dedup and frozen identity confirmation, offline is unknown',()=>{
  const scope=freezeOwners([local,remote,{...remote,machine:'alias'},offline]);
  expect(scope).toHaveLength(3);
  expect(scope.find(o=>o.owner===remote.owner).aliases).toEqual(['peer','alias']);
  expect(()=>freezeOwners([remote,{...remote,machine:'alias',session:'other'}])).toThrow();
  const {plan}=fixture(),c=stopConfirmation(plan);
  expect(c.count).toBe(2);expect(c.scope.find(o=>o.owner===offline.owner).targets).toBeNull();
  const wrong=structuredClone(c);wrong.scope[0].targets=[other];
  expect(()=>verifyStopConfirmation(plan,wrong)).toThrow();
  expect(()=>stopConfirmation({...plan,mode:CHECKPOINT})).toThrow();
});

test('only complete fresh verified exit observations plus held scope establish readiness',()=>{
  const {plan,reports,a,b}=fixture();
  for(const r of [a,b]){
    r.ready=true;r.plan.targets[0].state='verified-stopped';
    r.observation={owner:r.plan.owner,complete:true,counts:{assistant:0,feature:0,worker:0,uncertain:0}};
  }
  expect(preparationState(plan,reports).ready).toBe(false); // unreachable owner
  const known={...plan,owners:plan.owners.filter(o=>o.frozen)};
  expect(preparationState(known,reports).ready).toBe(true);
  a.observation=null;expect(preparationState(known,reports).ready).toBe(false); // journal-only status
  a.plan.targets[0].state='acknowledged';expect(preparationState(known,reports).ready).toBe(false);
});

function fake(){
  const {plan,reports,a,b}=fixture(),calls=[];
  let route=remote.owner,lose=false;
  const io={hc:async()=>({code:0,stdout:JSON.stringify({machines:[{name:'peer',id:route,session:'default',state:'connected'}]})}),
    invoke:async(argv,on)=>{
      expect(argv.slice(0,2)).toEqual(['sh','-c']);expect(argv[2]).toContain('reboot-control');
      const p=JSON.parse(argv.at(-1));calls.push({p,on});const r=reports[p.owner];
      if(p.op==='confirm')r.plan.confirmation=p.confirmation;
      if(p.op==='reconcile')r.observation={owner:r.plan.owner,complete:true,counts:r.plan.counts};
      if(p.op==='stop'&&lose)throw Error('lost receipt');
      return {code:0,stdout:JSON.stringify(r)};
    }};
  return {plan,reports,a,b,io,calls,route:v=>route=v,lose:()=>lose=true};
}
test('confirm global scope, one stop only, route drift and lost receipt never retry',async()=>{
  const f=fake(),c=stopConfirmation(f.plan);
  await confirmStopScope(f.io,f.plan,c);
  expect(f.calls.map(c=>c.p.op)).toEqual(['confirm','confirm']);
  f.route('replacement');
  await expect(stopConfirmedTarget(f.io,f.plan,c,local.owner,id)).rejects.toThrow('route changed');
  expect(f.calls.filter(c=>c.p.op==='stop')).toHaveLength(0);
  f.route(remote.owner);
  await expect(stopConfirmedTarget(f.io,f.plan,c,remote.owner,other)).rejects.toThrow('new plan');
  const g=fake(),newConfirmation=stopConfirmation(g.plan);
  await confirmStopScope(g.io,g.plan,newConfirmation);g.lose();
  await expect(stopConfirmedTarget(g.io,g.plan,newConfirmation,remote.owner,other)).rejects.toThrow('lost receipt');
  expect(g.calls.filter(c=>c.p.op==='stop')).toHaveLength(1);
  expect(g.calls.at(-1).on).toBe('peer');
  await expect(stopConfirmedTarget(g.io,g.plan,newConfirmation,remote.owner,other)).rejects.toThrow('new plan');
});

test('owner changed during call is a refused response, never re-routed',async()=>{
  const f=fake(),old=f.io.invoke;
  f.io.invoke=async(...a)=>{const r=await old(...a);f.route('replacement');return r;};
  await expect(rebootControlCall(f.io,remote,{op:'status',operation,plan:'plan-two'})).rejects.toThrow('route changed');
  expect(f.calls).toHaveLength(1);
});
