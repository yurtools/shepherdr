import { approvalArgv } from "./approval.js";
// What the agent runs on (agent, model, effort, speed, context), for the line under the
// message box, and restarting it with other choices. The log says what it really runs on
// (log.js `meta`); its arguments and settings fill in what the log doesn't say.
// Restarting reuses Herdr's own ways: `herdr-task switch` for a task's agent, else the
// coordinator's restart.sh. The same agent resumes its conversation; another gets a handoff.
// Either way the new agent starts parked behind this chat (core label herdr.chat).
// Shared: the source is lib/agent.js; bin/sync-shared copies it into each mod in lib/COPIES.
// Edit lib/agent.js, never a mod's copy, then run bin/sync-shared.

import { exec, hc, appHome } from "herdr";
// The rules (names, menus, argv) are core/agents.js, shared with the web app.
import { DEFAULTS, parseDefaults, agentAt, profileLaunch } from "./core/agents.js";
import { chatLabel } from "./core/spaces.js";
import { managedCodexResume, restartRole } from './core/role-restart.js';
import { terminalStamp } from './core/remote-session.js';
import { validateCatalogResolution, validateProfileCatalog, validateProfileDiscovery, validateFlatResolution } from "./core/agent-catalog.js";
export * from "./core/agents.js";

export async function defaults(kind, machine, opts = {}) {
  const r = await exec("sh", ["-c", DEFAULTS, "defaults", kind, opts.home ?? "", String(opts.pid ?? "")], { on: machine }).catch(() => null);
  if (opts.pid && (!r || r.code !== 0)) throw new Error("Cannot read this agent account. Try again once it is running.");
  return parseDefaults(kind, r?.stdout ?? "");
}

// Restarts the agent `t` (hc get's record) with `argv`, parked behind chat pane `pane`.
// Resolves with the new agent's address.
/** @param {any} t @param {any} built @param {any} pane
 * @param {{current?:()=>boolean, settings?: Record<string, any>}} options */
export async function restart(t, built, pane, { current = () => true, settings = null } = {}) {
  const requireCurrent = () => {
    if (current()) return;
    const error = Object.assign(new Error("The original Chat changed before restart."), { notStarted: true, definitive: true });
    throw error;
  };
  requireCurrent();
  const managedSettings = settings && Object.keys(settings).length && managedCodexResume(t, built) ? settings : null;
  if (!managedSettings) {
    const labels=t.labels??{};
    built={...built,argv:await approvalArgv(built.argv,labels["herdr.task.space"]??labels["herdr.coordinator.space"]??labels["herdr.space"],labels["herdr.role"]??(labels["herdr.task"]?"worker":labels["herdr.coordinator.space"]?"coordinator":"agent"),t.foreground?.cwd??t.cwd)};
    if ((settings?.perm === "full" && !built.argv.includes("--dangerously-bypass-approvals-and-sandbox")) ||
        (settings?.perm === "bypassPermissions" && !built.argv.includes("--dangerously-skip-permissions")))
      throw new Error("The current approval policy does not permit Full access.");
  }
  // Resolving policy is asynchronous. Recheck immediately before the first
  // external effect; once admitted, keep the existing receipt/cleanup path.
  requireCurrent();
  const task = t.labels?.["herdr.task"];
  if (task) {
    // herdr-task resumes its own session when the agent stays the same.
    const r = await exec("herdr-task", ["switch", task, "--folder", t.foreground?.cwd ?? t.cwd, "--argv", JSON.stringify(built.base), "--json"]);
    let out = {};
    try { out = JSON.parse(r.stdout || "{}"); } catch {}
    if (r.code !== 0 || !out.terminal) throw new Error((r.stderr || r.stdout).trim() || "herdr-task switch failed");
    const origin = t.labels?.["herdr.chat.origin"] || t.address;
    await hc(["label", out.terminal, `herdr.chat=${chatLabel(pane)}`, `herdr.chat.origin=${origin}`]);
    // It started in the tab: park it behind this chat, as the Chat switch does.
    await exec("herdr-app", ["do", "terminal.park", "--terminal", out.terminal]);
    return out.terminal;
  }
  if (managedCodexResume(t, built)) {
    let admitted = false;
    return restartRole(argv => {
      if (!admitted) { requireCurrent(); admitted = true; }
      return exec(argv[0], argv.slice(1));
    }, t, built, chatLabel(pane), { stamp: terminalStamp(t), settings: managedSettings });
  }
  const env = `HERDR_RESTART_CHAT="$1"${built.resume ? " HERDR_RESTART_RESUME=1" : ""}${built.automatic ? " HERDR_RESTART_AUTO=1" : ""}`;
  const r = await exec("sh", ["-c", `${env} bash "$2" "$3" "$4"`, "x", chatLabel(pane), `${appHome()}/mods/coordinator/restart.sh`, t.address, JSON.stringify(built.argv)]);
  const addr = r.stdout.trim().split("\n").pop();
  if (r.code !== 0 || !addr) throw new Error(r.stderr.trim() || "The agent didn't restart.");
  return addr;
}


