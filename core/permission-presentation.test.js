import {test,expect} from 'bun:test';
import {permissionJournal,permissionKey,permissionFeedback,permissionBlocked,permissionPending,permissionObservation,DELIVERY_LIMIT} from './permission-presentation.js';
import {requestHash} from './asks.js';

const req={tool_name:'Read',tool_input:{file_path:'synthetic.txt'},session_id:'synthetic-session'};
const hash=requestHash(req), key=permissionKey('fixture.123.456',hash);
const person={state:'person',text:'Waiting for your decision',attention:true};
const open={state:'open',approval:person};
function fixture(){
 let at=1000,value={};
 const make=()=>permissionJournal(()=>value,v=>{value=JSON.parse(JSON.stringify(v));},()=>at);
 const j=make();
 return {j,make,advance:n=>at+=n,entry:()=>j.get(key),read:()=>value,see:(v=open)=>j.reconcile(j.observation(key),v)};
}

test('first press is synchronous, retained by copied and reloaded views, one dispatch per lane',()=>{
 const f=fixture(), copy=f.make(), start=performance.now();
 const a=f.j.begin(key,'allow',person);
 expect(performance.now()-start).toBeLessThan(100);
 expect(permissionFeedback(copy.get(key),'decision')).toBe('Sending Allow once…');
 for(const action of ['allow','deny','dismiss','terminal','grant','review'])expect(copy.begin(key,action,person)).toBeNull();
 expect(f.j.finish(a,'delivered')).toBe(true);
 expect(permissionFeedback(f.make().get(key),'decision')).toBe('Decision recorded: Allow once; checking request…');
 expect(permissionBlocked(f.entry(),'deny')).toBe(true);
 f.see({state:'closed'});expect(f.entry().closed).toBe(true);
 expect(f.make().begin(key,'deny',person)).toBeNull();
});

test('advice is independent; stopping its wait is presentation only and never answers the request',()=>{
 const f=fixture(), a=f.j.begin(key,'advice',person);
 expect(permissionFeedback(f.entry(),'advice')).toContain('Requesting advice');
 expect(f.j.begin(key,'advice',person)).toBeNull();
 expect(permissionBlocked(f.entry(),'allow')).toBe(false);
 expect(f.j.stopAdvice(key)).toBe(true);
 expect(f.entry().decision).toBeUndefined();
 expect(permissionFeedback(f.entry(),'advice')).toContain('may still arrive');
 expect(permissionBlocked(f.entry(),'advice')).toBe(true);
 const b=f.j.begin(key,'deny',person);expect(b).not.toBeNull();
 const pending={...person,advice:{state:'pending',text:'Waiting for advice',requestHash:hash}};
 f.see({state:'open',approval:pending});
 expect(f.entry().advice.phase).toBe('confirmed');
 expect(f.j.finish(a,'failed')).toBe(false); // late receipt cannot replace advice status
 expect(f.entry().decision.phase).toBe('sending');
 expect(f.j.finish(b,'delivered')).toBe(true);
 f.see({state:'closed'});expect(f.entry().closed).toBe(true);
});

test('a missing receipt stays locked until a new authoritative open read after the delivery bound',()=>{
 const f=fixture(), attempt=f.j.begin(key,'deny',person), delayed=f.j.observation(key);
 f.advance(DELIVERY_LIMIT+1);f.j.expire(key);
 expect(permissionFeedback(f.entry(),'decision')).toContain('timed out');
 expect(f.j.reconcile(delayed,open)).toBe(false);
 f.see({state:'unknown'});expect(permissionBlocked(f.entry(),'deny')).toBe(true);
 f.see({...open,active:true});expect(permissionBlocked(f.entry(),'deny')).toBe(true);
 f.see();expect(permissionFeedback(f.entry(),'decision')).toContain('you can retry');
 const newer=f.j.begin(key,'deny',person);expect(newer).not.toBeNull();
 expect(f.j.finish(attempt,'delivered')).toBe(false);
 expect(f.j.reconcile(delayed,{state:'closed'})).toBe(false);
 expect(f.entry().decision.phase).toBe('sending');
});

