import { fakeOwners, fixtureScope } from './reboot-ui-owners.ts'
import { rebootAction } from '../../service/reboot-ui.ts'
const f=fakeOwners()
let v:any=await rebootAction(f.hub,{op:'open'})
v=await rebootAction(f.hub,{op:'preview',revision:v.revision,scope:fixtureScope,mode:'best-effort-terminal-stop'})
v=await rebootAction(f.hub,{op:'hold',revision:v.revision})
v=await rebootAction(f.hub,{op:'freeze',revision:v.revision})
console.log('export const view='+JSON.stringify(v)+';\nexport const scope='+JSON.stringify(fixtureScope)+';')

console.log('export const cleanup='+JSON.stringify(await rebootAction(f.hub,{op:'cleanup-status',scope:fixtureScope}))+';');
