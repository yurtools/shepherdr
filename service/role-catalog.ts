import type { Hub } from './hub.ts';
import type { Compat } from './compat.ts';
import { exec } from './model.ts';
import { SH } from '../core/paths.js';
import type { Agents } from './agents.ts';

// This is the existing role Settings mechanism, not a launch authorization.
// The owner's launch preflight still checks effective policy, account and hooks.
export async function readRoleCatalog(hub:Hub, compat:Compat, level:string, expected?:string) {
  const sp=level==='all'?null:compat.spaceOf(level);
  if(level!=='all'&&!sp)throw new Error('The selected space is gone.');
  const machine=sp?.machine??null;
  let before:any;
  const epoch=hub.connectionEpoch;
  const link=async()=>{
    if(!hub.connected||hub.connectionEpoch!==epoch)throw new Error('The selected machine is offline.');
    const rows=(await hub.call<{machines:any[]}>('machine.list')).machines.filter(m=>m.name===machine&&m.state==='connected');
    if(rows.length!==1||!rows[0].id||rows[0].id!==expected)throw new Error('The selected machine changed or is offline.');
    return {id:rows[0].id,session:rows[0].session??null};
  };
  if(machine)before=await link();
  const data=await (compat.agents as Agents).roleChoices(machine);
  let readOnly=false;
  if(machine) {
    // Same owner-file protection as PUSH: the controller cannot edit a
    // destination-owned settings file. Read its marker, never copy the file.
    const result=await exec(hub,['sh','-c',`${SH}f="$SHEP_SETTINGS"; if [ ! -e "$f" ]; then echo new; elif [ ! -r "$f" ]; then exit 1; elif grep -q '"pushed_from"' "$f"; then echo pushed; else echo own; fi`],machine);
    if(result.code||!['new','pushed','own'].includes(result.stdout.trim()))throw new Error('Cannot read the owner settings state.');
    readOnly=result.stdout.trim()==='own';
    if(JSON.stringify(before)!==JSON.stringify(await link())||compat.spaceOf(level)?.machine!==machine)throw new Error('The selected role catalog changed.');
  }
  return {...data,machine,owner:before?.id??null,level,readOnly};
}
