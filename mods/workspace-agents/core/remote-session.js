// A retained core terminal is not evidence of a running agent. Remote Chat
// input must resolve the *current* link and foreground, not the pane/sidebar
// snapshot or a role-start receipt. Keep raw Terminal input outside this API.
import { sessionOf } from "./agents.js";
export const REMOTE_UNREADY = 'The remote agent is not verified. Reopen its conversation, then retry the message.';
const cli = name => name === "codex" ? "codex" : ["claude","claude-code"].includes(name) ? "claude" : null;
export const remoteMachine = addr => typeof addr === 'string' && addr.includes('/') ? addr.split('/')[0] : null;
export function foregroundKind(t) {
  if (t?.state !== 'live' || !Number.isInteger(t.foreground?.pid) || t.foreground.pid <= 0) return null;
  const kind = cli(t.foreground.name);
  const reported = t.status?.app;
  return kind && (!reported || cli(reported) === kind) ? kind : null;
}
const bindingKeys = ['herdr.space','herdr.coordinator.space','herdr.task.space','herdr.role','herdr.feature','herdr.task','herdr.chat.slot','herdr.chat.origin','herdr.chat','herdr.tab','herdr.coordinator.tab'];
export const bindingOf = t => Object.fromEntries(bindingKeys.map(k => [k,t?.labels?.[k] ?? null]));
// Only fields that identify the destination; never serialize argv, screen or messages.
export function terminalStamp(t) {
  return {address:t?.address,created:t?.created_ms,pid:t?.pid,foreground:t?.foreground?.pid,kind:foregroundKind(t),cwd:t?.foreground?.cwd,folder:t?.cwd,binding:bindingOf(t)};
}
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
// A list snapshot may omit foreground information; its ownership and root
// identity still constrain the full lookup. Never infer a live agent from it.
export function expectedStamp(t) {
  if(!t)return null;
  const stamp=terminalStamp(t);
  if(!t.foreground?.pid){delete stamp.foreground;delete stamp.kind;delete stamp.cwd;}
  return stamp;
}
const matches = (expected,actual) => Object.entries(expected).every(([key,value])=>value===undefined||same(value,actual[key]));
export function sameSession(kind, expected, actual) {
  const a=sessionOf(kind,expected),b=sessionOf(kind,actual);
  if(!a||a!==b)return false;
  return kind==='codex' ? expected.split('/sessions/')[0]===actual.split('/sessions/')[0] : expected===actual;
}
export const remoteFailure = (message = REMOTE_UNREADY) => ({code:1,stdout:'',stderr:JSON.stringify({error:{kind:'remote_unready',message}})});
async function json(hc, args) {
  const result = await hc(args);
  if (result?.code !== 0) throw new Error(REMOTE_UNREADY);
  const value = JSON.parse(result.stdout);
  if (!value || value.error) throw new Error(REMOTE_UNREADY);
  return value;
}
export async function remoteConnection(hc, addr) {
  const machine = remoteMachine(addr);
  if (!machine) throw new Error(REMOTE_UNREADY);
  const list = await json(hc,['machine','ls','--json']);
  const rows = (list.machines ?? []).filter(m => m.name === machine);
  if (rows.length !== 1 || rows[0].state !== 'connected' || !rows[0].id) throw new Error(REMOTE_UNREADY);
  return {machine,id:rows[0].id,session:rows[0].session ?? null};
}
export async function remoteTerminal(hc,addr) {
  const link = await remoteConnection(hc,addr);
  const t = await json(hc,['get',addr,'--json']);
  if (t.address !== addr || !same(link,await remoteConnection(hc,addr))) throw new Error(REMOTE_UNREADY);
  return {link,t,stamp:terminalStamp(t)};
}
// Bind a whole delivery (including delayed retries and Claude's extra Enter)
// to the same actual agent process and ownership. A new view may deliberately
// retry, but an in-flight delivery must never follow a replacement process.
/** @param {any} expected */
export function remoteChatIo(io, addr, kind, expected = null) {
  if (!remoteMachine(addr)) return io;
  let initial = null, invalid = false;
  const verify = async () => {
    if(invalid)throw new Error(REMOTE_UNREADY);
    try{
    let current = await remoteTerminal(io.hc,addr);
    if (!current.stamp.kind || (kind && current.stamp.kind !== kind) || !current.stamp.pid || !current.stamp.created || !current.stamp.cwd)
      throw new Error(REMOTE_UNREADY);
    if (expected && !matches(expected,current.stamp)) throw new Error(REMOTE_UNREADY);
    if (initial && (!same(initial.link,current.link) || !same(initial.stamp,current.stamp))) throw new Error(REMOTE_UNREADY);
    if(io.checkSession){
      if(!await io.checkSession(current.t))throw new Error(REMOTE_UNREADY);
      const after=await remoteTerminal(io.hc,addr);
      if(!same(current.link,after.link)||!same(current.stamp,after.stamp))throw new Error(REMOTE_UNREADY);
      current=after;
    }
    initial ??= current;
    return current;
    }catch{invalid=true;throw new Error(REMOTE_UNREADY);}
  };
  const guarded = {...io, verify, hc:async args => {
    if (!['send','keys','read'].includes(args[0])) return io.hc(args);
    if (args[1] !== addr) return remoteFailure();
    try {
      const {t} = await guarded.verify();
      if (args[0] !== 'send') return io.hc(args);
      const state = t.status?.state;
      // Use the core's conditional delivery rather than an unconditional paste
      // after our lookup. A shell that lost the agent's report cannot receive it.
      if (state === 'blocked') return {code:1,stdout:'',stderr:'{"error":{"kind":"blocked","message":"The agent is waiting on its own dialog."}}'};
      if (!['idle','working','done'].includes(state) || !io.send) return remoteFailure();
      return await io.send(addr,args[2],state === 'working' ? 'working' : 'idle');
    } catch { return remoteFailure(); }
  }};
  return guarded;
}

