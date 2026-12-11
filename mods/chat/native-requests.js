// Native-only request observation. No policy helper, answers, flags or cleanup.
// A shared snapshot contains correlation metadata, not the original request payload.
import { permissionStatus, requestHash, words } from './core/asks.js';
import { liveTaskTerminal } from './core/task-owner.js';

export const INBOX_REQUESTS = 'inbox.requests';
export const INBOX_REFRESH = 'inbox.requests.refresh';
export const UNKNOWN_END = 'No longer waiting · outcome not reported';
export const TERMINAL_END = 'Sent to Terminal · final result not reported';
// Empty hand-back receipts alone cannot distinguish Terminal from native
// review. A later exact end receipt can supply that explanation.
export const HANDOFF_END = 'Handed back to CLI · final result not reported';
export const pendingEnd = e => e?.how===UNKNOWN_END || e?.how===HANDOFF_END;
export const END_WINDOW = 120000;
const MAX_ENDS = 64;
export const sameRequestValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export const requestIdentity = row => JSON.stringify([row.id,row.terminal,row.requestHash,row.owner,...(row.fileReceipt?[row.fileReceipt]:[])]);
export const requestOwner = t => t && typeof t.address === 'string' && t.state === 'live' && (t.created_ms != null || t.pid != null) ? {
  address: t.address, created: t.created_ms ?? null, pid: t.pid ?? null, folder: t.cwd ?? null,
  task: t.labels?.['herdr.task'] ?? null, taskSpace: t.labels?.['herdr.task.space'] ?? null,
  feature: t.labels?.['herdr.feature'] ?? null, featureBinding: t.labels?.['herdr.feature.binding'] ?? null,
  space: t.labels?.['herdr.space'] ?? t.labels?.['herdr.coordinator.space'] ?? null,
  slot: t.labels?.['herdr.chat.slot'] ?? null, origin:t.labels?.['herdr.chat.origin']??null, chat:t.labels?.['herdr.chat']??null,
  role: t.labels?.['herdr.role'] ?? null, featureStart:t.labels?.['herdr.feature.start']??null,
  foreground:t.foreground?.pid??null, foregroundFolder:t.foreground?.cwd??null,
} : null;
const optionalOwnerFields=new Set(['created','pid','folder','foreground','foregroundFolder']);
function stampMatches(expected,actual) {
  if(!expected||!actual)return false;
  // List summaries sometimes omit foreground or process information. They
  // still must have a generation (creation stamp or PID). A fuller owner
  // lookup can add fields, but cannot contradict any observed identity.
  return Object.keys(expected).every(k=>optionalOwnerFields.has(k)&&expected[k]===null || sameRequestValue(expected[k],actual[k]));
}
const stampConflicts=(expected,actual)=>!!expected&&!!actual&&Object.keys(expected).some(k=>
  !(optionalOwnerFields.has(k)&&(expected[k]===null||actual[k]===null))&&!sameRequestValue(expected[k],actual[k]));
export const ownerMatches=(row,t)=>stampMatches(row?.owner,requestOwner(t));
export const copiedTaskBinding = task => task ? JSON.stringify([task.key,task.id,task.ref,task.folder,task.space??task.queue?.space,task.feature??null,task.featureOwner??null]) : null;
export function taskMatchesRequest(row,task,terminal) {
  const space=task?.space??task?.queue?.space;
  return !!task?.key && typeof task.key==='string' && typeof task.id!=='undefined' && !!task.folder && !!space && !task.featureOwner &&
    row?.owner?.task===task.key && row.owner.taskSpace===space && !row.owner.featureBinding &&
    (row.owner.feature??null)===(task.feature??null) && ownerMatches(row,terminal) &&
    liveTaskTerminal(terminal,{machine:null,slug:task.key.split('#')[0],id:task.id},{...task,space});
}
export const inboxSnapshot = shared => shared(INBOX_REQUESTS) ?? {phase:'pending', revision:0, engine:0, rows:[], closed:[]};
// Missing metadata is unknown, never a claim that policy evaluation is active.
export function nativeApproval(req,status,advice,id,firstSeen,now=Date.now()) {
  return displayApproval(permissionStatus(req,status,advice,id),status,id,firstSeen,now);
}
export function displayApproval(approval,_status,_id,_firstSeen,_now=Date.now()) {
  return approval;
}
export const approvalChecking = approval => ['reading','checking'].includes(approval?.state);
export function requestPollMs(rows,closed,regular,now=Date.now()) {
  const checking=rows.filter(a=>approvalChecking(a.approval));
  if(checking.some(a=>now-(a.firstSeen??now)<5000)||closed.some(e=>pendingEnd(e)&&now-e.endedAt<5000))return 300;
  return checking.length?1000:regular;
}

