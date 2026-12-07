import {expect,test} from 'bun:test';
import {withOwnerAdmission,roleAdmissionScope} from './managed-admission.js';

function fixture(){
  const f={id:'owner-one',epoch:0,held:false,old:false,lose:false,calls:[],claims:0,runs:0};
  const result=v=>({code:0,stdout:JSON.stringify(v),stderr:''});
  f.io={
    hc:async args=>{expect(args).toEqual(['machine','ls','--json']);return result({machines:[{name:'linked',id:f.id,state:'connected'}]});},
    invoke:async(argv,on)=>{
      expect(on).toBe('linked');
      const r=JSON.parse(argv.at(-1));f.calls.push(r);
      if(f.old)return {code:2,stdout:'',stderr:'unknown helper'};
      expect(r.owner).toBe(f.id);
      const common={version:1,...(f.legacy?{}:{admissionMode:'scoped'}),owner:r.owner,epoch:f.epoch};
      if(r.op==='status')return result({...common,hold:f.held?{operation:'prepare'}:null,claim:f.unrelated?{kind:'role-start',phase:'uncertain'}:null,pendingRestarts:f.unrelated?[{operation:'other',phase:'unknown'}]:[]});
      if(r.op==='claim'){
        if(f.held||r.epoch!==f.epoch)return {code:1,stdout:JSON.stringify({...common,error:'This machine is preparing for reboot.'})};
        f.claims++;return result({...common,token:'opaque-fixture'});
      }
      if(r.op==='dispatch'){
        expect(r.token).toBe('opaque-fixture');expect(r.argv).not.toContain('--on');
        f.runs++;if(f.lose)throw new Error('lost response');
        return result({...common,result:result({address:'t9',first_message:{sent:true}})});
      }
      return result(common);
    }
  };
  return f;
}
const spec={kind:'role-start',machine:'linked'};
const argv=['run','--bg','--json','--no-parent','--label','herdr.role=coordinator','assistant'];

test('held or incompatible linked owner refuses before any controller work or launch',async()=>{
 for(const mode of ['held','old']){
  const f=fixture();f[mode]=true;
  await expect(withOwnerAdmission(f.io,spec,()=>{throw new Error('must not mutate');})).rejects.toThrow();
  expect(f.claims).toBe(0);expect(f.runs).toBe(0);expect(f.calls.map(r=>r.op)).toEqual(['status']);
 }
});
test('the owner receives one claim, dispatch and durable completion even when hold begins after admission',async()=>{
 const f=fixture();
 const r=await withOwnerAdmission(f.io,spec,async p=>{f.held=true;f.epoch++;return p.run(argv);});
 expect(r.code).toBe(0);expect(f.runs).toBe(1);
 expect(f.calls.map(r=>r.op)).toEqual(['status','claim','dispatch','finish']);
 expect(f.calls[1].epoch).toBe(0);expect(f.calls.at(-1).outcome).toBe('settled');
});
test('route replacement and lost launch response do not dispatch or retry another owner',async()=>{
 const f=fixture();
 await expect(withOwnerAdmission(f.io,spec,async p=>{f.id='owner-two';return p.run(argv);})).rejects.toThrow('compatible');
 expect(f.runs).toBe(0);
 const g=fixture();g.lose=true;
 await expect(withOwnerAdmission(g.io,spec,p=>p.run(argv))).rejects.toThrow('lost response');
 expect(g.runs).toBe(1);expect(g.calls.at(-1).outcome).toBe('uncertain');
});

test('a first-send intent from the pre-preparation epoch cannot be replayed on release',async()=>{
 const f=fixture();f.epoch=1;
 await expect(withOwnerAdmission(f.io,{...spec,kind:'role-first',lane:'first-send',epoch:0},()=>{throw new Error('must not send');})).rejects.toThrow('predates preparation');
 expect(f.calls.map(r=>r.op)).toEqual(['status']);expect(f.claims).toBe(0);
});

test('local startup reconciles before a role admission, not before a linked call or old first-send',async()=>{
 const f={calls:[],epoch:1,hold:{operation:'old'},pending:['scheduler','native','first-send'],verified:true};
 const io={hc:async()=>{throw Error('no discovery');},invoke:async(argv,on)=>{
   expect(on).toBeNull();
   const r=JSON.parse(argv.at(-1));f.calls.push(r.op);
   if(r.op==='startup'&&f.verified){f.epoch++;f.hold=null;f.pending=[];}
   if(r.op==='claim')expect(r.epoch).toBe(f.epoch);
   return {code:0,stdout:JSON.stringify({version:1,admissionMode:"scoped",owner:'local',epoch:f.epoch,hold:f.hold,automaticPending:f.pending,token:'claim'})};
 }};
 const epoch=await withOwnerAdmission(io,{kind:'role-start',lane:'native'},p=>p.epoch);
 expect(epoch).toBe(2);
 expect(f.calls).toEqual(['status','startup','claim','finish']);
 f.hold={operation:'another-old'};f.pending=['first-send'];f.calls=[];
 await expect(withOwnerAdmission(io,{kind:'role-first',lane:'first-send',epoch:2},()=>{throw Error('do not send');})).rejects.toThrow('predates preparation');
 expect(f.calls).toEqual(['status','startup']);
 f.hold={operation:'same-core'};f.pending=['native'];f.verified=false;f.calls=[];
 await expect(withOwnerAdmission(io,{kind:'role-start',lane:'native'},()=>{throw Error('do not start');})).rejects.toThrow('preparing');
 expect(f.calls).toEqual(['status','startup']);
});

test('legacy global helper capability is refused before launch',async()=>{
 const f=fixture();f.legacy=true;
 await expect(withOwnerAdmission(f.io,spec,()=>{throw Error('must not launch');})).rejects.toThrow('compatible');
 expect(f.claims).toBe(0);expect(f.calls).toHaveLength(1);
});
test('an unrelated uncertain attempt does not block a scoped launch',async()=>{
 const f=fixture();f.unrelated=true;
 await withOwnerAdmission(f.io,{...spec,scope:'role:project:feature-two'},p=>p.run(argv));
 expect(f.runs).toBe(1);expect(f.calls[1].scope).toBe('role:project:feature-two');
 expect(f.calls.every(r=>r.admissionMode==='scoped')).toBe(true);
});
test('an exact target conflict is reported immediately without polling or retry',async()=>{
 const f=fixture(),invoke=f.io.invoke;let attempts=0;
 f.io.invoke=async(argv,on)=>{
  const r=JSON.parse(argv.at(-1));if(r.op==='claim'){attempts++;throw Error('This launch target has an unresolved attempt.');}
  return invoke(argv,on);
 };
 await expect(withOwnerAdmission(f.io,{...spec,scope:'role:project:feature-one'},p=>p.run(argv))).rejects.toThrow('launch target');
 expect(attempts).toBe(1);expect(f.runs).toBe(0);
});

test('Assistant launch scope is shared across native slots, web fallback and owner aliases',()=>{
 expect(roleAdmissionScope('linked/space','coord-space-first')).toBe('role:space:coordinator');
 expect(roleAdmissionScope('alias/space','coord-space-second')).toBe('role:space:coordinator');
 expect(roleAdmissionScope('space',undefined)).toBe('role:space:coordinator');
 expect(roleAdmissionScope('linked/space','feature-one','feature')).not.toBe(roleAdmissionScope('space','feature-two','feature'));
 expect(roleAdmissionScope('linked/space','feature-one','feature')).toBe(roleAdmissionScope('space','feature-one','feature'));
});
