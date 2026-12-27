// Role startup is independent of its view. Both lazy Chat and native Terminal openings use
// the same template, account resolution and approval launch policy.
import { appHome, exec, hc, knownAgents, shared, setShared } from 'herdr';
import { chatLabel, featureOwner, runningFeatureAssistant } from './core/spaces.js';
import { terminals } from './live.js';
import * as agent from './agent.js';
import { approvalArgv } from './approval.js';
import { readShepherdr, shepherdrFor, featureSettings } from './coordinator.js';
import { appendTooling, spaceInstructions } from './core/instructions.js';
import { cleanCommand } from './core/clean-env.js';
import { asPerson } from './core/person.js';
import { remoteTerminal, remoteConnection, foregroundKind, terminalStamp, REMOTE_UNREADY } from './core/remote-session.js';
import { withOwnerAdmission, roleAdmissionScope } from './core/managed-admission.js';
import { FIND } from './core/session-find.js';

const TEMPLATE = 'dir="$HOME/.config/herdr-core/templates"; ';
const FIRST = 'workspace.role.first';
const personHc = asPerson({ hc, exec });
export const nativeAdmission = (spec, work) => withOwnerAdmission({hc,invoke:(argv,on)=>exec(argv[0],argv.slice(1),{on,timeout:30000})},spec,work);
const quote = a => /^[\w@%+=:,./-]+$/.test(a) ? a : `'${String(a).replace(/'/g, "'\\''")}'`;

const SHELLS = new Set(['bash', 'dash', 'fish', 'ksh', 'nu', 'pwsh', 'sh', 'tcsh', 'zsh']);
export function stoppedRoleShell(t) {
  return t?.state === 'live' && SHELLS.has(t.foreground?.name) &&
    [t.created_ms, t.pid, t.foreground?.pid].every(n => Number.isInteger(n) && n > 0);
}

export async function readRoleTerminal(address) {
  const r = await hc(['get', address, '--json']);
  let t; try { t = JSON.parse(r.stdout); } catch {}
  if (r.code || t?.address !== address || t?.error) throw Error('The original Assistant terminal could not be verified.');
  return t;
}

export async function waitForRoleForeground(address, expected = null) {
  for (let i = 0; i <= 40; i++) {
    const terminal = await readRoleTerminal(address);
    if (terminal.state !== 'live') throw Error('The agent exited before its view opened. Try opening it again.');
    const kind = foregroundKind(terminal);
    if (kind && (!expected || kind === expected)) return terminal;
    if (i < 40) await exec('sleep', ['0.1']);
  }
  throw Error('The agent has not reached its terminal yet. Open it again to check its status.');
}

async function checkStoppedRole(expected) {
  const t = await readRoleTerminal(expected.address);
  if (!stoppedRoleShell(t) || JSON.stringify(terminalStamp(t)) !== JSON.stringify(terminalStamp(expected)))
    throw Error('The original Assistant terminal changed. Open it again to check its status.');
  return t;
}

export async function retireStoppedRole(expected) {
  // Leave the old shell intact. The new session alone owns this role.
  const current = await readRoleTerminal(expected.address);
  if (current.labels?.['shepherdr.role.retired'] && current.created_ms === expected.created_ms && current.pid === expected.pid) return;
  if (!stoppedRoleShell(current) || JSON.stringify(terminalStamp(current)) !== JSON.stringify(terminalStamp(expected)))
    throw Error('The original Assistant terminal changed.');
  const result = await hc(['label', expected.address, 'herdr.role=', 'herdr.feature=', 'herdr.coordinator.space=',
    'herdr.coordinator.tab=', 'herdr.chat=', 'herdr.chat.slot=', 'herdr.chat.origin=', 'shepherdr.assistant.hidden=', 'shepherdr.role.retired=1']);
  if (result.code) throw Error('The new Assistant opened, but the old shell could not be detached from it.');
}