// Sample twice: an incomplete directory, answer/receipt transition, or a file
// that changed during collection invalidates the entire inventory. File absence
// is only meaningful inside an available directory. A dead hook is absence;
// permission denied probing it is not. The collector never writes anything.
export const NATIVE_REQUEST_SAMPLE = String.raw`
import json, os, re, sys
root, *ended = sys.argv[1:]
reqdir, ansdir, enddir = [os.path.join(root, d) for d in ('req', 'ans', 'end')]
pattern = re.compile(r'([\w.-]+)\.(\d+)\.(\d+)')
def optional(path):
    try:
        with open(path, encoding='utf-8') as f:
            return f.read()
    except FileNotFoundError:
        return None
def sample():
    names = sorted(os.listdir(reqdir))
    # Distinguish unavailable directories from genuinely absent entries.
    answers = set(os.listdir(ansdir))
    rows, handed = [], []
    for name in names:
        if not name.endswith('.json'):
            continue
        ident = name[:-5]
        match = pattern.fullmatch(ident)
        if not match or int(match[3]) <= 0:
            raise ValueError('Invalid request id')
        base = os.path.join(reqdir, ident)
        if name in answers:
            # Only an observed empty answer with the original payload is
            # evidence of the terminal handoff, not a final decision.
            if optional(os.path.join(ansdir, name)) == '':
                text = optional(base + '.json')
                if text is None:
                    raise ValueError('Request changed')
                handed.append([ident, text])
            continue
        try:
            os.kill(int(match[3]), 0)
        except ProcessLookupError:
            continue
        text = optional(base + '.json')
        if text is None:
            raise ValueError('Request changed')
        st=os.stat(base+'.json')
        receipt=[str(x) for x in (st.st_dev,st.st_ino,st.st_size,st.st_mtime_ns,st.st_ctime_ns)]
        rows.append([ident, text, optional(base + '.status'), optional(base + '.advice'), receipt])
    if ended:
        os.listdir(enddir)
    ends = [[ident, optional(os.path.join(enddir, ident))] for ident in ended if pattern.fullmatch(ident)]
    return [rows, ends, handed]
before = sample()
if before != sample():
    raise ValueError('Requests changed')
print(json.dumps({'complete':True,'rows':before[0],'ends':before[1],'handed':before[2]}))
`;
const idPattern = /^([\w.-]+)\.(\d+)\.(\d+)$/;
const fail = () => { throw new Error('Cannot verify current requests. Try again.'); };
function payload(text) {
  let req;
  try { req = JSON.parse(text); } catch { fail(); }
  if (!req || typeof req !== 'object' || Array.isArray(req) || typeof req.tool_name !== 'string' || !req.tool_name.trim()) fail();
  return req;
}
export const receiptKey = (status, advice) => requestHash([status, advice]);
export function parseNativeRequests(result, ended) {
  if (result?.code !== 0) fail();
  let data;
  try { data = JSON.parse(result.stdout); } catch { fail(); }
  if (data?.complete !== true || !Array.isArray(data.rows) || !Array.isArray(data.ends) || !Array.isArray(data.handed)) fail();
  const ids = new Set(), rows = [], ends = new Map(), handed = new Map();
  for (const row of data.rows) {
    if (!Array.isArray(row) || ![4,5].includes(row.length)) fail();
    const [id,text,status,advice,fileReceipt] = row, match = typeof id === 'string' && idPattern.exec(id);
    if (!match || +match[3] <= 0 || ids.has(id) || typeof text !== 'string' || [status,advice].some(v => v !== null && typeof v !== 'string')) fail();
    ids.add(id);
    const req = payload(text), hash = requestHash(req),question=words(req).kind==="questions";
    if(question&&(!Array.isArray(fileReceipt)||fileReceipt.length!==5||fileReceipt.some(v=>typeof v!=="string"||!/^\d+$/.test(v))))fail();
    for (const receipt of [status,advice]) {
      if (receipt === null) continue;
      let value;
      try { value = JSON.parse(receipt); } catch { fail(); }
      if (value?.version !== 1 || value.request_hash !== hash) fail();
    }
    rows.push({id,terminal:match[1],req,requestHash:hash,status,advice,receiptKey:receiptKey(status,advice),...(question?{fileReceipt}:{})});
  }
  for (const row of data.ends) {
    if (!Array.isArray(row) || row.length !== 2 || !ended.includes(row[0]) || ends.has(row[0]) || row[1] !== null && typeof row[1] !== 'string') fail();
    ends.set(row[0],row[1]?.trim() || null);
  }
  if (ends.size !== new Set(ended).size) fail();
  for (const row of data.handed) {
    if (!Array.isArray(row) || row.length !== 2 || typeof row[0] !== 'string' || !idPattern.test(row[0]) || ids.has(row[0]) || handed.has(row[0]) || typeof row[1] !== 'string') fail();
    handed.set(row[0],requestHash(payload(row[1])));
  }
  return {rows,ends,handed};
}

