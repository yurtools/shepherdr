// What Claude asks the person through the PermissionRequest hook (ask-hook.sh), in words for
// the chat's card, and the hook's answers. Nothing is allowed unread, and nothing is too long
// to answer in the chat: the card shows the whole request, scrolling inside itself.
// Shared core: the source is core/asks.js (the window's mods, the service and the web app all use it);
// bin/sync-shared copies it into each mod in lib/COPIES. Edit core/asks.js, never a copy, then run bin/sync-shared.

import { claudeQuestionRows, codexQuestionRows, legacyQuestionCompatible, normalizeQuestionRequest,
  legacyQuestionAnswer, legacyAnswerText, displayedOption, projectedCodexRows, validateQuestionAnswer } from "./questions.js";

// A card shows up to this many lines (the whole of any real request), each up to LINE characters.
const SHOWN = 2000, LINE = 2000;
// An option's preview, at most this many characters.
const PREVIEW = 8000;
const clip = (s, n) => { s = String(s ?? ""); return s.length > n ? s.slice(0, n - 1) + "…" : s; };
const base = (p) => String(p ?? "").split("/").filter(Boolean).pop() ?? "";
const firstLine = (s) => String(s ?? "").split("\n")[0];

// SHA-256 of sorted ASCII JSON, for UI correlation only. The approval engine keeps its
// original request/ticket hash. Plain JS also runs in the native window (no node:crypto).
export function requestHash(req) {
  const number = v => { const d = new DataView(new ArrayBuffer(8)); d.setFloat64(0, v || 0); return 'n' + Array.from({length:8}, (_,i) => d.getUint8(i).toString(16).padStart(2,'0')).join(''); };
  const sorted = v => typeof v === 'number' ? number(v) : Array.isArray(v) ? `[${v.map(sorted).join(',')}]` : v && typeof v === 'object'
    ? `{${Object.keys(v).sort().map(k => `${JSON.stringify(k)}:${sorted(v[k])}`).join(',')}}` : JSON.stringify(v);
  const text = sorted(req).replace(/[^\x00-\x7f]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  const k = [], initial = [];
  for (let n = 2; k.length < 64; n++) {
    let prime = true;
    for (let d = 2; d * d <= n; d++) if (n % d === 0) { prime = false; break; }
    if (prime) { if (initial.length < 8) initial.push((Math.sqrt(n) % 1 * 0x100000000) | 0); k.push((Math.cbrt(n) % 1 * 0x100000000) | 0); }
  }
  const bytes = [...text].map(c => c.charCodeAt(0)), bits = bytes.length * 8;
  bytes.push(128); while (bytes.length % 64 !== 56) bytes.push(0);
  for (let i = 7; i >= 0; i--) bytes.push(i >= 4 ? 0 : (bits >>> (i * 8)) & 255);
  const h = [...initial], r = (v, n) => (v >>> n) | (v << (32 - n));
  for (let at = 0; at < bytes.length; at += 64) {
    const w = [];
    for (let i = 0; i < 64; i++) w[i] = i < 16 ? (bytes[at+i*4]<<24 | bytes[at+i*4+1]<<16 | bytes[at+i*4+2]<<8 | bytes[at+i*4+3])
      : (w[i-16] + (r(w[i-15],7)^r(w[i-15],18)^(w[i-15]>>>3)) + w[i-7] + (r(w[i-2],17)^r(w[i-2],19)^(w[i-2]>>>10))) | 0;
    let [a,b,c,d,e,f,g,j] = h;
    for (let i = 0; i < 64; i++) {
      const t = (j + (r(e,6)^r(e,11)^r(e,25)) + ((e&f)^(~e&g)) + k[i] + w[i]) | 0;
      const u = ((r(a,2)^r(a,13)^r(a,22)) + ((a&b)^(a&c)^(b&c))) | 0;
      j=g; g=f; f=e; e=(d+t)|0; d=c; c=b; b=a; a=(t+u)|0;
    }
    [a,b,c,d,e,f,g,j].forEach((v,i) => h[i]=(h[i]+v)|0);
  }
  return h.map(v => (v>>>0).toString(16).padStart(8,'0')).join('');
}

const STATUS_DETAILS = {
  'deny-uncertain': 'Dynamic arguments may match a saved deny rule. Their values are unresolved; choose explicitly.',
  'rule-partial': 'Rule saved for future matches. Other actions in this request still need your decision.',
  manual: 'Ask me mode is on.', 'no-rule': 'No saved rule matched this request.',
  'assistant-asked': 'Assistant asked you to decide.', 'review-expired': 'Assistant review expired. You can decide or ask again.',
  'review-unavailable': 'Assistant review is unavailable. You can decide here.',
  'context-unavailable': 'Could not read the requesting terminal. Try again when it is available, or decide here.',
  'policy-error': 'Approval policy could not be read. You can decide here.',
  'rule-denied': 'A saved deny rule blocks Assistant approval. You can decide here.',
  'policy-changed': 'The review policy changed during review. You can decide or ask again.',
  'native-unavailable': 'Native Auto-review is unavailable for this installation or launch. Your decision is needed.',
};

// Readers accept only known codes bound to this exact request. No tokens, payloads,
// arbitrary error messages, configured modes or inferred elapsed-time progress reach a card.
// The helper may also supply an intentional, redacted rationale for an ask decision.
function reviewReason(v, limit = 400) {
  if (typeof v !== 'string' || !v.trim() || [...v].length > limit || /[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(v)) return '';
  v = v.replace(/<\/?hc\b[^>]*>/g, '[omitted]');
  return v.replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [redacted]')
    .replace(/((?:token|password|secret|api[_-]?key|authorization|cookie|credential)["']?\s*[=:\s]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1[redacted]').slice(0,limit);
}
export const ADVICE_NOTE = 'Advice only. The permission is still waiting; you can decide here.';
export const DELEGATION_NOTE = 'Delegation continues while these controls are open. The first valid decision wins; opening the controls does not cancel the review or change policy.';
export const INFORMATION_NOTE = 'Advice starts a regular worker with your Worker settings and an advice-only brief. Delegate decision starts an independent Reviewer with your space’s Reviewer settings to allow, deny, or return the decision to you.';
const ADVICE_STATES = {
  processing: 'Finding the owning Assistant for advice…',
  unavailable: 'Advice is unavailable. You can try again or decide here.',
  busy: 'The owning Assistant is busy or blocked. Advice was not sent. Try again when it is free.',
  failed: 'Advice delivery failed or timed out; receipt was not confirmed. You can try again or decide here.',
  expired: 'Assistant advice timed out. You can ask for advice again or decide here.',
};
const ownerName = kind => kind === 'feature' ? 'Feature Assistant' : kind === 'space' ? 'Space Assistant' : 'Assistant';
function adviceText(state, v, ownerType) {
  const who = ownerName(ownerType);
  if (state === 'pending') {
    // An explicit, validated input request is evidence of contact, not proof
    // the model read or understood the details. Sending alone proves less.
    if (v.input_read === true) return `${who} requested the advice details. Waiting for an explanation.`;
    if (v.delivery === 'sending') return `Sending advice request to the ${who}… Delivery is not confirmed yet.`;
    if (v.delivery === 'sent') return `Advice request sent to the ${who}${v.owner_availability === 'idle' ? ' (available at lookup)' : ''}. Waiting for advice; acknowledgment not confirmed.`;
    return `Waiting for ${who} advice. Delivery and owner progress are not confirmed.`;
  }
  if (state === 'unavailable' && v.delivery === 'not-sent') {
    if (v.owner_availability === 'unknown') return 'Owning Assistant activity unknown; advice was not sent. Try again later.';
    if (v.owner_availability === 'unavailable') return 'No other compatible owning Assistant available. Advice was not sent.';
  }
  return typeof state === 'string' && Object.hasOwn(ADVICE_STATES,state) ? ADVICE_STATES[state] : undefined;
}
// A worker's stage and failure reason are finite codes from the broker.
// Unknown/older metadata falls back to a neutral state, not a guessed cause.
const WORKER_LABELS = {
  processing:'Preparing an Advice worker…',
  pending:'Advice worker is preparing an explanation. The permission is still waiting.',
  unavailable:'Could not start an Advice worker. Check your Worker settings or decide here.',
  busy:'Advice is busy. No new worker was requested. Try again shortly.',
  failed:'Advice worker did not return a usable explanation. Try again or decide here.',
  expired:'Advice timed out. Try again or decide here.',
  cancelled:'Advice cancelled. No decision was sent. Worker cleanup may still be pending.',
};
const WORKER_STAGES = {
  processing:{queued:'Advice request admitted; waiting for worker start.',starting:'Starting the configured Advice worker…'},
  pending:{waiting:'Worker start confirmed; waiting for its completed Advice reply.',attaching:'Advice worker reports its first turn ended; waiting for a verified reply.',
    'observation-unavailable':'Advice worker status unavailable; waiting for a verified observation.'},
};
const WORKER_REASONS = {
  busy:{'reboot-preparation':'Advice is deferred during reboot preparation. The permission is still waiting.',
    'admission-busy':'Advice was not admitted; another managed operation is busy or unresolved. Try again later.',
    'admission-unavailable':'Advice admission could not be verified. No new worker was requested.',
    capacity:'Both Advice worker slots are in use. No new worker was started. Try again shortly.'},
  unavailable:{'worker-setup':'Advice worker setup unavailable. Check your Worker settings or decide here.',
    'launch-unconfirmed':'Advice worker start not confirmed. No launch was retried for this attempt.'},
  failed:{'worker-blocked':'Advice worker became blocked; its question or permission was not answered.',
    'worker-ended':'Advice worker ended without an attached reply.', 'invalid-result':'Advice reply could not be verified or was not usable.',
    'launch-unconfirmed':'Advice worker start was not confirmed; no launch was retried for this attempt.',
    'observation-unavailable':'Advice reply observation failed. No reply was attached.'},
};
const knownLabel = (map, key) => map && typeof key === 'string' && Object.hasOwn(map,key) ? map[key] : undefined;
const workerAdviceText = (state,v) => knownLabel(knownLabel(WORKER_STAGES,state),v.stage) ?? knownLabel(knownLabel(WORKER_REASONS,state),v.reason) ?? knownLabel(WORKER_LABELS,state);

/** @param {string} [id] Original local hook ID (required for independent advice). */
export function permissionAdvice(req, metadata, id) {
  let v; try { v = typeof metadata === 'string' ? JSON.parse(metadata) : metadata; } catch { return undefined; }
  if (v?.version !== 1 || v.request_hash !== requestHash(req)) return undefined;
  const state = ['processing','pending'].includes(v.state) && Number.isFinite(v.expires) && v.expires * 1000 <= Date.now() ? 'expired' : v.state === 'unavailable' && v.delivery === 'failed' ? 'failed' : v.state;
  if (['worker','independent'].includes(v.source)) {
    if (!id || v.request_id !== id || typeof v.attempt !== 'string' || !/^[a-f0-9]{32}$/.test(v.attempt)) return undefined;
    const info = {state, source:v.source, attempt:v.attempt, requestHash:v.request_hash,
      note:'Advice only, based on redacted information. The permission is still waiting; you can decide here.'};
    if (state === 'ready') {
      const summary = reviewReason(v.summary), detail = reviewReason(v.detail, 2400);
      return summary && detail ? {...info,text:summary,detail} : undefined;
    }
    const text = v.source === 'independent' ? knownLabel({
      processing:'Preparing advice…', pending:'Waiting for advice. The permission is still waiting.',
      unavailable:'Advice is unavailable. You can still decide or delegate the decision.',
      busy:'Advice capacity is busy. Try again shortly.', failed:'Advice did not return a usable explanation.',
      expired:'Advice timed out. Try again or decide here.', cancelled:'Advice cancelled. No decision was sent.',
    },state) : workerAdviceText(state,v);
    return typeof text === 'string' ? {...info,text} : undefined;
  }
  const owner = typeof v.owner === 'string' && /^[\w.-]+$/.test(v.owner) ? v.owner : undefined;
  const ownerType = ['feature','space'].includes(v.owner_type) ? v.owner_type : undefined;
  if (state === 'ready') {
    const summary = reviewReason(v.summary), detail = reviewReason(v.detail, 2400);
    return summary && owner && ownerType ? { state, text: summary, ...(detail ? { detail } : {}), note: ADVICE_NOTE, owner, ownerType, requestHash: v.request_hash } : undefined;
  }
  const text = adviceText(state, v, ownerType);
  return text ? { state, text, note: ADVICE_NOTE, ...(owner ? {owner} : {}), ...(ownerType ? {ownerType} : {}), requestHash: v.request_hash } : undefined;
}
/** @param {any} [adviceMetadata]
 * @param {string} [id] Original local hook ID. */
export function permissionStatus(req, metadata, adviceMetadata, id) {
  const value = decisionStatus(req, metadata);
  const advice = value && permissionAdvice(req, adviceMetadata, id);
  return advice ? { ...value, advice } : value;
}
function reviewProgress(v, who) {
  const sending = v.delivery === 'sending' && v.input_read !== true;
  const outcome = v.input_read === true ? `${who} requested the review details; waiting for its decision.`
    : v.delivery === 'sent' ? 'Review request sent; Assistant acknowledgment not confirmed.'
    : sending ? 'Delivery is not confirmed yet.' : 'Delivery and owner progress are not confirmed.';
  const activity = v.owner_availability === 'busy' ? 'Owner last reported busy or blocked; review may have to wait.'
    : v.owner_availability === 'idle' ? 'Owner last reported idle or done.'
    : v.owner_availability === 'unknown' ? 'Owner activity unknown.' : '';
  return { state:'assistant', text:sending ? `Sending review request to the ${who}…` : `Waiting for ${who} review`,
    detail:[outcome,activity,'You can decide here.'].filter(Boolean).join(' '), attention:false, expires:v.expires };
}
const INDEPENDENT_DETAILS = {
  'assistant-asked': 'The independent reviewer asked you to decide.',
  'review-expired': 'Independent review expired. You can decide or delegate again.',
  'review-unavailable': 'Independent review is unavailable. Check the space’s Reviewer settings or decide here.',
  'review-capacity': 'Independent review capacity is busy. You can decide or delegate again later.',
  'policy-changed': 'The approval policy changed during review. You can decide or delegate again.',
  'review-worker-blocked': 'The independent reviewer became blocked. No reply to its request was sent. You can decide here.',
  'review-worker-ended': 'The independent reviewer ended without a usable decision. You can decide here.',
  'review-invalid-result': 'The independent reviewer’s decision could not be verified. You can decide here.',
  'review-observation-unavailable': 'Independent review progress or its result could not be verified. You can decide here.',
  'rule-denied': 'A saved deny rule blocks independent review approval. You can decide here.',
};
function independentProgress(v) {
  // Keep the existing presentation state so compact activity, manual reveal,
  // feedback and copied cards use the same request-bound interaction contract.
  const running = v.state === 'assistant' && v.delivery === 'sent';
  return { state:'assistant', text:running ? 'Waiting for independent review' : 'Preparing independent review…',
    detail:running ? 'Reviewer start confirmed; a decision is not yet verified. You can decide here.'
      : 'Review request admitted; Reviewer start is not confirmed yet. You can decide here.',
    attention:false, expires:v.expires };
}
function decisionStatus(req, metadata) {
  if (!req || ['request_user_input','request_user_input_async','EnterPlanMode'].includes(req.tool_name) || words(req).kind !== 'permission') return undefined;
  const unknown = { state: 'unknown', text: 'Approval status unavailable', detail: 'You can decide here.', attention: true };
  let v; try { v = typeof metadata === 'string' ? JSON.parse(metadata) : metadata; } catch { return unknown; }
  if (v?.version !== 1 || v.request_hash !== requestHash(req)) return unknown;
  const liveExpiry = max => Number.isFinite(v.expires) && v.expires*1000 > Date.now() && v.expires*1000 <= Date.now()+max;
  // Only an exact, finite marker establishes quiet operation activity.
  // Old hooks, missing/invalid receipts and failed delivery require attention.
  if (v.state === 'checking') {
    return liveExpiry(20000) ? { state:'checking', text:'Checking saved rules…', attention:false, expires:v.expires } : unknown;
  }
  const independent = v.reviewer === 'independent';
  if (v.state === 'processing' || v.state === 'assistant') {
    if (Number.isFinite(v.expires) && v.expires*1000 <= Date.now())
      return {state:'person',text:'Waiting for your decision',detail:independent ? INDEPENDENT_DETAILS['review-expired'] : STATUS_DETAILS['review-expired'],attention:true};
    if (!liveExpiry(605000)) return unknown;
    if (independent) {
      if (v.state === 'processing' ? v.delivery !== undefined && !['not-sent','sending'].includes(v.delivery) : !['sending','sent'].includes(v.delivery)) return unknown;
      return independentProgress(v);
    }
    if (v.state === 'processing') {
      if (v.delivery && !['sending','sent'].includes(v.delivery)) return unknown;
      return {state:'processing',text:'Finding the owning Assistant for review…',attention:false,expires:v.expires};
    }
    if (!['feature','space'].includes(v.reviewer) || !['sending','sent'].includes(v.delivery) || v.owner_availability === 'unavailable') return unknown;
    return reviewProgress(v,ownerName(v.reviewer));
  }
  if (v.state === 'person') {
    const independentDetail = independent && (v.reason === 'assistant-asked' && reviewReason(v.review_reason) ? `Independent reviewer asks you: ${reviewReason(v.review_reason)}` : knownLabel(INDEPENDENT_DETAILS,v.reason));
    const detail = independentDetail || (v.reason === 'review-unavailable' && v.delivery === 'failed' ? 'Review delivery failed or timed out; receipt was not confirmed. You can decide here.'
      : v.reason === 'review-unavailable' && v.delivery === 'not-sent' ? 'No other compatible owning Assistant available for review. You can decide here.'
      : v.reason === 'review-unavailable' && v.delivery === 'unknown' ? 'Review delivery could not be confirmed and may still arrive. You can decide here.'
      : v.reason === 'review-unavailable' && v.delivery === 'sent' ? (v.input_read === true ? 'Assistant requested the review details, but is now unavailable. You can decide here.' : 'Review request was sent, but the Assistant is now unavailable; acknowledgment not confirmed. You can decide here.')
      : v.reason === 'assistant-asked' && reviewReason(v.review_reason) ? `Assistant asks you: ${reviewReason(v.review_reason)}` : v.reason === 'pipeline-stage' && Number.isInteger(v.stage) && v.stage >= 0 && v.stage < 1000 ? `Command ${v.stage+1} needs an allow rule. Every component command must be allowed, including conditional branches.` : knownLabel(STATUS_DETAILS,v.reason) ?? 'You can decide here.');
    const note = ['deny-uncertain','rule-partial'].includes(v.rule_note) ? STATUS_DETAILS[v.rule_note] : '';
    return { state: 'person', text: 'Waiting for your decision', detail: note ? `${detail} ${note}` : detail, attention: true };
  }
  return unknown;
}
// Presentation-only classification used by cards, notifications and counts.
// Stale inventories or linked/unsupported permission cards are fail-visible.
export function permissionActivity(status, stale = false, remote = false) {
  return !stale && !remote && status?.attention === false &&
    ['checking','processing','assistant'].includes(status.state) &&
    Number.isFinite(status.expires) && status.expires*1000 > Date.now();
}

// A file as the person knows it: from the agent's folder, else from home, else whole; just its
// name when that would be long (a reason is at most 40 characters).
function rel(p, cwd) {
  const f = String(p ?? "");
  const home = (/^(\/home\/[^/]+|\/Users\/[^/]+|\/root)(?=\/)/.exec(f) ?? [])[0];
  const r = cwd && f.startsWith(`${cwd}/`) ? f.slice(cwd.length + 1) : home ? `~${f.slice(home.length)}` : f;
  return r.length > 32 ? base(f) : r;
}
const host = (u) => { try { return new URL(String(u)).host || String(u); } catch { return String(u ?? ""); } };

// Lines of detail, and whether some had to be left out (past SHOWN lines or LINE characters:
// the card says so, the terminal has the rest).
function lines(...parts) {
  const all = parts.filter((p) => p !== undefined && p !== null && p !== "").flatMap((p) => String(p).split("\n"));
  const long = all.some((l) => l.length > LINE);
  return { detail: all.slice(0, SHOWN).map((l) => clip(l, LINE)).join("\n"), cut: all.length > SHOWN || long };
}
// An MCP server as people know it: "executor-me" is Executor, "claude_ai_Gmail" is Gmail.
function app(server) {
  const w = String(server).replace(/^(claude_ai|plugin)_/i, "").replace(/[-_](me|mcp|server)$/i, "").replace(/[-_]+/g, " ").trim();
  return w ? w[0].toUpperCase() + w.slice(1) : String(server);
}

// { title, detail, cut, kind: "permission" | "question" | "plan", options?, question? }
export function words(req) {
  const tool = String(req?.tool_name ?? "");
  const v = req?.tool_input && typeof req.tool_input === "object" ? req.tool_input : {};
  const cwd = String(req?.cwd ?? "");
  switch (tool) {
    case "AskUserQuestion": {
      const rows=claudeQuestionRows(v);
      if(!legacyQuestionCompatible(rows,"claude"))return {kind:"questions",title:"Answer in Terminal",detail:"This question cannot be safely represented in Chat.",questions:[],cut:false,terminalOnly:true};
      const questions=rows.map((q,i)=>({
        text:q.text,header:q.header,multi:q.selection==="multiple",
        options:q.options.map((o,j)=>{
          const raw=v.questions[i].options[j];
          const preview=typeof raw==="object"&&typeof raw?.preview==="string"?clip(raw.preview,PREVIEW):"";
          return {label:o.label,name:displayedOption(o),recommended:/\(recommended\)\s*$/i.test(o.label),description:o.description??"",...(preview?{preview}:{})};
        })
      }));
      return {kind:"questions",title:questions[0].text,detail:"",questions,cut:false};
    }
    case "request_user_input": case "request_user_input_async":
      // These are Codex question transports, never execution permissions.
      return {kind:"questions",title:"Answer in Terminal",detail:"Use the original Codex question transport.",questions:[],cut:false,terminalOnly:true};
    case "ExitPlanMode": {
      const l = lines(v.plan);
      return { kind: "plan", title: "Plan to approve", ...l };
    }
    case "Bash": return { kind: "permission", title: `Run: ${clip(firstLine(v.command), 120)}`, ...lines(v.description, v.command) };
    case "Write": return { kind: "permission", title: `Write ${rel(v.file_path, cwd)}`, ...lines(v.file_path, v.content) };
    case "Edit": return { kind: "permission", title: `Edit ${rel(v.file_path, cwd)}`, ...lines(v.file_path,
      ...String(v.old_string ?? "").split("\n").map((l) => `- ${l}`), ...String(v.new_string ?? "").split("\n").map((l) => `+ ${l}`)) };
    case "MultiEdit": return { kind: "permission", title: `Edit ${rel(v.file_path, cwd)}`, ...lines(v.file_path,
      ...(Array.isArray(v.edits) ? v.edits : []).flatMap((e) => [...String(e?.old_string ?? "").split("\n").map((l) => `- ${l}`), ...String(e?.new_string ?? "").split("\n").map((l) => `+ ${l}`)])) };
    case "NotebookEdit": return { kind: "permission", title: `Edit ${rel(v.notebook_path, cwd)}`, ...lines(v.notebook_path, v.new_source) };
    case "Read": return { kind: "permission", title: `Read ${rel(v.file_path, cwd)}`, ...lines(v.file_path) };
    case "Glob": case "Grep": return { kind: "permission", title: `Search for ${clip(v.pattern, 80)}`, ...lines(v.path) };
    case "WebFetch": return { kind: "permission", title: `Fetch ${clip(host(v.url), 100)}`, ...lines(v.url, v.prompt) };
    case "WebSearch": return { kind: "permission", title: `Search the web: ${clip(v.query, 100)}`, detail: "", cut: false };
  }
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool);
  const json = Object.keys(v).length ? JSON.stringify(v, null, 1) : "";
  // A tool of an app (MCP): the app's name up top, the tool and its input below.
  return { kind: "permission", title: mcp ? `Use ${app(mcp[1])}` : `Use ${tool || "a tool"}`, ...(mcp ? lines(mcp[2], json) : lines(json)) };
}

const out = (decision) => JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision } });
export const allow = () => out({ behavior: "allow" });
export const deny = (message = "The person declined this in the chat.") => out({ behavior: "deny", message });
// A question's answer goes back as the tool's input with `answers`; Claude then goes on.
export const answer = (req, label) => answers(req,{[String(req.tool_input?.questions?.[0]?.question??"")]:label});
// All question answers, preserving Claude's native updatedInput wire format.
// The hook's question-text map cannot represent duplicate text or secret rows.
export function answers(req,map,annotations) {
  const rows=claudeQuestionRows(req?.tool_input);
  const q=legacyQuestionCompatible(rows,"claude")&&normalizeQuestionRequest({owner:"legacy-card",session:"legacy-hook",requestId:"question",revision:"exact-map",mode:"blocking",rows});
  if(req?.tool_name!=="AskUserQuestion"||!q||!map||typeof map!=="object"||Array.isArray(map)||
      Object.keys(map).length!==rows.length||rows.some(r=>!Object.hasOwn(map,r.text)))throw new Error("The question cannot be answered safely in Chat.");
  const checked=legacyQuestionAnswer(q,{answers:rows.map(r=>map[r.text])});
  const got=checked&&legacyAnswerText(q,checked);
  if(!got)throw new Error("Answer every question with a valid choice or your own words.");
  return out({behavior:"allow",updatedInput:{...(req.tool_input??{}),answers:Object.fromEntries(rows.map((r,i)=>[r.text,got[i]])),
    ...(annotations&&Object.keys(annotations).length?{annotations}:{})}});
}
// The annotations of a question card's answers: each question's picked option's preview (one pick), and a note for the
// first question when the person wrote one. w: words(req); map: as answers() takes it.
export function annotationsOf(w, map, note) {
  const out = {};
  (w?.questions ?? []).forEach((q, i) => {
    const a = {};
    const o = q.multi ? null : q.options.find((x) => x.name === map?.[q.text]);
    if (o?.preview) a.preview = o.preview;
    if (i === 0 && note && String(note).trim()) a.notes = String(note).trim();
    if (Object.keys(a).length) out[q.text] = a;
  });
  return out;
}
// "Chat about this": no answers; Claude hears the person wants to talk it over first.
export const chatAbout = () => deny("The person wants to talk about these questions before answering. Don't ask them again now: wait for their message in the chat and answer it.");
// "Dismiss" (or Esc on the card): closed without an answer, as Esc in Claude's own prompt, except Claude goes on
// rather than stopping: it hears the person declined and carries on without it. kind: the card's (words().kind).
export const DISMISSED = "The person dismissed this without answering";
export const dismiss = (kind) => deny(kind === "questions"
  ? `${DISMISSED}. Don't ask these questions again now: carry on with your best judgment, and say what you assumed.`
  : kind === "plan"
    ? `${DISMISSED}: the plan isn't approved. Stay in plan mode and wait for the person's message.`
    : `${DISMISSED}: don't do it. Carry on without it, or another way.`);
// No decision: Claude shows its own prompt in the terminal.
export const release = () => "";

// How a card's answer went, for its quiet line ("Allowed in the chat"); null for no decision (the terminal asks
// instead). ask: { words }, text: the hook's answer, where: "in the chat", "in the task's chat"...
export function howAnswered(ask, text, where) {
  let d = null;
  try { d = JSON.parse(text).hookSpecificOutput?.decision; } catch {}
  if (!d) return null;
  const plan = ask.words.kind === "plan";
  if (d.behavior === "deny" && String(d.message ?? "").startsWith(DISMISSED)) return `Dismissed ${where}`;
  if (d.behavior === "allow") return `${plan ? "Approved" : d.updatedInput ? "Answered" : "Allowed"} ${where}`;
  if (ask.words.kind === "questions") return `Left to talk over ${where}`;
  return plan ? `Sent back to planning ${where}` : `Denied ${where}`;
}

// ---- Codex's own questions (request_user_input) ----------------------------------------------
// Codex gives no hook for its question tool (its PermissionRequest hook is for approvals only), so its card answers on
// its screen, as a person would (SHEP-91): each question in turn, a number key picks a choice (and goes on to the next;
// the last one sends them all), and an answer of one's own goes in the notes of "None of the above" (down to it, tab,
// the words pasted and Enter). Only while the screen shows the questions the card was drawn from.

/** request_user_input's arguments as the card's questions: [{ text, header, choices: [{ label, description? }] }]. */
export function codexQuestions(args) {
  const rows=codexQuestionRows(args);
  if(!legacyQuestionCompatible(rows,"codex"))return [];
  return rows.map(q=>({text:q.text,header:q.header,choices:q.options.map(o=>({label:o.label,...(o.description?{description:o.description}:{})}))}));
}
/** A choice as the card shows it: "(Recommended)" as its tag, as Claude's. */
export const codexChoice = (c) => {
  const rec = /\s*\(recommended\)\s*$/i.test(c.label);
  return { label: c.label.replace(/\s*\(recommended\)\s*$/i, ""), ...(c.description ? { description: c.description } : {}), ...(rec ? { recommended: true } : {}) };
};

/** Whether Codex's screen shows these questions' picker at its first question, none answered yet. */
export function codexOnScreen(screen, questions) {
  const s = String(screen ?? "").replace(/\s+/g, " ");
  const q = questions?.[0];
  if (!q) return false;
  const n = questions.length;
  const one = (w) => s.includes(String(w).replace(/\s+/g, " ").trim());
  return new RegExp(`Question 1/${n} \\(${n} unanswered\\)`).test(s) && one(q.text) && q.choices.every((c) => one(c.label));
}

/** The steps that answer them: [{ keys: [...] } | { paste: words }], one answer per question, each its choice's label
 *  or the person's own words. null when an answer is missing. */
export function codexSteps(questions, answers) {
  const rows=projectedCodexRows(questions);
  const request=legacyQuestionCompatible(rows,"codex")&&normalizeQuestionRequest({owner:"legacy-picker",session:"legacy-screen",requestId:"question",revision:"exact-picker",mode:"blocking",rows});
  const checked=request&&legacyQuestionAnswer(request,{answers});
  return checked?codexStepsFor(request,checked):null;
}
export function codexStepsFor(request,answer) {
  const checked=validateQuestionAnswer(request,answer);
  if(!checked||!legacyQuestionCompatible(request.rows,"codex"))return null;
  const steps=[];
  for(const [i,q] of request.rows.entries()){
    const a=checked.answers[i];
    const k=a.optionIds.length?q.options.findIndex(o=>o.id===a.optionIds[0]):-1;
    if(k>=0&&k<9)steps.push({keys:[String(k+1)]});
    else if(k>=0)steps.push({keys:[...Array(k).fill("down"),"enter"]});
    else if(a.text!==undefined)steps.push({keys:[...Array(q.options.length).fill("down"),"tab"]},{paste:a.text});
    else return null;
  }
  return steps;
}
