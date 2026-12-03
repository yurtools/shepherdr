import {expect,test} from 'bun:test';
import {readRoleCatalog} from './role-catalog';
import {Agents} from './agents';
import {Compat} from './compat';

const a={id:'alpha/sp1',machine:'alpha',folder:'/same'},b={id:'beta/sp1',machine:'beta',folder:'/same'};
const result=(s:string)=>({code:0,stdout:Buffer.from(s).toString('base64'),stderr:''});
function fixture() {
  const links=[{name:'alpha',id:'core-alpha',state:'connected'},{name:'beta',id:'core-beta',state:'connected'}];
  const calls:any[]=[];
  let block:Promise<void>|null=null;
  const hub:any={connected:true,connectionEpoch:1,call:async(method:string,p:any)=>{
    if(method==='machine.list')return {machines:links};
    calls.push(p);
    if(method!=='machine.exec')throw new Error(method);
    const script=p.argv[2];
    if(script.includes('command -v')){if(block)await block;return result(p.on==='alpha'?'codex\n':'claude\n');}
    if(script.includes('agent-profiles.json'))return result(JSON.stringify({profiles:[{id:'alpha-account',agent:'codex',home:'/alpha/account',name:'Alpha account'},{id:'gone',agent:'codex',home:'/missing'}]}));
    if(p.argv[0]==='test')return p.argv[2]==='/missing'?{...result(''),code:1}:result('');
    if(script.includes('SHEP_SETTINGS')&&script.includes('echo pushed'))return result(p.on==='beta'?'own':'pushed');
    return result('');
  }};
  const compat:any={spaceOf:(level:string)=>[a,b].find(s=>s.id===level),agents:new Agents(hub)};
  return {hub,compat,links,calls,block:(p:Promise<void>)=>block=p};
}
test('role catalog contains only selected machine CLI and verified profile IDs; destination-owned settings stay read-only',async()=>{
 const f=fixture();const one=await readRoleCatalog(f.hub,f.compat,a.id,'core-alpha');const two=await readRoleCatalog(f.hub,f.compat,b.id,'core-beta');
 expect(Object.keys(one.menus)).toEqual(['codex']);expect(one.profiles.map(p=>p.id)).toEqual(['alpha-account']);
 expect(one.profiles[0]).not.toHaveProperty('home');expect(one.readOnly).toBe(false);
 expect(Object.keys(two.menus)).toEqual(['claude']);expect(two.profiles).toEqual([]);expect(two.readOnly).toBe(true);
 expect(f.calls.every(c=>['alpha','beta'].includes(c.on))).toBe(true);
 f.links[0].state='offline';await expect(readRoleCatalog(f.hub,f.compat,a.id,'core-alpha')).rejects.toThrow('offline');
});
test('late catalog response after alias reassignment cannot be used for a role change',async()=>{
 const f=fixture();let done!:()=>void;f.block(new Promise<void>(r=>done=r));const pending=readRoleCatalog(f.hub,f.compat,a.id,'core-alpha');await Bun.sleep(5);
 f.links[0].id='new-core';done();await expect(pending).rejects.toThrow('changed');
});