test('a known error shows immediately and only a post-error read unlocks retry, even in the same millisecond',()=>{
 const f=fixture(), a=f.j.begin(key,'allow',person), old=f.j.observation(key);
 f.j.finish(a,'failed');expect(permissionFeedback(f.entry(),'decision')).toContain('returned an error');
 expect(f.j.reconcile(old,open)).toBe(false);
 expect(permissionBlocked(f.entry(),'allow')).toBe(true);
 f.see();expect(permissionBlocked(f.entry(),'allow')).toBe(false);
 expect(permissionFeedback(f.entry(),'decision')).toContain('not confirmed');
});

test('a successful transport is not a command result, nor enough to retry a still-open request',()=>{
 const f=fixture(), a=f.j.begin(key,'allow',person);f.j.finish(a,'delivered');
 f.see();expect(permissionBlocked(f.entry(),'allow')).toBe(true);
 f.advance(8001);f.j.expire(key);f.see({state:'unknown'});
 expect(permissionBlocked(f.entry(),'allow')).toBe(true);
 f.see();expect(permissionBlocked(f.entry(),'allow')).toBe(false);
});

test('information receipts without metadata do not say review/advice succeeded',()=>{
 const f=fixture(), a=f.j.begin(key,'advice',person);f.j.finish(a,'delivered');f.see();
 expect(permissionFeedback(f.entry(),'advice')).toBe('Helper replied; checking request status…');
 expect(permissionBlocked(f.entry(),'advice')).toBe(true);
 const pending={...person,advice:{state:'pending',text:'Waiting for advice',requestHash:hash}};
 f.see({state:'open',approval:pending});expect(f.entry().advice.statusState).toBe('pending');
 const old=f.j.observation(key);f.see({state:'unknown'});
 expect(permissionFeedback(f.entry(),'advice')).toContain('status unavailable');
 expect(f.j.reconcile(old,{state:'open',approval:pending})).toBe(false);
 const expired={...pending,advice:{...pending.advice,state:'expired'}};f.see({state:'open',approval:expired});
 expect(permissionBlocked(f.entry(),'advice')).toBe(false);
 expect(permissionBlocked(f.entry(),'allow')).toBe(false);
});

test('partial rules are distinguished from a recorded decision and unknown rule saves cannot be blindly replayed',()=>{
 const f=fixture(), a=f.j.begin(key,'grant',person);f.j.finish(a,'saved');f.see();
 expect(permissionFeedback(f.entry(),'decision')).toBe('Rules saved; this request still needs a decision.');
 expect(permissionBlocked(f.entry(),'allow')).toBe(false);
 const b=f.j.begin(key,'grant',person);f.j.finish(b,'failed');f.see();
 expect(permissionFeedback(f.entry(),'decision')).toContain('Check saved rules');
 expect(permissionBlocked(f.entry(),'grant')).toBe(true);
 expect(permissionBlocked(f.entry(),'deny')).toBe(false);
});

test('same id on another machine, replaced payload and late closed response stay separate',()=>{
 const f=fixture(), a=f.j.begin(key,'review',person), old=f.j.observation(key);
 const replacement=permissionKey('fixture.123.456',requestHash({...req,session_id:'new'}));
 const remote=permissionKey('fixture.123.456',hash,'another-machine');
 expect(f.j.get(replacement)).toBeUndefined();expect(f.j.get(remote)).toBeUndefined();
 f.j.begin(replacement,'deny',person);f.j.begin(remote,'advice',person);
 f.j.reconcile(old,{state:'replaced'});
 expect(f.j.finish(a,'delivered')).toBe(false);
 expect(f.entry().closed).toBe(true);
 expect(f.j.get(replacement).decision.phase).toBe('sending');expect(f.j.get(remote).advice.phase).toBe('sending');
 expect(JSON.stringify(f.read())).not.toContain('synthetic.txt');
});

test('exact read-only observation treats malformed or replaced data as unknown or replaced, never open',()=>{
 expect(permissionObservation('missing',hash)).toEqual({state:'unknown'});
 const status={version:1,request_hash:hash,state:'person',reason:'manual'};
 const body=`req\t${JSON.stringify(req)}\nstatus\t${JSON.stringify(status)}\n`;
 expect(permissionObservation(body,hash)).toMatchObject({state:'open',approval:{state:'person'}});
 expect(permissionObservation(body+'closed\n',hash)).toEqual({state:'closed'});
 expect(permissionObservation(body,requestHash({...req,session_id:'replacement'}))).toEqual({state:'replaced'});
 expect(permissionPending(undefined)).toBe(false);
});