// Registry metadata is machine-local. Only stable IDs belong in synchronized role choices.
export async function catalogCall(operation,payload=null,machine=null) {
  const r=await exec("herdr-task",["agent-catalog",operation,...(payload===null?[]:[JSON.stringify(payload)])],{on:machine,timeout:15000});
  let out;try{out=JSON.parse(r.stdout);}catch{}
  if(r.code!==0||!out||out.error)throw new Error(out?.error||"Cannot read the agent catalog on this machine.");
  if(operation.startsWith("profile-")){if(operation==="profile-resolve")return out;if(operation==="profile-discover")return validateProfileDiscovery(out);return validateProfileCatalog(out);}
  if(operation.startsWith("terminal-")){if(out.version!==1||!Array.isArray(out.agents))throw new Error("Invalid terminal agent catalog.");return out;}
  if(operation!=="resolve"&&(out.version!==2||!Array.isArray(out.installations)||!Array.isArray(out.profiles)))
    throw new Error("Invalid agent catalog on this machine.");
  return out;
}
export const catalog=machine=>catalogCall("list",null,machine);
export const flatCatalog=machine=>catalogCall("profile-list",null,machine);
export async function flatProfilePick(row,machine=null){return validateFlatResolution(row,await catalogCall("profile-resolve",{id:row.id},machine));}
export async function profiles(machine=null){return (await catalog(machine)).profiles;}
export async function profilePick(pick,machine=null) {
  if(!pick?.agent)return pick;
  // Unmarked stored choices predate the registry. Keep the stock invocation
  // (including a not-yet-created default auth home); explicit new IDs are strict.
  if(!pick.profile&&!pick.installation){const launch=profileLaunch(pick,[]);return launch?{...pick,launch}:pick;}
  const request={agent:pick.agent,...(pick.profile?{profile:pick.profile}:{}),...(pick.installation?{installation:pick.installation}:{})};
  const resolved=validateCatalogResolution(request,await catalogCall("resolve",request,machine));
  return {...pick,launch:resolved.prefix,args:resolved.args??[],home:resolved.home,installation:resolved.installation,profile:resolved.profile,capabilities:resolved.capabilities};
}


// A live restart may keep its exact recorded invocation, but an agent/provider
// change or a recorded registry identity must be resolved on the owner machine.
export async function restartPick(pick,kind,argv,home,machine=null){
  if(pick.agent!==kind||pick.profile||pick.installation)return profilePick(pick,machine);
  const mark=k=>argv?.find(x=>x.startsWith(k+"="))?.slice(k.length+1);
  const profile=mark("SHEPHERDR_AGENT_PROFILE"),installation=mark("SHEPHERDR_AGENT_INSTALLATION");
  if(!profile&&!installation)return pick; // existing pre-registry session, not a fresh account choice
  if(!profile||!installation)throw new Error("The existing agent identity cannot be verified.");
  const resolved=await profilePick({...pick,profile,installation},machine);
  if(resolved.home!==home||resolved.launch.at(-1)!==argv[agentAt(argv)])
    throw new Error("The original agent account or executable changed.");
  return resolved;
}