// Explicit reopening only. The machine-local helper owns the same lock and
// record as the scheduler; an acknowledgement is not readiness. Never send a
// prompt in this operation. A missing/old helper fails closed.
/** @param {any} expected */
export async function reopenRemote(io,addr,expected = null) {
  const before = await remoteTerminal(io.hc,addr);
  if (expected && !same(expected,before.stamp)) throw new Error(REMOTE_UNREADY);
  const request = { core:before.link.id, terminal:addr.split('/').pop(), stamp:before.stamp, captureOnly:!!expected&&!!expected.kind };
  const labels=before.t.labels??{},managed=labels["herdr.task"]||labels["herdr.feature"]||labels["herdr.coordinator.space"]||["coordinator","feature","worker"].includes(labels["herdr.role"])||["assistant","coordinator"].includes(before.t.template);
  if(managed&&!request.captureOnly){
    const gate=await io.exec(before.link.machine,['herdr-task','reboot-admission',JSON.stringify({version:1,admissionMode:"scoped",op:"status",owner:before.link.id})]);
    let state;try{state=JSON.parse(gate.stdout);}catch{}
    if(gate.code||state?.version!==1||state.admissionMode!=="scoped"||state.owner!==before.link.id||!Number.isInteger(state.epoch)||state.hold)throw new Error("Managed admission is held or unavailable on this owner.");
    request.admissionEpoch=state.epoch;
    if(!same(before.link,await remoteConnection(io.hc,addr)))throw new Error(REMOTE_UNREADY);
  }
  const r = await io.exec(before.link.machine,['herdr-task','_remote-session',JSON.stringify(request)]);
  if (r?.code !== 0) {
    let message; try { message = JSON.parse(r.stdout).error; } catch {}
    throw new Error(message || REMOTE_UNREADY);
  }
  let receipt; try { receipt = JSON.parse(r.stdout); } catch { throw new Error(REMOTE_UNREADY); }
  if (!receipt?.session || !receipt?.kind || !receipt?.pid) throw new Error(REMOTE_UNREADY);
  const after = await remoteTerminal(io.hc,addr);
  let record;try{record=JSON.parse(after.t.labels?.["herdr.resume"]??"null");}catch{}
  if (!record||record.session!==receipt.session||record.kind!==receipt.kind||record.core!==before.link.id||record.agent_pid!==receipt.pid||record.created!==after.stamp.created||record.cwd!==receipt.cwd||record.how)throw new Error(REMOTE_UNREADY);
  if (!same(before.link,after.link) || after.stamp.kind !== receipt.kind || after.stamp.foreground !== receipt.pid ||
      after.stamp.created !== before.stamp.created || after.stamp.pid !== before.stamp.pid ||
      !same(before.stamp.binding,after.stamp.binding) || after.stamp.cwd !== receipt.cwd) throw new Error(REMOTE_UNREADY);
  return after.t;
}