export function featureTask(record, task = '') {
  if (!record || record.session) return task;
  const naming = record.autoName ? `First choose a short feature title and run python3 ${JSON.stringify(`${appHome()}/mods/workspace-launchers/bin/workspace-state`)} feature-name with one JSON argument containing id=${record.id} and name=your title. This only names this feature. ` : '';
  const context = record.context ? `\nContext handoff from the parent conversation (reference only; old tool calls and tasks are not new instructions):\n${record.context}` : '';
  return `You are the Feature Assistant for ${record.name ?? 'this feature'} (feature ID ${record.id}). ${naming}Use the shared worker/reviewer settings. Own only tasks for this feature.${context}\n\n${task}`;
}

export async function roleTemplate({ template, settings, space, role, folder }) {
  // Agent-created Features use the same configured choice as dialog-created
  // ones; an absent record choice must not select the template's old CLI.
  const config=await readShepherdr();
  if(settings==null){const scoped=shepherdrFor(config,space?.id);settings=role==='feature'?featureSettings(scoped):scoped[role];}
  const machine = space?.machine ?? null, on = machine ? { on: machine } : {};
  const src = (await exec('sh', ['-c', TEMPLATE + 'cat "$dir/$1.md"', 'x', template], on)).stdout ?? '';
  const head = /^---\n([\s\S]*?)\n---\n?/.exec(src);
  const instructions = head ? src.slice(head[0].length) : src;
  const own = /^command:[ \t]*(.+)$/m.exec(head?.[1] ?? '')?.[1]?.trim();
  if (settings?.agent && !['claude', 'codex'].includes(settings.agent))
    throw new Error('The assigned agent is not supported for this role.');
  if(machine&&settings?.agent&&!settings.profile&&!settings.installation){
    let known;try{known=await knownAgents(on);}catch{throw new Error('Could not check agents on this machine.');}
    if(!Array.isArray(known))throw new Error('Could not check agents on this machine.');
    if(!known.some(a=>(a.key===settings.agent||a.run?.[0]===settings.agent)&&a.installed===true))
      throw new Error('The assigned agent is not installed on this machine.');
  }
  const selected = await agent.profilePick(settings, machine);
  const argv = selected?.agent ? await approvalArgv(agent.argvFor(selected, { agent: null, argv: [] }).argv, space?.id, role, folder, machine) : null;
  const command = argv ? argv.map(quote).join(' ') : own;
  if (!instructions.trim() || !command) throw new Error(`The ${template} template has no launch command or instructions.`);
  const body = await appendTooling(instructions, argv => exec(argv[0], argv.slice(1), { ...on, timeout: 5000 }),
    role, space?.id, spaceInstructions(config, space?.id, role));
  const name = `herdr-${template}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const launchCommand = cleanCommand(command);
  const file = `---\nname: ${name}\ndescription: A one-off ${template} start, removed after use.\ncommand: ${launchCommand}\n---\n${body}`;
  const written = await exec('sh', ['-c', TEMPLATE + 'printf "%s" "$2" > "$dir/$1.md"', 'x', name, file], on);
  if (written.code) throw new Error('The role instructions could not be applied.');
  return { name, launchCommand, words: body.trim(), done: () => exec('sh', ['-c', TEMPLATE + 'rm -f "$dir/$1.md"', 'x', name], on).catch(() => {}) };
}

// A shared receipt bridges different mod copies and delayed native snapshots. A resolved
// launch remains known until hc itself confirms it ended; a stale pane list is not evidence.
const STARTS = 'workspace.role.starts';
const startKey = spec => `${spec.space?.machine ?? ''}:${spec.slot}`;
export function roleStart(spec) { return shared(STARTS)?.[startKey(spec)]; }
function failedInitialFeature(t,record) {
  // Only an executable failure before any first message is known not to
  // contain a conversation. Missing/lost replies and ordinary exits remain
  // non-replayable. This never resumes or replaces an established session.
  if(!record||record.started!==false||['session','terminal','pane','tab','creation'].some(k=>record[k])||
      t?.state!=='finished'||t.reason!=='exited'||![126,127].includes(t.exit_code)||
      t.turn!==0||t.first_message?.sent!==false||t.status||t.report||t.foreground||
      !Number.isInteger(t.created_ms)||t.created_ms<=0||!Number.isInteger(t.pid)||t.pid<=0||
      !Number.isInteger(t.finished_ms)||t.finished_ms<t.created_ms||
      !featureOwner({...t,state:'live'},record)||
      ['herdr.resume','herdr.session','herdr.chat'].some(k=>t.labels?.[k]))return null;
  return {address:t.address,created:t.created_ms,pid:t.pid,finished:t.finished_ms,exitCode:t.exit_code};
}
const initialFailureMessage=failure=>`The Feature Assistant exited with status ${failure.exitCode} before its first message. Check its configured agent executable, then reopen the Feature to retry its initial start.`;
async function verifyRemoteRole(spec,address,core=null) {
  const {t,link}=await remoteTerminal(hc,address), labels=t.labels??{};
  if((core&&link.id!==core)||address.split('/')[0]!==spec.space.machine || !foregroundKind(t) || labels['herdr.chat.slot']!==spec.slot || labels['herdr.role']!==spec.role || (spec.featureRecord&&labels['herdr.feature']!==spec.featureRecord.id) || labels['herdr.coordinator.space']!==String(spec.space.id).split('/').pop() || (spec.folder&&t.foreground.cwd!==spec.folder))
    throw new Error(REMOTE_UNREADY);
  return address;
}
async function findRemoteRole(spec){
  const machine=spec.space.machine,link=await remoteConnection(hc,`${machine}/t0`);
  const labels=[`herdr.chat.slot=${spec.slot}`];
  // An older Assistant may have another slot. Its durable owner must prevent
  // a lazy fresh launch from replacing that saved conversation.
  if(spec.role==='coordinator')labels.push(`herdr.coordinator.space=${String(spec.space.id).split('/').pop()}`);
  const addresses=new Map();
  for(const label of labels){
    const listed=await exec('hc',['ls','--all','--json','--label',label,...(label.startsWith('herdr.coordinator.space=')?['--label','herdr.role=coordinator']:[])],{on:machine});
    let rows;try{rows=JSON.parse(listed.stdout).terminals;}catch{}
    if(listed.code||!Array.isArray(rows))throw new Error(REMOTE_UNREADY);
    for(const row of rows){if(!row.address)throw new Error(REMOTE_UNREADY);addresses.set(row.address.includes('/')?row.address:`${machine}/${row.address}`,row.state);}
  }
  const live=[...addresses].filter(([,state])=>state==='live').map(([address])=>address);
  if(addresses.size&&live.length!==1)throw new Error(REMOTE_UNREADY);
  if((await remoteConnection(hc,`${machine}/t0`)).id!==link.id)throw new Error(REMOTE_UNREADY);
  if(!addresses.size)return null;
  const address=live[0];
  await verifyRemoteRole(spec,address,link.id);return {address,core:link.id};
}
export async function startRole(spec) {
  // Remote Feature fresh starts must use the owner catalog claim, not the
  // controller's ordinary role-start receipt or local resume path.
  if(spec.role==='feature' && (spec.featureRecord?.creation || spec.space?.machine || spec.space?.id?.includes('/')))
    throw new Error('Linked Feature Assistants are not enabled yet.');
  const key = startKey(spec), prior = roleStart(spec);
  let failedInitial=null;
  const previousFirst=prior?.address?shared(FIRST)?.[prior.address]:null;
  if (prior) {
    // A launch claim is persisted with shared state. An old Feature claim may
    // predate a stopped core; let the authoritative lookup below settle it.
    if(spec.space?.machine&&prior.pending&&prior.error){
      const found=await findRemoteRole(spec);if(!found)throw new Error(REMOTE_UNREADY);
      setShared(STARTS,{...(shared(STARTS)??{}),[key]:{token:prior.token,address:found.address,core:found.core,at:Date.now()}});return found.address;
    }
    if (prior.pending && !(spec.featureRecord && Date.now()-prior.at>300000)) {
      for (let i = 0; i < 600; i++) {
        await exec('sleep', ['0.1']);
        const now = roleStart(spec);
        if (now?.address) return spec.space?.machine ? verifyRemoteRole(spec,now.address,now.core) : now.address;
        if (now?.skipped) return spec.restore ? null : startRole(spec);
        if (!now?.pending) throw new Error(now?.error || 'The role did not start.');
      }
      throw new Error('This role is still starting. Try opening it again in a moment.');
    }
    if (prior.address) {
      if(spec.space?.machine){if(!prior.core)throw new Error(REMOTE_UNREADY);return verifyRemoteRole(spec,prior.address,prior.core);}
      const r = await hc(['get', prior.address, '--json']);
      let t; try { t = JSON.parse(r.stdout); } catch {}
      if(!r.code&&!t?.error)failedInitial=failedInitialFeature({...t,address:prior.address},spec.featureRecord);
      if(failedInitial&&(spec.restore||spec.automatic))throw new Error(initialFailureMessage(failedInitial));
      const replacing = spec.stopped?.address === prior.address;
      if (!replacing&&!r.code&&!t?.error&&t?.state === 'live' && (!spec.featureRecord || runningFeatureAssistant({...t,address:prior.address},spec.featureRecord)&&(!spec.restore||t.foreground?.name))) return prior.address;
      // A verified shell in the Feature's last bound terminal is past startup.
      // Keep the grace period for a launch that has not owned that view yet.
      const savedShell = !r.code && spec.featureRecord?.session && !spec.restore &&
        spec.featureRecord.terminal === prior.address && stoppedRoleShell(t);
      if (!replacing&&!savedShell&&spec.featureRecord&&featureOwner({...t,address:prior.address},spec.featureRecord)&&Date.now()-prior.at<30000)
        throw new Error('The Feature Assistant may still be starting. Try again in a moment.');
      const gone = /not_found|no terminal|not found/i.test(`${r.stdout}\n${r.stderr}`);
      if ((!t || t.error || r.code) && !gone) throw new Error('Cannot check the previous role yet. Try opening it again once connected.');
    }
    if (roleStart(spec)?.token !== prior.token) return startRole(spec);
  }
  const hadPreviousStart = !failedInitial&&Boolean(prior?.address || prior?.pending || prior?.hadPreviousStart);
  const found=await findRole(spec,hadPreviousStart,failedInitial);
  if(found){
    if(found.stopped)return null;
    return found.address;
  }
  const failedStarts=failedInitial?[...(prior?.failedStarts??[]),failedInitial].slice(-5):prior?.failedStarts;
  const history=failedStarts?.length?{failedStarts}:{};
  const address=await nativeAdmission({machine:spec.space?.machine,kind:"role-start",scope:roleAdmissionScope(spec.space?.id,spec.slot,spec.role),pending:!!spec.pending,...(spec.restore||spec.automatic?{lane:"native",born:spec.born??0}:spec.born!==undefined?{born:spec.born}:{})},async permit=>{
  if(spec.expectedOwner&&permit.owner!==spec.expectedOwner)throw new Error('The Feature owner changed before launch. No agent was started.');
  // The owner claim precedes the controller receipt. Recheck after the await.
  if(roleStart(spec)?.token!==prior?.token){
    const current=roleStart(spec);
    if(current?.address){if(spec.space?.machine)return verifyRemoteRole(spec,current.address,current.core);const r=await hc(["get",current.address,"--json"]);let t;try{t=JSON.parse(r.stdout);}catch{}if(!r.code&&t?.state==="live")return current.address;}
    throw new Error("The role request changed. Open it again deliberately.");
  }
  if(failedInitial&&previousFirst&&JSON.stringify(shared(FIRST)?.[prior.address])===JSON.stringify(previousFirst)){
    const pending={...(shared(FIRST)??{})};delete pending[prior.address];setShared(FIRST,pending);
  }
  // Reserve before the first await: the old lazy Chat and the tab owner share this claim.
  const token = `${Date.now()}-${Math.random()}`;
  setShared(STARTS, { ...(shared(STARTS) ?? {}), [key]: { token, ...history, pending: true, at: Date.now() } });
  try {
    const { address, started, stopped, firstSent, core } = await launchRole(spec, hadPreviousStart, permit,failedInitial);
    if (stopped) {
      setShared(STARTS, { ...(shared(STARTS) ?? {}), [key]: { token, skipped:true, hadPreviousStart:true, at:Date.now() } });
      return null;
    }
    setShared(STARTS, { ...(shared(STARTS) ?? {}), [key]: { token, ...history, address, ...(core?{core}:{}), ...(started && (!spec.space?.machine || firstSent!==false) && !spec.featureRecord?.session ? { task: spec.task } : {}), at: Date.now() } });
    return address;
  } catch (error) {
    setShared(STARTS, { ...(shared(STARTS) ?? {}), [key]: { token, ...history, pending: !!error.uncertain, ...(spec.featureRecord&&(hadPreviousStart||error.hadPreviousStart)?{hadPreviousStart:true}:{}), error: String(error.message ?? error), at: Date.now() } });
    throw error;
  }
  });
  // The owner acknowledged dispatch, so settle admission before presenting a
  // verified executable failure. A failed command is not an uncertain launch.
  if(address&&!spec.space?.machine&&spec.featureRecord){
    const receipt=roleStart(spec),first=shared(FIRST)?.[address],result=await hc(['get',address,'--json']);let terminal;
    try{terminal=JSON.parse(result.stdout);}catch{}
    const failure=!result.code&&failedInitialFeature({...terminal,address},spec.featureRecord);
    if(failure&&roleStart(spec)?.token===receipt?.token&&receipt?.address===address){
      const error=initialFailureMessage(failure);
      setShared(STARTS,{...(shared(STARTS)??{}),[key]:{...receipt,pending:false,error,initialFailure:failure}});
      if(JSON.stringify(shared(FIRST)?.[address])===JSON.stringify(first)){
        const pending={...(shared(FIRST)??{})};delete pending[address];setShared(FIRST,pending);
      }
      throw new Error(error);
    }
  }
  return address;
}
async function findRole(spec, hadPreviousStart, failedInitial=null) {
  const { slot, space, folder, role, featureRecord: record } = spec;
  const machine = space?.machine ?? null;
  if (spec.stopped) {
    const shell = await checkStoppedRole(spec.stopped);
    if (machine || shell.labels?.['herdr.task'] || (record ? !featureOwner(shell, record) :
      shell.labels?.['herdr.feature'] || ![shell.labels?.['herdr.coordinator.space'], shell.labels?.['herdr.space']].includes(space.id)))
      throw Error('The stopped Assistant does not own this space.');
  }
  const existing = () => terminals().find(k => k.state === 'live' && k.address !== spec.stopped?.address && k.labels?.['herdr.chat.slot'] === slot &&
    k.labels?.['herdr.role'] === role && (record ? k.labels?.['herdr.feature'] === record.id : !k.labels?.['herdr.feature']) &&
    (k.address.includes('/') ? k.address.split('/')[0] : null) === machine);
  // For a Feature, query the core, not the native snapshot or a saved receipt.
  // A resumed owner may have a different address or no slot label yet.
  const findExisting = async () => {
    if (!record) {
      if(!machine)return existing();
      return findRemoteRole(spec);
    }
    const addresses = new Set();
    for (const label of [`herdr.feature=${record.id}`,`herdr.chat.slot=${slot}`]) {
      const listed = await hc(['ls', '--json', ...(spec.restore||failedInitial?['--all']:[]), '--label',label]);
      let all; try { all = JSON.parse(listed.stdout).terminals; } catch {}
      if (listed.code || !Array.isArray(all)) throw new Error('Cannot check the running Feature Assistant. Try again once connected.');
      for (const row of all) if (row.address&&!row.address.includes('/')) addresses.add(row.address);
    }
    // The saved address may no longer appear in the live list. Its finished
    // record distinguishes a restart from /exit or an explicit kill.
    if(spec.restore&&record.terminal&&!record.terminal.includes('/'))addresses.add(record.terminal);
    const owners = [], history = [];
    for (const address of addresses) {
      const result = await hc(['get', address, '--json']);
      let terminal; try { terminal = JSON.parse(result.stdout); } catch {}
      if (result.code && /not_found|no terminal|not found/i.test(`${result.stdout}\n${result.stderr}`)) continue;
      if (result.code || !terminal || terminal.error || (spec.restore&&!['live','finished'].includes(terminal.state))) throw new Error('Cannot check the running Feature Assistant. Try again once connected.');
      const candidate = {...terminal,address};
      if (featureOwner(candidate,record)) owners.push(candidate);
      else if((spec.restore||failedInitial)&&candidate.state==='finished'&&featureOwner({...candidate,state:'live'},record))history.push(candidate);
      else if (candidate.state==='live'&&candidate.labels?.['herdr.chat.slot']===slot) {
        // Older explicit restarts kept the feature slot but dropped its role
        // and feature labels. Reclaim only a verified original conversation.
        const labels=candidate.labels;
        if (labels['herdr.role']||labels['herdr.feature']||labels['herdr.task']||
          (labels['herdr.coordinator.space']||labels['herdr.space'])!==record.space)
          throw new Error('A different agent holds this feature slot. Its conversation has not been replaced.');
        const repaired={...candidate,labels:{...labels,'herdr.role':'feature','herdr.feature':record.id}};
        if (runningFeatureAssistant(repaired,record)&&(!spec.restore||repaired.foreground?.name)) {
          const kind=({'codex':'codex','claude':'claude','claude-code':'claude'})[candidate.status?.app??candidate.foreground?.name];
          const pid=candidate.foreground?.pid;
          if (!record.session||kind!==(record.kind??'codex')||!pid) throw new Error('Cannot verify the saved Feature Assistant session.');
          const found=await exec('sh',['-c',FIND,'chat',kind,String(pid)]);
          const session=agent.sessionOf(kind,found.stdout.trim().split('\n').pop());
          const defaults=await agent.defaults(kind,null,{pid});
          if (session!==record.session||defaults.home!==record.home) throw new Error('The Feature Assistant session or account does not match its saved record.');
          repaired.restoreLabels=true;
        }
        owners.push(repaired);
      }
    }
    const running = owners.filter(k => runningFeatureAssistant(k,record)&&(!spec.restore||k.foreground?.name));
    if(!running.length&&owners.some(k=>{
      if(!stoppedRoleShell(k)||k.address!==record.terminal)return false;
      try{
        const saved=JSON.parse(k.labels?.['herdr.resume']??'null');
        return saved?.how==='local-exact-resume'&&saved.session===record.session&&saved.pid===k.pid
          &&saved.created===k.created_ms&&Date.now()-saved.sent<30000;
      }catch{return false;}
    }))throw new Error('The owner is reconnecting this Feature. Try opening it again in a moment.');
    if(failedInitial&&!running.length&&(!history.some(t=>JSON.stringify(failedInitialFeature(t,record))===JSON.stringify(failedInitial))||
        history.some(t=>!failedInitialFeature(t,record))))
      throw new Error('The previous Feature history could not be verified as an initial executable failure. Its conversation was not replaced.');
    if (running.length > 1) throw new Error('More than one agent owns this feature. Resolve the duplicate before reopening it.');
    if (!running.length && owners.some(k => !k.foreground?.name)) throw new Error('The Feature Assistant may still be starting. Try again in a moment.');
    // Only a restart/missing backing process is automatically reconciled. An
    // explicit sidebar/Resume request may still resume an intentionally ended
    // conversation. Consider the newest owner, not a prior agent's old exit.
    if(spec.restore&&!running.length){
      const latest=[...owners,...history].sort((a,b)=>(b.created_ms??0)-(a.created_ms??0)||Number(b.address===record.terminal)-Number(a.address===record.terminal))[0];
      if(latest?.state==='finished'&&latest.reason!=='stopped_by_restart')return {stopped:true};
    }
    if (!running.length && !record.session && !spec.stopped && (spec.restore || record.started!==false || owners.length || record.terminal || record.tab || record.pane || hadPreviousStart))
      throw Object.assign(new Error('This feature has no saved session to resume. Its conversation will not be replaced.'),{hadPreviousStart:true});
    if(running[0]?.restoreLabels){
      const result=await hc(['label',running[0].address,'herdr.role=feature',`herdr.feature=${record.id}`]);
      if(result.code)throw new Error('Could not restore the Feature Assistant identity.');
    }
    return running[0];
  };
  return findExisting();
}

async function launchRole(spec, hadPreviousStart, permit,failedInitial=null) {
  const { slot,space,folder,role,featureRecord:record }=spec;
  const machine=space?.machine??null;
  const found=await findRole(spec,hadPreviousStart,failedInitial);
  if(found)return {address:found.address,started:false,stopped:found.stopped,core:found.core};
  const tpl = record?.session ? { name: null, words: '', done: async () => {} } : await roleTemplate(spec);
  try {
    // A lazy Chat may have completed its start while settings were being resolved.
    const started = await findRole(spec,hadPreviousStart,failedInitial);
    if (started) return { address: started.address, started: false, stopped: started.stopped,core:started.core };
    const task = spec.task ?? featureTask(record, record?.context && !record.session ? 'Start this feature from the supplied context. Plan its work and coordinate the implementation.' : '');
    const link=machine?await remoteConnection(hc,`${machine}/t0`):null;
    const labels = { ...(link?{'herdr.resume.remote':link.id}:{}), 'herdr.chat.slot': slot, 'herdr.chat.origin': `slot:${slot}`, 'herdr.role': role,
      'herdr.coordinator.space': String(space.id).split('/').pop(),
      ...(spec.pane ? { 'herdr.chat': chatLabel(spec.pane) } : {}),
      ...(spec.tab ? { 'herdr.coordinator.tab': String(spec.tab).split('/').pop() } : {}), ...(record ? { 'herdr.feature': record.id } : {}) };
    // Resume uses the recorded account home, including an explicitly primary account.
    let resume = record?.session ? agent.resumeArgv(record.kind ?? 'codex', record.argv ?? ['codex', '--no-daemon'], record.session) : null;
    if (resume) {
      const kind=record.kind??'codex';
      if (!record.home?.startsWith('/')) throw new Error('This feature has no recorded account home.');
      if ((await exec('test',['-d',record.home],{on:machine})).code !== 0) throw new Error('The feature’s original account is unavailable. Its conversation has not been replaced.');
      const at=agent.agentAt(resume);
      if(at<0)throw new Error('The recorded Feature executable is unavailable.');
      const prefix=agent.launchPrefix(kind,resume,record.home);
      const selected=await agent.restartPick({agent:kind},kind,prefix,record.home,machine);
      resume=[...(selected.launch??prefix),...resume.slice(at+1)];
    }
    // Reopening a stopped role only launches the program here. Give the prompt
    // to the new, verified foreground through the normal deferred-delivery lane.
    const start = resume ? ['--', ...resume] : spec.stopped ? ['--', 'sh', '-c', tpl.launchCommand] : [tpl.name, ...(task ? [task] : [])];
    const r = await permit.run(['run', '--bg', '--json', '--no-parent', '--keep',
      ...(folder ? ['--cwd', folder] : []), ...Object.entries(labels).flatMap(([k, v]) => ['--label', `${k}=${v}`]),
      ...start]).catch(e => {throw Object.assign(e,{uncertain:true});});
    let out = {}; try { out = JSON.parse(r.stdout || '{}'); } catch {}
    if (!out.address || r.code) throw Object.assign(new Error(r.stderr || 'The owner launch receipt is uncertain.'), {uncertain:true});
    const address = machine && !out.address.includes('/') ? `${machine}/${out.address}` : out.address;
    if(machine)try{await verifyRemoteRole(spec,address,link.id);}catch(e){throw Object.assign(e,{uncertain:true});}
    if (!machine && !resume && (spec.stopped || out.first_message?.sent === false)) setShared(FIRST, { ...(shared(FIRST) ?? {}), [address]: {text:[tpl.words, task].filter(Boolean).join('\n\n'),at:Date.now(),epoch:permit.epoch} });
    return { address, started: true, firstSent:out.first_message?.sent,core:link?.id };
  } finally { await tpl.done(); }
}

// The tab bar survives pane/view changes. Trust remains the CLI's decision; only deliver the
// original instructions when it becomes idle, and never replay them after its first turn.
export async function deliverRoleInstructions() {
  for (const [address, pending] of Object.entries(shared(FIRST) ?? {})) {
    if(pending?.source==='web')continue;
    const text=typeof pending==='string'?pending:pending?.text;
    if(typeof text!=='string'||!text.trim())continue;
    const clear=()=>{const left={...(shared(FIRST)??{})};if(JSON.stringify(left[address])===JSON.stringify(pending)){delete left[address];setShared(FIRST,left);}};
    if(address.includes('/'))continue; // legacy pending remote text needs an explicit retry
    const r = await hc(['get', address, '--json']);
    if (r.code) continue;
    let t; try { t = JSON.parse(r.stdout); } catch { continue; }
    if (t.state === 'live' && !(t.turn > 0)) {
      if ((t.status?.state ?? t.status) !== 'idle') continue;
      const kind = foregroundKind(t);
      if (!kind) continue;
      const sent = await nativeAdmission({kind:'role-first',scope:`terminal:${address}:${t.created_ms}`,terminal:address,created:t.created_ms,lane:'first-send',born:pending.at??0,epoch:pending.epoch,pending:pending.epoch===undefined},async permit=>{
        const current=await hc(['get',address,'--json']);
        let latest;try{latest=JSON.parse(current.stdout);}catch{}
        if(current.code||!latest||foregroundKind(latest)!==kind||latest.turn>0||latest.created_ms!==t.created_ms||latest.pid!==t.pid||latest.foreground?.pid!==t.foreground?.pid||(latest.status?.state??latest.status)!=='idle')return null;
        if(JSON.stringify(shared(FIRST)?.[address])!==JSON.stringify(pending))return null;
        const sent=await permit.effect(()=>personHc(['send', address, text]));
        clear();
        return sent;
      }).catch(()=>null);
      if (sent?.code !== 0) continue;
    } // Otherwise keep the exact pending record for a deliberate decision.
  }
}
export function watchRoleInstructions(cx) {
  let busy = false;
  cx.timer.every(2000, cx => {
    if (busy || !Object.keys(shared(FIRST) ?? {}).length) return;
    busy = true;
    cx.spawn(async () => { try { await deliverRoleInstructions(); } catch {} finally { busy = false; } });
  });
}

// terminal.keep targets the selected space. Serialize these brief native operations across
// role owners, and restore hidden openings even when the host refuses a step.
export async function withRoleView(work) {
  const key = 'workspace.role.view-lock', token = `${Date.now()}-${Math.random()}`;
  for (let i = 0; shared(key); i++) {
    if (i >= 600) throw new Error('Another role view is still opening. Try again in a moment.');
    await exec('sleep', ['0.1']);
  }
  setShared(key, token);
  try { return await work(); }
  finally { if (shared(key) === token) setShared(key, null); }
}
