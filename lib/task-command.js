// Narrow owner-machine action for a native Feature task. The caller supplies
// the immutable binding from its inspected row/verified Feature scope.
// Old or unavailable helpers refuse; never --on (which may install) or retry
// an ambiguous mutation without its original binding.
import { appHome, exec, hc } from "herdr";
import { admissionCall } from "./core/managed-admission.js";
import { remoteConnection } from "./core/remote-session.js";

export async function scopedTaskCommand(target, args) {
  const {machine,folder,featureOwner}=target;
  const key=typeof target.key==="string"?target.key:target.key? `${target.key.slug}#${target.key.id}`:null;
  if(!featureOwner||!folder||args[0]!=="list"&&!key)throw new Error("The exact Feature task is unavailable.");
  const scoped=["--feature-owner",JSON.stringify(featureOwner),...(["start","resume","switch","fix","accept"].includes(args[0])?["--admission-protocol","1"]:[]),...(args[0]==="list"?[]:["--task-key",key]),"--folder",folder,"--json"];
  if(machine) {
    const link=await remoteConnection(hc,`${machine}/task`);
    if(link.id!==featureOwner.owner)throw new Error("The Feature task belongs to another owner core.");
    if(["start","resume","switch","fix","accept"].includes(args[0])){
      const state=await admissionCall((argv,on)=>exec(argv[0],argv.slice(1),{on,timeout:30000}),machine,link.id,{op:"status"});
      if(!Number.isInteger(state.epoch)||state.hold)throw new Error("Managed starts are held or unavailable on this owner.");
      scoped.push("--admission-owner",link.id,"--admission-epoch",String(state.epoch));
    }
    return exec("sh",["-c",'exec "$HOME/.local/bin/herdr-task" "$@"',"feature-task",...args,...scoped],{on:machine,timeout:120000});
  }
  // The helper checks the immutable core ID again on its owner.
  return exec(`${appHome()}/mods/tasks/bin/herdr-task`,[...args,...scoped]);
}