test('even a newer unchanged observation fences an older conflicting result',()=>{
 const f=fixture();f.j.begin(key,'advice',person);
 const pending={...person,advice:{state:'pending',text:'Waiting for advice',requestHash:hash}};
 f.see({state:'open',approval:pending});
 f.advance(1);const old=f.j.observation(key);
 f.advance(1);f.see({state:'open',approval:pending}); // no visible change
 expect(f.j.reconcile(old,{state:'open',approval:{...pending,advice:{...pending.advice,state:'busy'}}})).toBe(false);
 expect(f.entry().advice.statusState).toBe('pending');
 expect(permissionBlocked(f.entry(),'advice')).toBe(true);
 f.advance(1);f.see({state:'open',approval:{...pending,advice:{...pending.advice,state:'busy'}}});
 expect(permissionFeedback(f.entry(),'advice')).toBe('Advice status received; no decision sent.');
 expect(permissionBlocked(f.entry(),'advice')).toBe(false);
});

const pendingAdvice = attempt => ({...person,advice:{source:'worker',state:'pending',attempt,requestHash:hash}});
test('cancel is shared by exact request and attempt, not a component lifetime',()=>{
 const f=fixture(), copy=f.make(), status=pendingAdvice('a'.repeat(32));
 const cancel=f.j.begin(key,'cancel-advice',status);
 expect(cancel).not.toBeNull();
 expect(permissionFeedback(copy.get(key),'advice',status.advice)).toContain('Cancelling advice');
 expect(copy.begin(key,'cancel-advice',status)).toBeNull();
 expect(permissionBlocked(copy.get(key),'allow')).toBe(false);
 const old=f.j.observation(key);
 f.j.finish(cancel,'delivered');
 expect(permissionFeedback(f.entry(),'advice',status.advice)).toContain('checking');
 f.j.reconcile(old,{state:'open',approval:{...person,advice:{...status.advice,state:'cancelled'}}});
 expect(permissionFeedback(f.entry(),'advice',status.advice)).toContain('checking');
 f.see({state:'unknown'});
 expect(permissionFeedback(f.entry(),'advice',status.advice)).not.toContain('cancelled');
 f.advance(DELIVERY_LIMIT); f.j.expire(key);
 expect(permissionFeedback(f.entry(),'advice',status.advice)).toContain('not confirmed');
 expect(f.make().begin(key,'cancel-advice',status)).toBeNull();
 const next=pendingAdvice('b'.repeat(32));
 expect(permissionFeedback(f.entry(),'advice',next.advice)).not.toContain('Cancellation');
 expect(f.j.begin(key,'cancel-advice',next)).not.toBeNull();
});

test('Delegate decision receipt with unchanged human status is not a review acknowledgment',()=>{
 const f=fixture(),review=f.j.begin(key,'review',person);
 f.j.finish(review,'delivered');f.see();
 expect(permissionFeedback(f.entry(),'decision')).toContain('checking request status');
 f.advance(8001);f.j.expire(key);f.see();
 expect(permissionFeedback(f.entry(),'decision')).toContain('not confirmed');
 expect(permissionBlocked(f.entry(),'deny')).toBe(false);
});

test('read-only cancellation confirmation is exact, and late receipt cannot overwrite it',()=>{
 const f=fixture(),status=pendingAdvice('c'.repeat(32)),attempt=f.j.begin(key,'cancel-advice',status);
 const read=f.j.observation(key);
 f.see({state:'open',approval:{...person,advice:{...status.advice,state:'cancelled'}}});
 expect(f.entry().cancel.phase).toBe('confirmed');
 expect(f.j.finish(attempt,'failed')).toBe(false);
 expect(f.j.reconcile(read,{state:'open',approval:status})).toBe(false);
 expect(permissionFeedback(f.entry(),'advice',status.advice)).toContain('Cancellation confirmed');
 expect(permissionBlocked(f.entry(),'allow')).toBe(false);
});

test('a verified pre-dispatch refusal permits a fresh click, never an uncertain resend',()=>{
 const f=fixture(),status=pendingAdvice('d'.repeat(32)),a=f.j.begin(key,'cancel-advice',status);
 f.j.finish(a,'not-sent');expect(permissionFeedback(f.entry(),'advice',status.advice)).toContain('not sent');
 const b=f.make().begin(key,'cancel-advice',status);expect(b).not.toBeNull();
 f.j.finish(b,'failed');expect(f.j.begin(key,'cancel-advice',status)).toBeNull();
});
