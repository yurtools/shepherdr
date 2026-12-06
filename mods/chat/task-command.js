// Narrow owner-machine action for an exact task. The caller supplies
// the list slug and task ID from its inspected row; Feature tasks also
// retain their immutable owner binding.
// Old or unavailable helpers refuse; never --on (which may install) or retry
// an ambiguous mutation without its original binding.
import { appHome, exec, hc } from "herdr";
import { admissionCall } from "./core/managed-admission.js";
import { remoteConnection } from "./core/remote-session.js";
import { settle } from "./core/pending.js";

export async function scopedTaskCommand(target, args) {
  const {machine,folder,featureOwner}=target;
  const key=typeof target.key==="string"?target.key:target.key? `${target.key.slug}#${target.key.id}`:null;
  if(!folder||(args[0]==="list"?!featureOwner:!key))throw new Error("The exact task is unavailable.");
  const scoped=[...(featureOwner?["--feature-owner",JSON.stringify(featureOwner),...(["start","resume","switch","fix","accept"].includes(args[0])?["--admission-protocol","1"]:[])]:[]),...(args[0]==="list"?[]:["--task-key",key]),"--folder",folder,"--json"];
  if(machine) {
    const link=await remoteConnection(hc,`${machine}/task`);
    if(featureOwner&&link.id!==featureOwner.owner)throw new Error("The Feature task belongs to another owner core.");
    if(featureOwner&&["start","resume","switch","fix","accept"].includes(args[0])){
      const state=await admissionCall((argv,on)=>exec(argv[0],argv.slice(1),{on,timeout:30000}),machine,link.id,{op:"status"});
      if(!Number.isInteger(state.epoch)||state.hold)throw new Error("Managed starts are held or unavailable on this owner.");
      scoped.push("--admission-owner",link.id,"--admission-epoch",String(state.epoch));
    }
    return exec("sh",["-c",'exec "$HOME/.local/bin/herdr-task" "$@"',"feature-task",...args,...scoped],{on:machine,timeout:120000});
  }
  // The helper checks the immutable core ID again on its owner.
  const bin = `${appHome()}/mods/tasks/bin/herdr-task`;
  if (["accept", "merge"].includes(args[0])) {
    const result = await exec(bin, ["_local-action", ...args, ...scoped]);
    return settle(argv => exec(bin, argv), result);
  }
  return exec(bin,[...args,...scoped]);
}