// Complete snapshots only. The close journal is keyed by the *previous*
// request and owner, not the current task occupying a reused terminal. Do
// not reconcile an end filename while a request of that ID is present again.
export function requestedEnds(previous, now = Date.now()) {
  return [...new Set([...previous.rows.map(r=>r.id), ...previous.closed.filter(e=>pendingEnd(e) && now-e.endedAt<END_WINDOW).map(e=>e.id)])];
}
export function projectNativeRequests(sample, previous, owners, hidden, reason, now = Date.now()) {
  const oldById = new Map(previous.rows.map(r=>[r.id,r]));
  const retired = new Set(previous.closed.filter(e=>now-e.endedAt<END_WINDOW).map(e=>e.id));
  if(sample.rows.some(r=>retired.has(r.id)))throw new Error('A closed request identity reappeared. Refresh before deciding.');
  const rows = sample.rows.map(r => {
    const old = oldById.get(r.id), owner = owners.get(r.terminal) ?? null;
    // A request still present but bound to a changed/unavailable terminal is
    // not a new request and is never reassigned to the replacement owner.
    const identity=old?.owner??owner, created=Number(r.id.split('.').at(-2))*1000;
    const laterOwner=identity?.created!=null&&created>=1e12&&identity.created>created+999;
    // A missing summary is recoverable; a positively contradictory identity
    // or replacement payload is not. Never attribute that later close/end
    // to the original row. Missing optional summary fields alone aren't a
    // contradictory observation.
    const conflicted=!!old?.conflicted||laterOwner||!!old&&(old.requestHash!==r.requestHash||!sameRequestValue(old.fileReceipt,r.fileReceipt))||stampConflicts(identity,owner);
    const verified=!conflicted&&stampMatches(identity,owner);
    if(old&&!verified)return {...old,unverified:true,conflicted};
    const firstSeen=old?.firstSeen??now, approval=nativeApproval(r.req,r.status,r.advice,r.id,firstSeen,now);
    return {id:r.id,terminal:r.terminal,requestHash:r.requestHash,receiptKey:r.receiptKey,owner:identity,
      ...(r.fileReceipt?{fileReceipt:r.fileReceipt}:{}),firstSeen,approval,reason:reason(r.req),codex:Object.hasOwn(r.req,'turn_id'),hidden:verified&&hidden(r.terminal),unverified:!verified,conflicted};
  });
  const open = new Set(rows.map(r=>r.id));
  let closed = previous.closed.filter(e=>now-e.endedAt<END_WINDOW && !open.has(e.id));
  for (const old of previous.rows) {
    if (open.has(old.id) || !old.owner || old.conflicted) continue;
    const how = sample.ends.get(old.id) || (sample.handed.get(old.id)===old.requestHash ? HANDOFF_END : UNKNOWN_END);
    closed.push({id:old.id,terminal:old.terminal,requestHash:old.requestHash,owner:old.owner,...(old.fileReceipt?{fileReceipt:old.fileReceipt}:{}),endedAt:now,how});
  }
  closed = closed.map(e => pendingEnd(e) && sample.ends.get(e.id) ? {...e,how:sample.ends.get(e.id)} : e).slice(-MAX_ENDS);
  return {rows,closed};
}
