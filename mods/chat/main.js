import { requestPaneSwitch, switchPending, switchState, retiringChatSwitch, switchViewportScope, rememberSwitchViewport, switchViewportCandidate, switchViewportReady, takeSwitchViewport } from "./native-switch.js";
import { RefreshLane } from "./core/pane-refresh.js";
import { observeCore } from "./core/core-observation.js";
import { INBOX_REFRESH, TERMINAL_END, UNKNOWN_END, END_WINDOW, pendingEnd, requestPollMs, inboxSnapshot, requestOwner, taskMatchesRequest, copiedTaskBinding, requestIdentity, receiptKey, displayApproval, approvalChecking } from "./native-requests.js";
import { refreshDetail } from "./pane-refresh-view.js";
import { BoundedWait, DISPOSED } from "./bounded-wait.js";
import { Preparation, PreparedHistory, RecentIndex, sortPlan, equal } from "./core/chat-preparation.js";
import { scopedTaskCommand } from "./task-command.js";
import { taskOwner, featureTaskBinding, scopedTask, qualifyAddress } from "./core/task-owner.js";
import { inReviewScope } from "./core/review.js";
import {projectFolder} from './project-folder.js';
import { startRole, roleStart, featureTask, nativeAdmission } from './role-launch.js';
import { appendTooling, INSTRUCTION_ROLES } from './core/instructions.js';
import {readShepherdr, shepherdrFor, featureSettings, closeAssistantPane} from './coordinator.js';
import LinkedMarkdown from './linked-markdown.js';
import { fencedParts, isMermaid, mermaidParts } from './core/chat-fences.js';
import { FIND_LIMITS, literalRanges, containsFind, findContext, findSpans, escapeHtml, diagramLabelTexts } from "./core/chat-find.js";
import { markdownProjection, markdownRanges, markedHtml, markdownChunks } from "./core/chat-find-markdown.js";
import { flowchart, sourceForDisplay, chartHeight, FLOW_LIMITS, FLOW_WORDS } from './core/chat-flowchart.js';
import { nativeFlowchart } from './flowchart.js';
import { chatLink, chatLinkScan, scanChatLink } from './core/chat-links.js';
import { startFeature, featureRequest, workspaceCall, REMOTE_FEATURES_GATED, REMOTE_FEATURES_ENABLED, nativeRemoteFeatures } from "./features.js";
import { linkedFeatureListing, nativeFeatureRef, queueNativeFeature, selectionStamp, nativeFeatureDraftKey } from './native-feature-routing.js';
import { featureReply, featureKey } from "./core/feature-launch.js";
import { approvalArgv, answerPermission } from "./approval.js";
import { measuredHeight, viewportScroll, hoverMessage, measureOrder, pendingMarkdownHeight, messageChunks } from "./core/chat-layout.js";
// Chat: an agent's conversation as a chat, read from the agent's own session log, with a
// box to write to it. The agent keeps running in its terminal; this only shows it another way.
// Opened by the `pane-chat` header's Chat / Terminal switch in the agent pane's spot: the
// agent's terminal is parked (running, without a pane) while this shows.
// Props: { terminal }: the agent's address ("t7", or "vps/t7" on another machine). After a
// restart from here the chat follows the new agent: it carries herdr.chat.origin=<props terminal>.
// Or, a chat with no agent yet (a space's Coordinator tab, made by mods/coordinator):
// { role: "coordinator", template, space, folder, slot }. Its first message starts the agent
// (the template) parked behind this chat with that message as its task; shared
// "coordinator.slots"[slot] = { space, tab, pane, folder } says which pane and tab it is. When
// that agent ends, the chat is empty again.
//
// The box takes pasted or dropped files (attach.js), suggests slash commands (slash.js),
// dictates (dictate.js) and keeps an unsent draft per agent in data/chat-drafts. Under it,
// the model button says what the agent runs on and opens a picker (mods/chat-models) to restart it with other
// choices (agent.js). A voice call (voice.ts, run beside the app) talks about this chat.
// Hovering a message shows its actions in the band below it: react, reply (quote),
// copy, and rewind (the CLI's own) or fork.
// As Shepherdr's chat (docs/chat.md): a CLI stopped on its own first screen (trust, theme, sign
// in) shows it as a card to answer here (screens.js; a task worker's also in its Assistant's
// chat); an agent whose resumed session is gone starts a new one by itself (lostSession());
// /model opens the model picker instead of reaching the CLI; long replies fold with Show more;
// a day's line (Today, Yesterday, ...) goes where a new day starts.

import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea, Scrollbar, VirtualListScrollHandle, TextView, v_virtual_list, InputState, Input } from "gpui-base";
import { focused, props, run, theme, home, hc, exec, shared, setShared, watchFolder, window as appWindow, settings, playSound, notify, appHome, readTextFile, writeTextFile, nextCommand, openOverlay, knownAgents, machines, layout, spaces as currentSpaces, panes as currentPanes } from "herdr";
import { agents, panes, terminals, spaces, inRender } from "./live.js";
import { bindChatMount, paneMayBeAbsent, paneMount, layoutMount } from "./presentation.js";
import { chatPresentation } from "./presentation-state.js";
import { chatPane, chatLabel, runningFeatureAssistant } from "./core/spaces.js";
import * as fs from "fs/promises";
import { randomUUID } from "crypto";
import { FIND, LOG, Conversation, records, verifiedRecords, foundLog, logOwner, sameLogThread, recordedSample, recordedCheck, recordedOutput, resultText, summary, excerpt, names, pilotLine, discardableTurn } from "./core/chat-log.js";
import { BgJobs } from "./core/bg-jobs.js";
import { BackgroundObservation } from "./background-observation.js";
import { InFlightReads } from "./core/in-flight-read.js";
import { ChatReader } from "./core/chat-reader.js";
import { preview } from "./core/recipe.js";
import { words, permissionStatus, permissionActivity, requestHash, howAnswered, codexOnScreen, codexSteps, chatAbout } from "./core/asks.js";
// The rows' words and rules the web app's chat draws by too (core/chat-view.js).
import { taskHelpers } from "./core/task-helpers.js";
import { WORDS, clock, bgGroups, subagentsOf, subagentWord, senderName, briefLabel, firstUser, firstKeys, literal, fromName, sentTo, selfName, initialOf, newsWords, newsEventsPlan, newsDateTime, recordedNewsAt, resolveArtifacts, resolveArtifactPlan, unsigned, ownWords, fitThumbs, bandActs, bandOrder, imagesLine, questionsBelow, notSent, published, artifactLine, videoLine, mediaIn, elapsed, reportMsg, doingWords, LOST, lostMessage, shellWord, sessionStarted, sessionFailed, DISCARD_TITLE, discardDetail } from "./core/chat-view.js";
// Sending the person's words, as the web app does (core/send.js).
import { refusal, taskTag, messageBody, replyInstead, steerNow, reactionLine, mentionedIn, sendTyped, SETTLE } from "./core/send.js";
// hc whose send goes as the person, with no caller: never "Another agent" on another machine (SHEP-3, core/person.js).
import { asPerson, sendAsPerson } from "./core/person.js";
import { foregroundKind, remoteChatIo, remoteConnection, reopenRemote, terminalStamp, sameSession, remoteFailure, REMOTE_UNREADY } from "./core/remote-session.js";
import { AskCards, linkCtl } from "./cards.js";
import { CodexQuestions } from "./codex-questions.js";
import * as strips from "./strips.js";
import { columnEdges, innerOf as permissionInner, permissionLayout, permissionHeight, permissionHit, COLUMN_PAD } from "./permission-layout.js";
import { nativePermission, startNativePermission, stopNativeAdvice, pollNativePermission } from "./permission-progress.js";
import { permissionBlocked } from "./core/permission-presentation.js";
import { taskLink, taskTimelineInputs, remoteWorkerWaits } from "./task-timeline.js";
import { documentBadge, planningActionLabel, publishedDocument } from "./core/accept.js";
import { permissionBinding, permissionTaskKey, matchesPermission, matchesInbox, exactPayload, unavailablePermissionStrip, presentPermissionStrip } from "./permission-interaction.js";
import { button, red, green, amber, H, RADIUS, TEXT, toast, toastWho, plainError } from "./ui.js";
import { openViewer, noteChatArea } from "./artview.js";
import { KEY_HOLDER, holdKeys, keysElsewhere, dialogHolds, liveHolder } from "./keyholder.js";
import { SecretCards } from "./secret-card.js";
import * as secrets from "./secrets.js";
import { taskDot, ownProgress } from "./dot.js";
import * as attach from "./attach.js";
import * as slash from "./slash.js";
import * as mentions from "./core/mentions.js";
import { SH } from "./core/paths.js";
import { dirsReady } from "./dirs.js";
import * as agent from "./agent.js";
import * as choices from "./settings.js";
import { Dictation, BUN_PATH, warmAudio } from "./dictate.js";

// Writing down after Done this long says it's taking longer than usual (SHEP-63).
// Only same-context local Chat readers share a running helper. Separate mod
// contexts retain independent reads; no task payload enters persisted shared
// state, and strict Tasks reads / Inbox maintenance keep their own contracts.
const spaceTaskReads = new InFlightReads();

const DICT_SLOW = 5000;
const UNREAD_APPROVAL = "Approval request details unavailable";
const approvalTitle = title => title === "Claude asks for something the chat can't read" ? UNREAD_APPROVAL : title;
import { viewTrace, diagnosticError } from "./view-diagnostics.js";
import { rememberChatRead, takeChatRead } from "./resume-cache.js";
import { openWorkerView, checkedTaskCore, taskChatFailed } from "./task-view.js";
import { activeTaskThread, updateTaskThread, threadIdentity } from "./task-thread-state.js";
import { liveTaskTerminal } from "./core/task-owner.js";
import { PanelHost, inner, openTaskThread, backToTasks, requestWorkerTerminal, THREAD, STACK as TASKS_STACK, BODY as THREAD_BODY, CHAT as THREAD_CHAT, TERM as THREAD_TERM, PR as THREAD_PR, BROWSER as THREAD_BROWSER } from "./panel.js";
import { markRead, onScreen, unread } from "./unread.js";
import { notifies } from "./notify.js";
import { ScreenWatch, screenStrips, openCard, cardsOf, starting, cliOf } from "./screens.js";
import { dayLabel, dayOf } from "./days.js";
import { CallScreen } from "./call-screen.js";
import { on as addonOn } from "./addons.js";
import { note } from "./usage.js";
import { rememberChatSession, historicalPane, verifySavedHistory, historicalLog } from "./session-history.js";
import { popupBounds, popupAt } from "./popup.js";
import { companionPane, companionAgent, companionRecords, boundAgent, closeCompanion } from "./companions.js";

// Messages a page of history holds: the newest page first, earlier ones as the person scrolls up.
const PAGE = 200;
// At most this many log records (and opened tool outputs) kept in memory per chat: past it, the
// oldest go (scrolling to the top reads them again).
const KEEP = 2000;
// Optional comfortable width; the default uses the available pane width.
const COMFORTABLE_COLUMN = 760;
const KINDS = { "claude-code": "claude", claude: "claude", codex: "codex" };
const norm = (s) => String(s ?? "").replace(/\s+/g, " ").trim();
// Whether a machine's layout is here now (it's connected); this computer always is.
const online = (machine) => !machine || machines().find((m) => m.name === machine)?.layout === "ready";
const same = (a, b) => norm(a) === norm(b);
// The person's words into the agent's terminal: plain input from them, here and on another machine (core/person.js).
const personHc = asPerson({ hc, exec });
// This machine's name in herdr-core, once known: another machine's agent writes our terminals as "<it>/t75" (SHEP-12).
let ownName = null, askedName = false;
const coreName = () => {
  if (!askedName) { askedName = true; hc(["server", "status"]).then((r) => { ownName = JSON.parse(r.stdout || "{}")?.core?.name || null; }).catch(() => { askedName = false; }); }
  return ownName;
};
// When an ask was made: its id is <terminal>.<seconds>.<pid> (ask-hook.sh), taken at the end of
// that second so it sits after what was said in it.
const askAt = (id) => { const p = String(id).split("."); const sec = Number(p[p.length - 2]); return Number.isFinite(sec) && sec > 1e9 ? sec * 1000 + 999 : Date.now(); };
// A space's Assistant (its coordinator), whose alerts follow the space's Notify.
const assistant = (k) => k?.labels?.["herdr.role"] === "coordinator";
// Why hc didn't do it: { kind, message } from its JSON error ("blocked": a dialog is open), else its words.
// The composer's round buttons (Send, Call, End call, mic, Mute), and the height of its text row
// (one line of the box), which the call's row keeps so nothing moves when a call starts.
const ROUND = 28, TEXT_ROW = 34;
// Image thumbnails: the box's files are squares this many px, this far apart; under sent
// messages each image keeps its shape, fitted in THUMB_ONE (one image) or THUMB_MANY (w, h).
const THUMB = 56, THUMB_GAP = 6;
// An artifact's card in the chat: as wide as this at most (its pictures fit inside: peekOf()).
const PEEK_W = 420;
// The live row's level wave: each bar's width and the gap between bars, in px.
const WAVE_BAR = 3, WAVE_GAP = 2;
// ONE row under each message, its band (a list row of its own), on the message's side (left
// for the agent, right for the person), the reaction pills flush under the bubble's outer edge
// and the smiley to add one beside them, each side the other's mirror: on the person's the time
// (dim), reply, copy, rewind, the smiley and then the pills (furthest right); on the agent's the
// pills (furthest left), the smiley, fork, copy, reply and then the time. The pills always show; the rest only while the pointer is on the message, in room
// that is always kept, so nothing moves. barLayout() places every part; hitBar() reads the
// same places.
// One even rhythm on a 4 px scale (spaced()): under every message its band, always kept: BAND_IN
// of air under the bubble, then the actions' row (ACT tall, pills or not). Then every block (a
// message with its band, a run of quiet lines, a card) is GAP from the next, so the row never
// touches what follows and the room above a bubble is the room after a row.
const ACT = 22, ACT_GAP = 2, BAND_IN = 4, ACT_ROW = BAND_IN + ACT, GAP = 16;
// Quiet lines (tools, "Message from …", artifact lines) sit tight: each is its line with QUIET_PY
// above and below (a tools row's hover box), no more. QUIET_IN: how far their words' ink sits
// inside the row's top and bottom edges (QUIET_PY, then the small text's own leading; the
// baseline sits a little higher than the caps sit low), measured from the window.
const QUIET_PY = 1, QUIET_IN = { top: 5, bottom: 6 };
// A long reply folds (Show more) when it would run past FOLD_TALL lines (estimated from its
// words), to its first FOLD lines; LINE_H is a reply's line in px.
const FOLD = 20, FOLD_TALL = 28, LINE_H = 21;
// A session that is gone (LOST), what the new agent hears (lostMessage) and the chat's note: core/chat-view.js, as
// the service restarts one for the web app.
// The picker's row a typed name means (/model sonnet, /model claude-opus-5-5, /model gpt-5):
// { agent, model }, or null. `menus`: agent.js menuFor() per agent.
function findModel(menus, name) {
  const n = (s) => String(s ?? "").toLowerCase().replace(/[^a-z0-9.]+/g, "");
  const qs = [n(name), n(agent.modelName(name))];
  const rows = Object.entries(menus ?? {}).flatMap(([a, m]) => (m?.models ?? []).map((r) => ({ agent: a, model: r.id, keys: [n(r.id), n(r.name)] })));
  const hit = rows.find((r) => r.keys.some((k) => qs.includes(k))) ?? rows.find((r) => r.keys.some((k) => qs.some((q) => q && k.startsWith(q))));
  return hit ? { agent: hit.agent, model: hit.model } : null;
}
// About how many lines words take at a width (px), for a row's height before it's measured.
const wrapLines = (text, width) => String(text ?? "").split("\n").reduce((n, l) => n + Math.max(1, Math.ceil((l.length * 7) / Math.max(120, width))), 0);
// A folded reply's words that show: the lines (as wrapLines counts them at `width`) filling `h`
// px, and a few more under the fade (the estimate can run short); a long paragraph is cut where
// its last one ends. Only those are laid out: a folded reply drawn whole under its clip was far
// taller than its row, and scrolling up into one blanked the list (#590).
const shownLines = (text, h, width) => {
  const per = Math.floor(Math.max(120, width) / 7);
  const out = [];
  let room = Math.ceil(h / LINE_H) + 3;
  for (const l of String(text ?? "").split("\n")) {
    if (room <= 0) break;
    const n = wrapLines(l, width);
    out.push(n > room ? l.slice(0, room * per) : l);
    room -= n;
  }
  return out.join("\n");
};
const ICONS = { copy: "copy", reply: "reply", rewind: "rewind", discard: "rewind", fork: "git-fork", feature: "flag", react: "smile-plus" };
// Reaction pills: this wide and tall (inside the ACT row, so they sit on the icons' center line
// without towering over them), this far apart; and the gap between them and the smiley.
const PILL = 46, PILL_H = 20, PILL_GAP = 4, PILL_EDGE = 6;
// A task's id as shown and typed: herdr-task's PREFIX-n (`ref`, e.g. HAT-1), else #n.
const taskRef = (x) => (x?.ref ? String(x.ref) : `#${x?.id}`);
// herdr-task's status, as core/mentions.js TASK_RANK orders tasks
const SECTION_DOT = { needs: "need", need: "need", working: "work", work: "work", merging: "merging", ready: "ready", queued: "queued", scheduled: "scheduled", todo: "todo", done: "done" };
// Task chips under a message: this wide, this far apart.
const TASK = 170, TASK_GAP = 6;
// A Ready task's news line: its Review (opens the Accept card), this wide, at the line's right end.
const ACCEPT = 64;
// The picker's Frequently used before there is any history.
const FREQUENT = ["👍", "👎", "❓", "✅", "👀", "🎉", "❤️", "🔥", "🙏"];
const safe = (s) => String(s).replace(/[^\w.-]/g, "_");
// Threads (openThread()): shared "chat.threads" = { [pane]: { terminal, task, title } }, only
// panes still there; and the one showing a worker.
const threads = () => Object.fromEntries(Object.entries(shared("chat.threads") ?? {}).filter(([p]) => panes().some((x) => x.pane === p && x.mod === "chat")));
const threadOf = (terminal) => Object.entries(threads()).find(([, v]) => v?.terminal === terminal)?.[0] ?? null;
// How a card's answer went, for its quiet line ("Allowed in the chat"); null for no decision
// (the terminal asks instead).

// An answer to a waiting hook (ask-hook.sh prints it as Claude's decision), the one way every
// copy of a card delivers. First how it went (the hook's end/<id>), for the ask's other copies:
// they read it once the request is gone.
async function answerAsk(dir, id, text, how, req, fileReceipt) {
  if(req&&words(req).kind==="questions")return answerHumanHook(null,dir,id,text,how,req,fileReceipt);
  if (req && words(req).kind === "permission") return answerPermission(`${dir}/req/${id}.json`, requestHash(req), text, how);
  if (how) await writeTextFile(`${dir}/end/${id}`, `${how}\n`, null).catch(() => {});
  await writeTextFile(`${dir}/ans/${id}.json`, text, null).catch(() => {});
}
// Another machine's requests stay on their owning machine. The same strict
// read protocol is used locally and remotely; delivery is separate.
const ASKS_THERE = 'd="${HERDR_APP_HOME:-$HOME/.config/herdr-app}/data/chat-asks"';
// Read the exact open request, status/advice and end receipt as one
// observation. A closing/replaced request or inaccessible file invalidates
// the sampled list, not the previous good cards. No helper/decision/cleanup.
const ASK_SNAPSHOT = String.raw`
import json, os, re, sys
root, terminal, only, *ended = sys.argv[1:]
def optional(path):
    try:
        with open(path, encoding="utf-8") as f:
            return f.read()
    except FileNotFoundError:
        return None
def sample():
    rows = []
    try:
        names = os.listdir(os.path.join(root, "req"))
    except FileNotFoundError:
        if ended:
            raise ValueError("Previously observed request directory unavailable")
        names = []
    for name in sorted(names):
        if not name.startswith(terminal + ".") or not name.endswith(".json"):
            continue
        ident = name[:-5]
        if not re.fullmatch(r"[\w.-]+", ident) or (only and ident != only):
            continue
        pid = int(ident.rsplit(".", 1)[1])
        if pid <= 0:
            raise ValueError("Invalid hook identity")
        try:
            os.stat(os.path.join(root, "ans", name))
        except FileNotFoundError:
            pass
        else:
            continue
        try:
            os.kill(pid, 0)
        except ProcessLookupError:
            continue
        base = os.path.join(root, "req", ident)
        req = optional(base + ".json")
        if req is None:
            raise ValueError("Request changed")
        st=os.stat(base+".json")
        receipt=[str(x) for x in (st.st_dev,st.st_ino,st.st_size,st.st_mtime_ns,st.st_ctime_ns)]
        rows.append([ident, req, optional(base + ".status"), optional(base + ".advice"), receipt])
    receipts = [[ident, optional(os.path.join(root, "end", ident))] for ident in ended
                if re.fullmatch(r"[\w.-]+", ident)]
    return [rows, receipts]
before = sample()
if before != sample():
    raise ValueError("Requests changed")
print(json.dumps({"complete": True, "rows": before[0], "ends": before[1]}))
`;
const REMOTE_LIST = `${ASKS_THERE}; script=$1; shift; exec python3 -c "$script" "$d" "$@"`;
// An answer there: how it went, then the answer ($3) in place at once.
const REMOTE_ANSWER = `${ASKS_THERE}; mkdir -p "$d/ans" "$d/end"; [ -f "$d/req/$1.json" ] || exit 3
python3 -c 'import json,sys; sys.exit(0 if json.load(open(sys.argv[1])) == json.loads(sys.argv[2]) else 3)' "$d/req/$1.json" "$4" || exit 3
tmp="$d/ans/$1.$$.tmp"; printf '%s' "$3" > "$tmp" || exit 1
ln "$tmp" "$d/ans/$1.json"; result=$?; rm -f "$tmp"; [ "$result" = 0 ] || exit 3
[ -z "$2" ] || printf '%s\\n' "$2" > "$d/end/$1"`;
async function answerRemote(machine, id, text, how, req, fileReceipt) {
  if(req&&words(req).kind==="questions")return answerHumanHook(machine,null,id,text,how,req,fileReceipt);
  const r = await exec("hc", ["exec", "--on", machine, "sh", "-c", REMOTE_ANSWER, "x", id, how ?? "", text, JSON.stringify(req)], {timeout:15000});
  if (r.code !== 0) throw new Error('The request closed or could not be answered.');
}
// Human question wire only. Exact observed file identity and request payload,
// exclusive answer claim; no permission helper or automated decision.
const QUESTION_ANSWER = String.raw`
import json,os,re,sys,tempfile
root,ident,payload,receipt,text,how=sys.argv[1:]
if not re.fullmatch(r"[\w.-]+",ident):raise ValueError("Invalid request identity")
def stamp(s):return [str(x) for x in (s.st_dev,s.st_ino,s.st_size,s.st_mtime_ns,s.st_ctime_ns)]
req=os.path.join(root,"req",ident+".json");ans=os.path.join(root,"ans",ident+".json")
expected=json.loads(receipt)
with open(req) as f:
    if stamp(os.fstat(f.fileno()))!=expected or json.load(f)!=json.loads(payload):raise ValueError("Question changed")
    if stamp(os.fstat(f.fileno()))!=expected:raise ValueError("Question changed")
fd,tmp=tempfile.mkstemp(prefix=".question-",dir=os.path.dirname(ans))
try:
    with os.fdopen(fd,"w") as f:f.write(text)
    if stamp(os.stat(req))!=expected:raise ValueError("Question changed")
    os.link(tmp,ans)
finally:
    os.unlink(tmp)
if how:
    with open(os.path.join(root,"end",ident),"w") as f:f.write(how+"\n")
`;
async function answerHumanHook(machine,dir,id,text,how,req,fileReceipt){
  if(!Array.isArray(fileReceipt)||fileReceipt.length!==5)throw new Error("The original question is not verified. Refresh first.");
  const args=[id,JSON.stringify(req),JSON.stringify(fileReceipt),text,how??""];
  const r=machine?await exec("hc",["exec","--on",machine,"sh","-c",REMOTE_LIST,"question",QUESTION_ANSWER,...args],{timeout:15000}):
    await exec("python3",["-c",QUESTION_ANSWER,dir,...args],{timeout:15000});
  if(r.code!==0)throw new Error("The question changed or was answered already. Refresh first.");
}
// The person's words keep the line breaks they typed: markdown joins single lines, so each one
// becomes a hard break (outside code fences, which keep theirs). A "<word>" they typed shows as
// typed, not read as HTML and dropped (core/chat-view.js literal(), #591).
const typed = (text) => literal(String(text).split(/(```[\s\S]*?(?:```|$))/).map((part, i) => (i % 2 ? part : part.replace(/([^\n])\n(?!\n)/g, "$1  \n"))).join(""));

// An agent message in parts: markdown, and fenced code blocks (drawn with a Copy bar).
function parts(text) {
  const out = [];
  let plain='';
  const flush=()=>{if(plain.trim())out.push({type:'md',text:plain.trim()});plain='';};
  for (const p of fencedParts(text)) {
    if (p.type === 'code' && (p.closed || isMermaid(p))) {flush();out.push(p);}
    else plain+=p.type==='code'?p.raw:p.text;
  }
  flush();
  return out;
}

// Prepared cooperatively with the rest of the timeline, before any row is
// painted. The same source reuses bounded, theme-independent geometry.
function* prepareDiagrams(ps, id, opened, previous, q = "") {
  let count=0;
  for (const [n,p] of ps.entries()) {
    yield;
    if (!isMermaid(p)) continue;
    const prior=previous?.get(`${id}:c${n}`);
    p.eligible=++count<=FLOW_LIMITS.perMessage;
    p.result=!p.eligible?{error:FLOW_WORDS.many}
      :prior?.eligible&&prior.code===p.code&&prior.closed===p.closed&&prior.result?prior.result:flowchart(p.code,p.closed);
    Object.assign(p,p.result);
    const display=sourceForDisplay(p.code);
    p.display=display.text;
    if(display.shortened)p.error=[p.error,FLOW_WORDS.shortened].filter(Boolean).join(' ');
    p.findSource = !!q && containsFind(p.code,q);
    p.source = p.findSource || opened.has(`${id}:h${n}`);
    if(q&&(p.source||!p.drawing)) p.display=p.code.slice(0,FIND_LIMITS.chars);
    p.preview = !!p.drawing && !p.source;
  }
  return ps;
}
function codeRows(p,id,n,clip,side,q="",width=800) {
  const mermaid=isMermaid(p);
  const head = { kind:'codehead',id:`${id}:h${n}`,lang:p.lang,code:p.code,
    ...(mermaid?{side,diagram:!!p.drawing,source:!!p.source,...(p.findSource?{findSource:true}:{})}:side==='user'?{side}:{}) };
  const body = { kind:p.preview?'diagram':'code',id:`${id}:c${n}`,lang:p.lang,code:p.code,clip:p.preview?undefined:clip,
    ...(mermaid?{side,drawing:p.preview?p.drawing:undefined,result:p.result,closed:p.closed,eligible:p.eligible,display:p.display,error:p.error}:side==='user'?{side}:{}) };
  if(!q || body.kind!=='code')return [head,body];
  const text=String(p.code??'');
  const {ranges,limited}=literalRanges(text,q);
  if(!ranges.length)return [head,body];
  // A virtual list only scrolls to rows, not offsets inside TextView. Keep
  // code in bounded, line-aligned rows during Find, without changing Copy.
  const shown=text.slice(0,FIND_LIMITS.chars),out=[head];
  let at=0,hit=0;
  while(at<shown.length){
    let end=Math.min(shown.length,at+Math.max(240,Math.min(1600,Math.floor(width*2)))),nl=at-1;
    for(let i=0;i<12;i++){const next=shown.indexOf('\n',nl+1);if(next<0||next>=end)break;nl=next;}
    if(nl>=at)end=nl+1;
    if(end<shown.length && /[\uD800-\uDBFF]/.test(shown[end-1]))end--;
    if(end<=at)end=Math.min(shown.length,at+2);
    const first=hit;
    while(hit<ranges.length&&ranges[hit].start<end){end=Math.max(end,ranges[hit].end);hit++;}
    const display=shown.slice(at,end);
    const hits=ranges.slice(first,hit).map(r=>({start:r.start-at,end:r.end-at,part:0,text:display}));
    out.push({...body,id:at?`${body.id}:find:${at}`:body.id,findRoot:body.id,display,clip:undefined,error:at?undefined:body.error,
      findChunk:end<shown.length,find:{query:q,hits,limited:limited&&end>=shown.length,source:true}});
    at=end;
  }
  return out;
}
// col() leaves 18 px on each side; a user's right-aligned card is further
// limited by most. The body has two 12 px pads and two 1 px borders.
const diagramCardWidth = (width,column,side) => Math.max(1,Math.min(width-36,column,side==='user'?Math.max(240,Math.floor(Math.min(width,column)*0.8)):Infinity));
const diagramAvailable = (width,column,side) => Math.max(1,diagramCardWidth(width,column,side)-26);
const DIAGRAM_SOURCE_W=100, DIAGRAM_COPY_W=72;

let bound = false;

// What the voice opened, in a few words for its "Opened by voice" toast.
function voiceOpened(nav) {
  if (nav.kind === "task") return `${nav.ref ?? String(nav.task ?? "").split(":").pop()}${nav.title ? ` \u00b7 ${nav.title}` : ""}`;
  if (nav.kind === "artifact") return nav.title ?? "An artifact";
  if (nav.kind === "tasks" || nav.kind === "needs") return nav.kind === "needs" ? "What needs you" : "The Tasks list";
  if (nav.kind === "settings") return `Settings${nav.section ? ` \u203a ${nav.section}` : ""}`;
  if (nav.kind === "panel") return `${nav.panel[0].toUpperCase()}${nav.panel.slice(1)}`;
  return nav.kind === "space" || nav.kind === "chat" ? "A space" : "";
}

// Herdr's zoom (View › Zoom): what the window reports (a size, a press's place) is in pixels at the zoom, while
// what the chat lays out (.w(), .h(), the list's row sizes) is at zoom 1. Every reported number comes back to zoom 1
// here, so the rows' heights and the presses' places match what's drawn at any zoom (#759).
export function zoomOf() { return Number(settings()?.zoom) || 1; }
export function unzoom(px) { return px === undefined || px === null ? px : px / zoomOf(); }

export default class Chat extends View {
  init(_props, cx) {
    // The Tasks panel's drill-in view (props { panel: true }): its header (props { head: true })
    // and its body, a nested Chat for the task's worker, made with its own props ({ inner: true,
    // thread: true, terminal, ... }).
    if (props()?.panel === true && !_props?.inner) {
      this.host = new PanelHost(Chat, props()?.head === true);
      // pane.go (mod.json "focusable") can land on the header too: it hands the keyboard on to the chat below it (the
      // body's nested Chat takes "focus" in its own loop).
      if (this.host.head) cx.spawn(async (cx) => {
        for (;;) {
          const c = await nextCommand();
          if (c === "focus") run("pane.go", { direction: "down" });
        }
      });
      return;
    }
    this.inner = _props?.inner === true;
    if (this.inner) { inner.chat = this; this.presentationMount = _props.presentationMount ?? null; }
    const raw = this.inner ? _props : props();
    // A saved transcript has no agent or task authority, even if a stale
    // host prop also names a terminal, role, companion or resume record.
    this.savedHistory = raw?.savedHistory ?? null;
    const P = this.savedHistory ? {thread:true,historical:true,title:raw.title} : raw;
    this.explicitPresentation = !this.inner && P?.presentationMount != null;
    this.alternatePresentation = P?.presentationMount?.alternate === true;
    if (this.explicitPresentation) this.presentationMount = P.presentationMount;
    this.companion = P?.companion ?? null;
    this.nativeFeatureBinding=P?.featureBinding??(this.companion&&companionRecords()[this.companion]?.featureBinding)??null;
    this.origin = P?.terminal ?? null;
    this.addr = (this.companion && boundAgent(companionRecords()[this.companion])?.address) || this.origin;
    // No agent yet (a Coordinator tab): it may have started one already (this slot's label).
    const initialLabels = P?.historical ? {} : terminals().find(k=>k.address===this.addr)?.labels ?? {};
    const oldSlot = P?.terminal && Object.values(shared('coordinator.slots')??{}).find(s=>s.feature&&s.legacyTerminal===P.terminal);
    this.feature = this.nativeFeatureBinding?.id ?? P?.feature ?? P?.featureRecord?.id ?? initialLabels["herdr.feature"] ?? oldSlot?.feature ?? null;
    this.role = (this.nativeFeatureBinding?'feature':null) ?? P?.role ?? initialLabels["herdr.role"] ?? (initialLabels['herdr.task']?'worker':this.feature&&!P?.thread?'feature':null);
    this.featureRecord = (this.addr?.includes('/')||P?.space?.includes('/')) ? null :
      (shared('workspace.features')??[]).find(r=>r.id===this.feature&&!r.misplaced&&!r.space?.includes('/')) ?? P?.featureRecord ?? null;
    this.slot = P?.slot ?? (this.role==='feature'&&this.feature ? `feature-${this.feature}` : null);
    // A thread: a task worker's chat, in the Tasks panel ({ terminal, thread: true, task,
    // title }). The same conversation, box and cards, but only a view: it never claims the
    // worker's herdr.chat, never gives it a pane, and leaving it leaves the worker running.
    this.thread = P?.thread === true;
    // A task whose agent ended (the Tasks list's click): its conversation from that agent's own
    // log, kept by herdr-task ({ path, kind }), and the task ({ machine, folder, slug, id }) for
    // its Resume.
    this.endedLog = this.thread ? P?.log ?? null : null;
    this.taskView = this.thread ? P?.taskView ?? null : null;
    this.historical = this.thread && P?.historical === true;
    if (this.historical) this.ended = true;
    this.taskKey = this.thread ? P?.key ?? null : null;
    // Its task's id (HERD-12), for the box's "Message HERD-12".
    this.taskRef = P?.task ?? null;
    // Tells the Tasks panel threads can be asked for (shared "chat.threadreq").
    if (!this.savedHistory && shared("chat.threads.v") !== 1) setShared("chat.threads.v", 1);
    if (!this.alternatePresentation && !this.thread && this.role && this.slot && (!this.addr || this.role==='feature'&&!this.companion)) this.addr = this.slotAgent() ?? this.addr;
    this.machine = this.addr?.includes("/") ? this.addr.split("/")[0] : null;
    this.phase = "finding";
    this.conv = null;
    this.historyMode = null;
    this.path = null;
    this.reset();
    this.pending = [];
    this.opened = new Set();
    this.results = new Map();
    this.pinned = true;
    this.width = 600;
    this.heights = new Map();
    // When each row's height was first measured: kept measuring a few seconds after (measurer).
    this.measuredAt = new Map();
    this.heightsFor = 0;
    // Bumped whenever the heights are forgotten: the measuring boxes get new ids with it, so
    // each reports its size again. A box that kept its id reports only a change, and a row
    // whose height came out the same at the new width then stayed on its guess (squeezed).
    this.measureGen = 0;
    this.range = null;
    this.scroll = VirtualListScrollHandle.new();
    if (!this.savedHistory) {
    this.box = TextareaState.new({ placeholder: this.placeholder() });
    // The retained native editor owns its layout from one to eight wrapped rows.
    this.box.set_auto_grow(1, 8);
    // Ctrl+Enter (the textarea's secondary submit): held until the agent is free.
    this.box.on("submit", (e, cx) => { if (!e?.shift) this.enter(cx, Boolean(e?.secondary)); });
    this.box.on("focus", (_e, cx) => { this.focused = true; noteChatArea(this.areaKey(), { focus: true, at: Date.now() }); holdKeys(this.areaKey()); cx.notify(); });
    this.box.on("blur", (_e, cx) => { this.focused = false; noteChatArea(this.areaKey(), { focus: false, at: Date.now() }); cx.notify(); });
    this.box.on("change", (_e, cx) => this.composerChanged(cx));
    // Older/native Paste actions with no text still arrive here. Keyboard and menu Paste
    // use the same transaction, including when the clipboard also advertises text/HTML.
    this.box.on("paste_other", (_e, cx) => this.pasteClipboard(cx));
    }
    this.wasFocused = false;
    // Up/Down/Tab/Escape reach the textarea first, which keeps them. While the "/" list shows
    // (chat_slash) or the box is empty or showing a recalled message (chat_recall), these
    // bindings turn them into this chat's own actions instead (on_action in composer()).
    if (!bound) {
      bound = true;
      const keys = [];
      for (const ctx of ["Input", "TextArea", "Textarea"]) {
        for (const chat of ["chat_composer", "chat_slash", "chat_recall", "chat_stop"]) {
          for (const keystroke of ["ctrl-v", "cmd-v"]) keys.push({ keystroke, action: "chat_paste", context: `${chat} > ${ctx}` });
        }
        keys.push({ keystroke: "up", action: "chat_slash_up", context: `chat_slash > ${ctx}` },
          { keystroke: "down", action: "chat_slash_down", context: `chat_slash > ${ctx}` },
          { keystroke: "tab", action: "chat_slash_take", context: `chat_slash > ${ctx}` },
          { keystroke: "escape", action: "chat_slash_close", context: `chat_slash > ${ctx}` },
          { keystroke: "escape", action: "chat_stop", context: `chat_stop > ${ctx}` },
          { keystroke: "escape", action: "chat_find_close", context: `chat_find > ${ctx}` },
          { keystroke: "enter", action: "chat_find_next", context: `chat_find > ${ctx}` },
          { keystroke: "shift-enter", action: "chat_find_prev", context: `chat_find > ${ctx}` },
          { keystroke: "f3", action: "chat_find_next", context: `chat_find > ${ctx}` },
          { keystroke: "shift-f3", action: "chat_find_prev", context: `chat_find > ${ctx}` },
          { keystroke: "ctrl-enter", action: "chat_find_expand", context: `chat_find > ${ctx}` },
          { keystroke: "up", action: "chat_recall_up", context: `chat_recall > ${ctx}` },
          { keystroke: "down", action: "chat_recall_down", context: `chat_recall > ${ctx}` });
      }
      try { cx.bind_keys(keys); } catch {}
    }
    // Asks from Claude's PermissionRequest hook (ask-hook.sh), oldest first: { id, req, words }.
    this.asks = [];
    this.askDir = `${appHome()}/data/chat-asks`;
    // Asks that closed, each a quiet line in the conversation saying how ("Answered in the
    // terminal"): { id, title, how, at }. Kept per agent across reloads.
    this.askEnds = [];
    // The box's extras: files to send, a quoted message, messages held until the agent is free.
    this.files = [];
    this.quote = null;
    this.queue = [];
    this.recall = -1;
    this.slashSel = 0;
    this.slashOff = null;
    this.cmds = []; this.skills = [];
    // "#": the spaces this agent's machine reaches (core/mentions.js) and the ones picked into the box
    this.reach = null;
    this.picked = [];
    // "@": the tasks picked into the box (core/mentions.js taskToken at send)
    this.pickedTasks = [];
    this.copied = null;
    this.note = null;
    this.dflt = null;
    this.argv = null;
    this.call = null;
    this.press = null;
    this.views = {};
    this.myReacts = new Map();
    // Words written in the box while a card asked, which answered it: shown as the person's,
    // after the conversation item that was last when they went ({ id, text, after }).
    this.replied = [];
    // Question cards: their state per ask, and the keyboard for their arrows and digits.
    this.cards = new AskCards({
      retainDraft:true,navAfterReply:true,
      sending: ask => this.questionAnswers?.has(this.humanQuestionKey(ask)),
      terminal: () => this.addr, machine: () => this.machine,
      presentation: ask => nativePermission(ask,this.machine),
      startPermission: (ask,action,cx,run) => this.startVerifiedPermission(ask,this.machine,action,cx,run),
      stopAdvice: ask => stopNativeAdvice(ask,this.machine),
      reply: (ask, text, cx) => this.reply(ask, text, cx),
      toTerminal: () => this.toTerminal(),
      chatAbout: () => this.box.focus(),
    }, cx.focus_handle());
    // An Assistant's chat: its tasks' workers' asks on the same cards (workerAsks()). Shown ones
    // by id, the requests being read, those answered here (until the hook lets them go).
    this.workerCards = new AskCards({
      retainDraft:true,navAfterReply:true,
      sending: ask => this.questionAnswers?.has(this.humanQuestionKey(ask)),
      presentation: ask => nativePermission(ask,null),
      startPermission: (ask,action,cx,run) => this.startVerifiedPermission(ask,null,action,cx,run,true),
      stopAdvice: ask => stopNativeAdvice(ask,null),
      reply: (ask, text, cx) => this.replyWorker(ask, text, cx),
      toTerminal: (ask) => openTaskThread(ask.terminal, ask.ref, ask.title, "terminal"),
      chatAbout: (ask) => openTaskThread(ask.terminal, ask.ref, ask.title, "chat"),
    }, cx.focus_handle());
    // Codex's own questions (request_user_input, no hook): the same question card, its answer
    // pressed on Codex's screen (codexCard(), answerCodex()).
    this.codexCards = new AskCards({
      retainDraft:true,
      sending: () => Boolean(this.codexAnswerBusy),
      navigateTerminal:()=>this.toTerminal(),
      reply: (ask, text, cx) => this.answerCodex(ask, text, cx),
      toTerminal: () => this.toTerminal(),
      chatAbout: () => this.box.focus(),
    }, cx.focus_handle());
    this.codexAsk = null;
    // Async blue Codex questions have a service-owned reply lifetime. They
    // never use the numbered blocking modal's keyboard/permission transport.
    this.codexQuestions = new CodexQuestions();
    this.asyncQuestionSnapshot = {ready:false, revision:0, rows:[]};
    this.asyncQuestionCache = new Map();
    this.asyncQuestionBusy = new Set();
    this.asyncQuestionErrors = new Map();
    this.asyncCards = new AskCards({
      retainDraft: true,
      sending: ask => this.asyncQuestionBusy.has(ask.questionId),
      reply: (ask, text, cx) => this.answerAsyncCodex(ask, text, cx),
      navigateTerminal: ask => this.navigateAsyncCodex(ask, "terminal"),
      navigateChat: ask => this.navigateAsyncCodex(ask, "chat"),
    }, cx.focus_handle());
    this.shownAsks = new Map();
    // Secrets agents ask for (herdr-secret ask): their masked cards, here and for the workers.
    this.secretCards = new SecretCards();
    // Kept or declined here: its quiet line, where its card was.
    this.secretCards.onEnd = (ask, how) => this.secretEnded(ask, how);
    // Cards' controls by id: their drawn widths, for which one a press was on (strips.js hit()).
    this.cardW = new Map();
    this.readingAsks = new Set();
    this.answeredAsks = new Set();
    // Ready tasks being accepted from their live rows (by ref).
    this.accepting = new Set();
    // CLI start screens (screens.js): this agent's, and in an Assistant's chat its workers'.
    // A press on its way, and why one didn't go, by card.
    this.screens = new ScreenWatch((card) => this.screenAlert(card));
    this.screenBusy = new Set();
    this.screenErr = new Map();
    // Agents whose lost session this chat already started again (lostSession()).
    this.lostTried = new Set();
    // Long replies opened with Show more (by message id).
    this.unfolded = new Set();
    // Find in the chat (Ctrl+F): open, the current match.
    this.finding = false;
    this.findIdx = 0;
    this.findBox = InputState.new({ placeholder: WORDS.find });
    this.findBox.on("change", (_e, cx) => { this.findIdx = 0; this.findSelected = null; this.findJump = true; cx.notify(); });
    if (this.savedHistory) {
      this.uses={};
      // No draft, composer, agent follower, requests, voice, role adoption,
      // recovery or terminal operations are initialized in this mount.
      cx.spawn(async cx=>this.readSavedHistory(cx));
      cx.spawn(async cx=>{for(;;){
        const c=await nextCommand();
        if(this.historyClosed)return;
        if(focused()?.pane!==this.myPane())continue;
        if(c==="find")this.openFind(cx);
        if(c==="focus"&&this.finding)this.findBox.focus();
      }});
      return;
    }
    // "Show thinking" is gone: so is its stored setting.
    if (shared("chat.showThinking") != null) cx.timer.after(0, () => setShared("chat.showThinking", null));
    this.uses = {};
    cx.spawn(async (cx) => {
      try { this.uses = JSON.parse(await fs.readFile(`${appHome()}/data/chat-emoji-uses.json`, "utf8")) ?? {}; } catch {}
      cx.notify();
    });
    this.viewAsked = new Set();
    this.callReqAt = shared("chat.callreq")?.at ?? null;
    this.restartReqAt = shared("chat.restartreq")?.at ?? null;
    this.discardReqAt = shared("chat.discardreq")?.at ?? null;
    this.reactReqAt = shared("chat.reactreq")?.at ?? null;
    this.sendReqAt = shared("chat.sendreq")?.at ?? null;
    this.startReqAt = shared("chat.startreq")?.at ?? null;
    // The working line's clock, once a second while the agent works; the rows over the box (its
    // subagents, its background shells) count seconds for their first minute, then minutes.
    let ticks = 0;
    cx.timer.every(1000, (cx) => {
      this.syncPresentation(cx);
      if ((this.taskPanelHidden || this.presentationBlocked?.())) return;
      this.forgetHidden();
      if (this.call) return;
      ticks++;
      if(this.machine){
        const progress=JSON.stringify(this.asks.filter(a=>a.words?.kind==='permission'&&a.req).map(a=>nativePermission(a,this.machine)));
        if(progress!==this.permissionProgressStamp){this.permissionProgressStamp=progress;cx.notify();}
      }
      if (ticks % 3 === 0) for (const a of [...this.asks, ...(this.wasks ?? [])])
        if(a.words?.kind==='permission'&&a.req)pollNativePermission(a,a.terminal?null:this.machine,this.askDir,cx);
      const rows = [...this.helpers(), ...this.jobs()];
      if (this.status() === "working" || rows.some((r) => Date.now() - (r.at ?? 0) < 61000) || (rows.length && ticks % 30 === 0)) cx.notify();
    });
    // Fast, cheap journal/receipt observation; no transcript, policy or
    // terminal RPCs on this presentation clock. Remote routes keep their poll.
    let receiptSeen=shared(INBOX_REFRESH);
    cx.timer.every(250, cx=>{
      if((this.taskPanelHidden || this.presentationBlocked?.())||this.machine||this.historyClosed||this.historical)return;
      const cards=[...this.asks,...(this.wasks??[])].filter(a=>a.words?.kind==='permission'&&a.req);
      if(cards.length||this.permissionProgressStamp!==null){
        const progress=cards.length?JSON.stringify(cards.map(a=>nativePermission(a,a.terminal?null:this.machine))):null;
        if(progress!==this.permissionProgressStamp){this.permissionProgressStamp=progress;cx.notify();}
      }
      if(!this.asks.length)return;
      const receipt=shared(INBOX_REFRESH);
      if(JSON.stringify(receipt)!==JSON.stringify(receiptSeen)){
        receiptSeen=receipt;
        if(receipt?.id&&(!receipt.origin||receipt.origin!==this.myPane())&&this.asks.some(a=>a.id===receipt.id))cx.spawn(async cx=>{await this.readRequests(cx);});
      }
    });
    // Reuse the displayed Chat lifecycle; no service reads during render or
    // while this retained presentation is hidden. The service also observes
    // workers whose Chat has never been opened.
    cx.timer.every(2000, cx => {
      if (this.taskPanelHidden || this.presentationBlocked?.() || this.historyClosed ||
          this.historical || this.machine || !this.addr || this.asyncQuestionRefreshing) return;
      cx.spawn(async cx => this.refreshAsyncCodex(cx));
    });
    // An Assistant's chat keeps its tasks current for their news lines (newsLines()): herdr-task's own
    // statuses, the same as the Tasks panel's and the news it sends.
    cx.timer.every(8000, (cx) => {
      if (this.presentationBlocked?.() || !this.assistant() || this.tasksLoading) return;
      this.tasksLoading = true;
      cx.spawn(async (cx) => {
        const was = this.taskSig();
        try { await this.loadSpaceTasks(); } finally { this.tasksLoading = false; }
        if (this.taskSig() !== was) cx.notify();
      });
    });
    // ... and its workers' start screens and lost sessions, as their own chats would (those are
    // seldom open): only workers that look starting, or that ended at a shell after a resume.
    cx.timer.every(2500, (cx) => {
      if (this.presentationBlocked?.() || !this.assistant() || this.workersLooking) return;
      const by = this.workerTasks();
      const look = terminals().filter((k) => by.has(k.address) && (starting(k) || openCard(k.address) || this.lostCandidate(k)));
      if (!look.length) return;
      this.workersLooking = true;
      cx.spawn(async (cx) => {
        try {
          for (const k of look) {
            if (this.lostCandidate(k)) await this.checkLost(k.address, cx);
            else await this.screens.tick(k.address, k);
          }
        } finally { this.workersLooking = false; }
        cx.notify();
      });
    });
    // In a call the box is the call: this handle takes its keys (M mutes).
    this.callFocus = cx.focus_handle();
    // Drafts and dictation belong to the agent's first address (its origin), so they survive
    // Chat ⇄ Terminal, restarts from here, and app restarts.
    const labels = this.historical ? {} : terminals().find((x) => x.address === this.addr)?.labels ?? {};
    const nativeOrigin=nativeFeatureDraftKey(this.nativeFeatureBinding);
    this.originKey = (nativeOrigin??(this.gatedFeature()?`unverified-feature-${this.addr??this.origin??this.feature}`:null)) ?? ((this.companion && companionRecords()[this.companion]?.origin) || labels["herdr.chat.origin"] || (this.slot ? `slot:${this.slot}` : null) || this.addr || "none");
    this.typing = labels["herdr.typing"] ? { addr: this.addr, at: Number(labels["herdr.typing"]) || 0 } : null;
    this.dict = new Dictation(this.originKey);
    if (addonOn("voice")) warmAudio();
    this.draftFile = `${appHome()}/data/chat-drafts/${safe(this.companion ? `${this.originKey}:view:${this.companion}` : this.originKey)}.json`;
    // A viewport receipt, if any, existed before this new copy was mounted.
    // Ordinary Chat renders do not read the switch cache on every frame.
    this.switchViewportPossible = false;
    if (!this.thread) try { this.switchViewportPossible = switchViewportCandidate(this.addr, this.companion); } catch {}
    if (!this.addr && this.role) this.phase = "fresh";
    if (this.phase === "fresh") this.loadChoice(cx);
    this.loadFirst(cx, labels);
    if ((this.addr || this.role) && !this.historical) cx.spawn(async (cx) => { await this.loadDraft(cx); attach.prune(); });
    if (this.addr) cx.spawn(async (cx) => this.follow(cx));
    // A Coordinator tab's chat that missed its agent (started, or Herdr restarted, before this
    // copy saw it) takes the slot's live agent as soon as one shows, instead of staying empty.
    if (this.slot && !this.thread && !this.alternatePresentation) cx.timer.every(2000, (cx) => this.adoptSlot(cx));
    // a call still on from before this copy (the mod reloaded): carried on (SHEP-173)
    if (this.addr && !this.historical) cx.timer.after(7000, (cx) => { cx.spawn(async (cx) => this.presentationBlocked?.() ? null : this.adoptCall(cx)); });
    // The list drew nothing while it has rows (scrolled past its end, a height gone wrong):
    // forget the heights and go to the newest again. Checked rarely; redraws only then.
    cx.timer.every(1500, (cx) => {
      if ((this.taskPanelHidden || this.presentationBlocked?.()) || !this.blank) return;
      this.blank = false;
      this.heights.clear(); this.measuredAt.clear(); this.measureGen++;
      this.anchor = null; this.pinned = true; this.stick = true;
      cx.notify();
    });
    if (this.addr && !this.historical) cx.spawn(async (cx) => this.watchAsks(cx));
    // Keys (keys.json "mod:chat") and the header's buttons (pane-chat) for this chat.
    // The host cancels the pending receive when this copy closes or reloads.
    cx.spawn(async (cx) => {
      for (;;) {
        const c = await nextCommand();
        if ((this.taskPanelHidden || this.presentationBlocked?.())) continue;
        // From the shell: data/chat-sendreq.json = { pane, text, files? }, then `herdr-app do
        // chat.send` (with fill: true, the words go into the box instead; with thread:
        // { terminal, task, title }, that worker's thread opens beside this chat).
        if (c === "send") {
          const f = `${appHome()}/data/chat-sendreq.json`;
          let req = null;
          try { req = JSON.parse(await fs.readFile(f, "utf8")); } catch {}
          // The Tasks panel's chat has no pane: it answers to its layout block's id, and
          // { peek: true } opens its worker's terminal.
          const me = this.inner ? THREAD : this.myPane();
          if (req?.pane && req.pane === me && req.peek) {
            await fs.unlink(f).catch(() => {});
            this.toTerminal();
          } else if (req?.pane && req.pane === me && req.secret) {
            // { secret: true }: the keyboard goes to the first secret card's masked box.
            await fs.unlink(f).catch(() => {});
            // Taken in render, once the card's box is there (secret-card.js focus()).
            this.focusSecret = Date.now();
            cx.notify();
          } else if (req?.pane && req.pane === me && req.thread?.terminal) {
            await fs.unlink(f).catch(() => {});
            this.openThread(req.thread);
          } else if (req?.pane && req.pane === me && req.fill) {
            await fs.unlink(f).catch(() => {});
            const v = String(req.text ?? "");
            this.box.set_value(v);
            this.box.set_selected_range({ start: v.length, end: v.length });
            this.box.focus();
            cx.notify();
          } else if (req?.pane && req.pane === me && String(req.text ?? "").trim()) {
            await fs.unlink(f).catch(() => {});
            // files: paths to go with it, as a drop gives them.
            const files = attach.paths(Array.isArray(req.files) ? req.files.map(String) : []);
            this.deliver({ id: `m${Date.now()}`, text: String(req.text).trim(), files, quote: null }, cx);
            this.pinned = true;
            this.stick = true;
            cx.notify();
          }
          continue;
        }
        // pane.go landed on this copy (mod.json "focusable"): the Tasks panel's chat takes the keyboard into its box;
        // a pane copy already does on focus (draw()), so again is harmless.
        if (c === "focus") { (this.finding?this.findBox:this.box).focus(); cx.notify(); continue; }
        if (focused()?.pane !== this.myPane()) continue;
        // Voice off (Shepherdr settings > Window > Add-ons): its keys do nothing.
        if (c === "dictate" && addonOn("voice")) this.toggleDictation(cx);
        if (c === "call" && addonOn("voice")) this.toggleCall(cx);
        if (c === "mute") this.callMute(cx);
        if (c === "find") this.openFind(cx);
        if (c === "project-files") this.openProjectFile(cx);
        cx.notify();
      }
    });
  }

  presentationState() {
    if(this.savedHistory)return {supported:false,active:!this.historyClosed,token:null};
    const mount=this.presentationMount;
    if (this.explicitPresentation && (mount?.kind !== "pane" || typeof mount.pane !== "string" || !mount.pane ||
        typeof mount.tab !== "string" || !mount.tab || typeof mount.alternate !== "boolean"))
      return {supported:false,active:false,token:null};
    if (this.presentationUnsupported || mount?.kind !== "pane")
      return { supported: false, active: !this.alternatePresentation && !this.explicitPresentation, token: null };
    const companion=this.companion ? {id:this.companion,record:companionRecords()[this.companion]} : null;
    const state=chatPresentation(this.presentationMount, currentPanes(), this.addr, companion);
    // A host upgrade recreates mods. Older hosts need no repeated model reads.
    if (!state.supported && !this.alternatePresentation && !this.explicitPresentation) this.presentationUnsupported=true;
    return state;
  }

  presentationBlocked(state = this.presentationState()) { return !state.active; }

  presentationCurrent(token) {
    const state = this.presentationState();
    return state.active && (token == null ? !state.supported : state.token === token);
  }

  presentationVerified(state = this.presentationState()) {
    return state.active && !this.byteReceipt?.incomplete && (!state.supported || this.presentationRead === state.token);
  }

  syncPresentation(cx) {
    if (this.historyClosed || this.host) return;
    const state = this.presentationState();
    if (!state.supported && !this.alternatePresentation && !this.explicitPresentation) return;
    if (this.presentationObserved === state.token && this.presentationActive === state.active) return;
    const previouslyActive = this.presentationActive;
    const first = this.presentationObserved === undefined;
    this.presentationObserved = state.token;
    this.presentationActive = state.active;
    if (first && state.active) return;
    this.decisionRevision = (this.decisionRevision ?? 0) + 1;
    this.permissionPress = null;
    this.wasFocused = false;
    this.chatRead?.dispose(); this.chatRead = null; this.logRead = null;
    this.askRead?.dispose(); this.askRead = null;
    this.jobObservation?.invalidate();
    if (!state.active) {
      rememberChatRead(this);
      this.logWait?.clear(); this.askWait?.clear();
      this.historyTask?.cancel(); this.historyTask = null;
      this.history?.suspend(); this.preparingHistory = null;
      this.dict?.cancel(); this.notePresentationVoice?.();
      if (this.call) cx.spawn(async cx => { await this.hangup(); cx.notify(); });
    } else if (previouslyActive !== undefined && this.addr && !this.historical) {
      // Re-observe before restoring decisions. This does not drain messages or
      // restart an agent; the existing follower resumes after its bounded wait.
      cx.spawn(async cx => { await this.readLatest(cx, true, true); });
      cx.spawn(async cx => { await this.readRequests(cx, true); });
    }
    cx.notify();
  }

  // Only active audio is published, tied to the exact native presentation.
  // A stale row can never block a new pane lifetime or a different epoch.
  notePresentationVoice() {
    const state=this.presentationState(), mount=this.presentationMount;
    if (!state.supported && !this.presentationVoice) return;
    const all={...(shared("chat.presentation.voice") ?? {})};
    const busy=!this.historyClosed && Boolean(this.call || this.dict?.state === "recording" || this.dict?.state === "writing");
    if (busy && state.active && state.supported) {
      const p=currentPanes().find(p=>p.pane===mount.pane && p.tab===mount.tab)?.presentation;
      all[mount.pane]=this.presentationVoice={source:p.source,epoch:p.epoch,key:p.key,busy:true};
    } else if (this.presentationVoice && JSON.stringify(all[mount.pane]) === JSON.stringify(this.presentationVoice)) {
      delete all[mount.pane]; this.presentationVoice=null;
    } else return;
    setShared("chat.presentation.voice",all);
  }

  // Forget what was read: another log file, or this one replaced.
  reset(read = null, retain = false) {
    if (!retain) {
      this.finding=false; this.findSelected=null; this.findSnapshot=null; this.findCloseAnchor=null; this.findProjectionCache=null; this.findIdx=0;
      this.findBox?.set_value?.("");this.findJump=false;
      this.clearHistory();
      this.diagramSources = new Set();
      this.clearLinkedMarkdown();
    }
    this.permissionPress=null;
    this.readEpoch=(this.readEpoch??0)+1;
    // Only the current read may carry its lane across a verified new identity.
    if (!read?.current()) { this.chatRead?.dispose(); this.chatRead=null; this.logRead=null; this.refreshQueued=null; }
    this.askRead?.dispose(); this.askRead=null;
    if(this.asks){this.asks=[];this.cards?.keep([]);}
    if(!read)this.readLink=null;
    this.logPending=false;
    this.earlierError=null;this.earlierRead=null;
    this.decisionRevision=(this.decisionRevision??0)+1;
    this.sourceReceipt=null;this.logOwnerStamp=null;this.reconcileNeeded=false;this.tailAhead=false;
    this.resultEpoch=(this.resultEpoch??0)+1;
    if (!retain) {
      this.byteReceipt=null;this.replacement=false;this.retainStart=null;this.keepHistory=false;this.historyWindowed=false;this.timelineIdentity=null;this.recordVersions=null;this.rewriteAnchor=null;
      this.records = [];
      this.rowRevisions = new Map();
      this.start = null;
      this.end = 0;
      this.conv = null;
      this.historyMode = null;
      this.logIdentity = null;
      this.results?.clear();this.opened?.clear();
    }
    // What the agent left running in the background (core/bg-jobs.js), the row opened, and the
    // last lines each printed (job id -> text, while open), the ones being stopped.
    this.jobObservation?.invalidate();
    this.bgJobs = new BgJobs();
    this.jobOpen = null;
    this.jobOut = new Map();
    this.jobStopping = new Set();
    if(!retain)this.anchor = null;
    this.loadingEarlier = false;
    read?.rebase();
  }

  // Closing (back to the terminal, or the pane goes): its flag goes, and a Codex agent's waiting
  // asks are released (Codex waits on the hook), so it asks in its terminal instead. Claude's stay
  // on the web's cards: its terminal shows its own prompt meanwhile. A call or a recording ends with it.
  async close(cx) {
    if (this.chatClosed) return;
    this.chatClosed = true;
    this.asyncCards?.keep([]);
    this.askWait?.dispose(); this.logWait?.dispose(); this.voiceWait?.dispose();
    this.jobObservation?.dispose();
    if (this.host) return this.host.close(cx);
    if(this.savedHistory){
      this.clearHistory(true);this.chatRead?.dispose();this.askRead?.dispose();
      this.findBox.release();this.scroll.release();
      await this.clearLinkedMarkdown(true,cx);return;
    }
    rememberChatRead(this);
    // Snapshot the exact exiting view before history and native handles are
    // retired. A local edit within the 400ms debounce must not be lost.
    let switching = false;
    try { switching = this.rememberSwitchView(); } catch {} // optional handoff must not block close
    this.draftClosing = true;
    this.draftTimer?.cancel(); this.draftTimer = null;
    const draft = this.draftFile && (this.machine || (switching || this.alternatePresentation) && (this.draftRevision ?? 0) > (this.draftSaved ?? 0))
      ? this.saveDraft() : switching || this.alternatePresentation ? this.draftWrite : null;
    this.clearHistory(true);
    this.chatRead?.dispose(); this.askRead?.dispose();
    const cleanup = this.clearLinkedMarkdown(true, cx);
    const release = () => { this.box.release(); this.findBox.release(); this.scroll.release(); this.dict.cancel(); this.notePresentationVoice?.(); };
    if (!draft) release();
    // Start the hook handoff before yielding to child cleanup: close has a
    // short host deadline, and Codex must still be able to ask in Terminal.
    const handoff = !this.alternatePresentation && this.addr && !this.machine && !this.companion && !this.historical
      ? exec("sh", ["-c", 'rm -f "$1/open/$2"; for f in "$1/req/$2".*.json; do [ -f "$f" ] && grep -q \'"turn_id"\' "$f" && : > "$1/ans/${f##*/}"; done; true', "x", this.askDir, this.addr]) : null;
    // Save captures only data; no pending writer reads a released textarea.
    // Keep the permission hand-back concurrent with the final local write.
    if (draft) { await draft.catch(()=>{}); release(); }
    await Promise.all([cleanup, handoff, this.call ? this.hangup() : null]);
  }

  rememberSwitchView() {
    if (this.thread || this.historical) return false;
    const pane = this.lastPane ?? this.presentationMount?.pane;
    if (!retiringChatSwitch(pane, this.addr, this.companion, this.t)) return false;
    if (this.t && !this.logUnverified && this.history?.snapshot) {
      const scope = switchViewportScope(this.logIdentity, this.timelineIdentity);
      const anchor = this.anchor?.id ?? this.history.snapshot.rows[this.range?.start ?? -1]?.id;
      try { rememberSwitchViewport(pane, this.t, this.companion, scope, this.pinned, anchor); } catch {}
    }
    return true;
  }

  restoreSwitchView(mine, plan, cx) {
    if (!this.switchViewportPossible || this.thread || this.historical || this.switchViewportApplying || !this.t || !this.logIdentity ||
        !this.timelineIdentity || this.switchViewportChecked || !this.historyCurrent(plan)) return;
    try { if (!switchViewportReady(mine, this.addr, this.companion)) return; } catch { return; }
    this.switchViewportApplying = true;
    cx.timer.after(0, cx => {
      this.switchViewportApplying = false;
      if (this.historyClosed || !this.historyCurrent(plan) || this.myPane() !== mine) return;
      this.switchViewportChecked = true;
      let receipt;
      try { receipt = takeSwitchViewport(mine, this.t, this.companion, switchViewportScope(this.logIdentity, this.timelineIdentity)); } catch { return; }
      // A user already browsing the new Chat wins. A missing old row (older
      // than the cold page, for example) does not authorize extra log reads.
      if (!receipt || receipt.pinned || !this.pinned || this.finding || !plan.positions.has(receipt.anchor)) return;
      this.pinned = false; this.stick = false;
      this.anchor = { id: receipt.anchor, until: Date.now() + 3000 };
      this.reanchor = true;
      cx.notify();
    });
  }

  // ---- drafts -----------------------------------------------------------------------------

  async loadDraft(cx) {
    const text = await fs.readFile(this.draftFile, "utf8").catch(() => null);
    let d = null;
    try { d = JSON.parse(text ?? "null"); } catch {}
    if (!d || this.draftClosing) return;
    if (d.text && !this.box.value()) this.box.set_value(d.text);
    this.files = Array.isArray(d.files) ? d.files : [];
    this.quote = d.quote ?? null;
    this.queue = Array.isArray(d.queue) ? d.queue : [];
    if(this.machine||this.gatedFeature()){
      if(Array.isArray(d.remoteFailed))this.pending.push(...d.remoteFailed.map(p=>({...p,failed:p.failed??REMOTE_UNREADY})));
      for(const m of this.queue.splice(0))this.pending.push({id:`pending-${m.id}`,text:m.text,at:Date.now(),msg:m,failed:REMOTE_UNREADY,notAttempted:true});
    }
    cx.notify();
  }

  saveSoon(cx) {
    if (this.draftClosing) return;
    const revision = this.draftRevision = (this.draftRevision ?? 0) + 1;
    this.draftTimer?.cancel();
    this.draftTimer = cx.timer.after(400, (cx) => {
      if (this.draftClosing || this.draftRevision !== revision) return;
      this.draftTimer = null;
      cx.spawn(async () => {
        // An edit or close can win even after the timer has queued its task.
        if (!this.draftClosing && this.draftRevision === revision) await this.saveDraft();
      });
    });
  }

  async saveDraft() {
    const d = { text: this.box.value(), files: this.files, quote: this.quote, queue: this.queue, ...((this.machine||this.gatedFeature())?{remoteFailed:this.pending.filter(p=>!p.delivered&&p.msg)}:{}) };
    this.markTyping(!!(d.text.trim() || d.files.length || d.quote));
    const empty = !d.text.trim() && !d.files.length && !d.quote && !d.queue.length && !d.remoteFailed?.length;
    // One in-flight write and one latest trailing snapshot. Capture the file
    // and bytes now, not after an await that might cross a view change.
    const pending = { path: this.draftFile, revision: this.draftRevision ?? 0, text: empty ? null : JSON.stringify(d) };
    const last = this.draftPending ?? this.draftActive;
    if (this.draftWrite && last?.path === pending.path && last.revision === pending.revision && last.text === pending.text) return this.draftWrite;
    this.draftPending = pending;
    if (!this.draftWrite) {
      this.draftWrite = (async () => {
        try {
          while (this.draftPending) {
            const next = this.draftPending; this.draftPending = null; this.draftActive = next;
            try {
              if (next.text == null) { if (await fs.exists(next.path)) await fs.unlink(next.path); }
              else {
                await fs.mkdir(`${appHome()}/data/chat-drafts`, { recursive: true });
                await fs.writeFile(next.path, next.text);
              }
              if (next.path === this.draftFile) this.draftSaved = next.revision;
            } catch {} // retain dirty revision so the switch close can flush it
          }
        } finally { this.draftActive = null; this.draftWrite = null; }
      })();
    }
    return this.draftWrite;
  }

  // While the box holds unsent words, its agent's terminal says so (herdr.typing=<ms>, again each
  // minute while they stay, removed once they're sent or cleared): Herdr's news and other
  // automatic messages wait for them (herdr-task's news.py, HERD-71).
  markTyping(on) {
    if(this.alternatePresentation || this.gatedFeature())return;
    const addr = this.phase === "ended" ? null : this.addr, at = Date.now(), was = this.typing;
    if (on && addr && was?.addr === addr && at - was.at < 60000) return;
    if (!on && !was) return;
    this.typing = on && addr ? { addr, at } : null;
    if (was && was.addr && was.addr !== this.typing?.addr) hc(["label", was.addr, "herdr.typing="]).catch(() => {});
    if (this.typing) hc(["label", addr, `herdr.typing=${at}`]).catch(() => {});
  }

  addFiles(list) {
    for (const f of list) if (!this.files.some((x) => x.path === f.path)) this.files.push(f);
    this.files = this.files.slice(0, 20);
  }

  // ---- Claude's permission asks -------------------------------------------------------------

  // The hook's flag: this chat is showing. Touched every few seconds; stale after 15. From the
  // moment the chat knows its agent (not only once its conversation shows): an agent started
  // from here may ask in its first seconds, and without the flag the hook leaves it to the CLI.
  async flag() {
    if (this.presentationBlocked?.() || this.historical || this.machine || !this.addr || this.phase === "ended" || this.companion || this.role==='feature'&&this.phase==='unsupported') return;
    await exec("sh", ["-c", 'mkdir -p "$1/open" "$1/req" "$1/ans" && touch "$1/open/$2"', "x", this.askDir, this.addr]);
  }

  // One loop per chat, whichever agent it shows now: this machine's asks are watched in its
  // folder, another machine's (SHEP-139: a task worker there) read over herdr-core's link.
  async watchAsks(cx) {
    if (this.askLoop) return;
    this.askLoop = true;
    const wait = this.askWait = new BoundedWait();
    try {
      await exec("sh", ["-c", 'mkdir -p "$1/open" "$1/req" "$1/ans"', "x", this.askDir]).catch(() => {});
      for (;;) {
        if (this.historyClosed||wait.disposed)return;
        if ((this.taskPanelHidden || this.presentationBlocked?.())) { wait.clear(); await cx.sleep(1000); continue; }
        if (!this.addr) { wait.clear(); await cx.sleep(3000); continue; }
        if (this.machine) {
          wait.clear();
          await this.readRemoteAsks(cx);
          await cx.sleep(3000);
          continue;
        }
        const failed=Symbol("request watch failed");
        const open=()=>{try{return watchFolder(`${this.askDir}/req`);}catch(e){return Promise.reject(e);}};
        wait.prepare(this.askDir,open);
        await this.readAsks(cx);
        const interval=requestPollMs(this.asks??[],(this.askEnds??[]).filter(e=>!e.worker),5000);
        const wake=await wait.next(cx,this.askDir,open,interval,()=>failed);
        if(wake===DISPOSED)return;
        if(wake?.value===failed)await cx.sleep(5000);
      }
    } finally { wait.dispose(); this.askLoop=false; }
  }

  async readRemoteAsks(cx) {
    return this.readRequests(cx);
  }

  async readAsks(cx) {
    return this.readRequests(cx);
  }

  async requestSample(address,machine,only="",ended=[]) {
    const local=machine?address.slice(machine.length+1):address;
    const args=[local,only,...ended];
    const r=machine
      ? await exec("hc",["exec","--on",machine,"sh","-c",REMOTE_LIST,"x",ASK_SNAPSHOT,...args],{timeout:15000})
      : await exec("python3",["-c",ASK_SNAPSHOT,this.askDir,...args],{timeout:15000});
    const fail=()=>{throw new Error("Cannot verify current requests. Try again.");};
    if(r?.code!==0)fail();
    let data;
    try{data=JSON.parse(r.stdout);}catch{fail();}
    if(data?.complete!==true||!Array.isArray(data.rows)||!Array.isArray(data.ends))fail();
    const ids=new Set(), rows=[];
    for(const row of data.rows){
      if(!Array.isArray(row)||![4,5].includes(row.length))fail();
      const [id,text,status,advice,fileReceipt]=row;
      if(typeof id!=="string"||!id.startsWith(local+".")||!/^[\w.-]+$/.test(id)||ids.has(id)||only&&id!==only||
          typeof text!=="string"||[status,advice].some(x=>x!==null&&typeof x!=="string"))fail();
      ids.add(id);
      let req;
      try{req=JSON.parse(text);}catch{throw new Error(UNREAD_APPROVAL);}
      if(!req||typeof req!=="object"||Array.isArray(req)||typeof req.tool_name!=="string"||!req.tool_name.trim())throw new Error(UNREAD_APPROVAL);
      // Optional receipts may genuinely not exist (older hooks), but an
      // existing malformed or request-mismatched receipt is not verified.
      const hash=requestHash(req);
      for(const receipt of [status,advice]){
        if(receipt===null)continue;
        let value;
        try{value=JSON.parse(receipt);}catch{fail();}
        if(!value||typeof value!=="object"||value.version!==1||value.request_hash!==hash)fail();
      }
      const w=words(req);
      if(w.kind==="questions"&&(!Array.isArray(fileReceipt)||fileReceipt.length!==5||fileReceipt.some(v=>typeof v!=="string"||!/^\d+$/.test(v))))fail();
      rows.push({id,req,words:w,...(w.kind==="questions"?{fileReceipt}:{}),approval:permissionStatus(req,status,advice,id),requestHash:hash,
        receipt:JSON.stringify([status,advice]),...(machine?{machine}:{}),sourceAddress:address});
    }
    const ends=new Map();
    for(const row of data.ends){
      if(!Array.isArray(row)||row.length!==2||!ended.includes(row[0])||ends.has(row[0])||row[1]!==null&&typeof row[1]!=="string")fail();
      ends.set(row[0],row[1]?.trim()||null);
    }
    if(ends.size!==new Set(ended).size)fail();
    return {rows,ends};
  }

  askScope() {
    return JSON.stringify([this.addr,this.machine,this.readEpoch]);
  }

  async readRequests(cx,manual=false) {
    const address=this.addr,machine=this.machine,epoch=this.readEpoch,scope=this.askScope(),presentation=this.presentationState?.().token ?? null;
    if(!address||(this.taskPanelHidden || this.presentationBlocked?.())||this.historyClosed||this.historical)return;
    let lane=this.askRead;
    if(!lane||lane.scope!==scope){
      lane?.dispose();lane=this.askRead=new RefreshLane(scope);
    }
    const current=()=>this.presentationCurrent?.(presentation)!==false&&this.askRead===lane&&!(this.taskPanelHidden || this.presentationBlocked?.())&&!this.historyClosed&&!this.historical&&scope===this.askScope();
    await lane.request(async ticket=>{
      if(machine&&this.taskView?.featureOwner)await checkedTaskCore(machine,this.taskView.featureOwner);
      if(!current()||!lane.current(ticket))return {ok:false,error:"Conversation changed."};
      this.loadAskEnds();
      const previous=this.asks.filter(a=>a.sourceAddress===address&&a.sourceEpoch===epoch);
      const localAddress=machine?address.slice(machine.length+1):address;
      const late=this.askEnds.filter(e=>!e.worker&&e.id.startsWith(localAddress+".")&&["No longer waiting",UNKNOWN_END].includes(e.how)&&Date.now()-(e.endedAt??0)<END_WINDOW).map(e=>e.id);
      const link=machine?await remoteConnection(hc,address):null;
      if(!current()||!lane.current(ticket)||link&&this.readLink&&JSON.stringify(link)!==JSON.stringify(this.readLink))return {ok:false,error:"Remote request source changed."};
      const {rows,ends}=await this.requestSample(address,machine,"",[...new Set([...previous.map(a=>a.id),...late])]);
      if(machine&&this.taskView?.featureOwner)await checkedTaskCore(machine,this.taskView.featureOwner);
      if(link&&JSON.stringify(link)!==JSON.stringify(await remoteConnection(hc,address)))throw new Error("Remote request source changed.");
      if(!current()||!lane.current(ticket))return {ok:false,error:"Conversation changed."};
      lane.link=link;
      const now=Date.now();
      const kept=rows.map(a=>{
        if(machine)return {...a,sourceEpoch:epoch}; // linked route unchanged
        const firstSeen=previous.find(b=>b.id===a.id&&b.requestHash===a.requestHash)?.firstSeen??now;
        const [status]=JSON.parse(a.receipt);
        return {...a,sourceEpoch:epoch,firstSeen,approval:displayApproval(a.approval,status,a.id,firstSeen,now)};
      });
      const key=JSON.stringify(kept);
      // End receipts and card publication only follow a complete verified
      // sample. An equal recovery keeps all existing card/focus objects.
      for(const a of previous)if(!kept.some(b=>b.id===a.id))this.askEnded(a,ends.get(a.id)||(machine?"No longer waiting":UNKNOWN_END));
      for(const id of late)if(ends.get(id))this.updateAskEnd(id,ends.get(id),cx);
      if(key!==JSON.stringify(this.asks)){
        const added=kept.some(a=>{
          const old=previous.find(b=>b.id===a.id);
          return (!old||old.approval?.attention===false&&!old.stale&&!machine)&&!permissionActivity(a.approval,a.stale,machine);
        });
        this.asks=kept;
        this.cards.refreshPermissionFocus?.(kept);
        this.cards.keep(kept.map(a=>a.id));
        if(added)this.askAlert();
      }
      this.presentationRequests = presentation;
      return {ok:true,data:this.asks,contentKey:key};
    },({content,status,authority})=>{
      if(!current())return;
      if(authority||status)this.decisionRevision=(this.decisionRevision??0)+1;
      if(content||status)cx.notify();
    },{manual});
  }

  updateAskEnd(id,how,cx){
    this.loadAskEnds();
    if(!this.askEnds.some(e=>e.id===id&&!e.worker&&["No longer waiting",UNKNOWN_END].includes(e.how)))return;
    this.askEnds=this.askEnds.map(e=>e.id===id&&!e.worker&&["No longer waiting",UNKNOWN_END].includes(e.how)?{...e,how}:e);
    try{localStorage.setItem(`askends:${this.addr}`,JSON.stringify(this.askEnds));}catch{}
    cx.notify();
  }

  // A new ask: the agent waits on the person, as when it's blocked.
  askAlert() {
    // A thread's worker alerts from its own tab's chat or the Inbox, not twice.
    if (this.thread || this.companion) return;
    const mine = this.myPane();
    const looking = Boolean(mine) && focused()?.pane === mine && appWindow()?.active;
    const k = terminals().find((x) => x.address === this.addr);
    if (assistant(k) && !notifies(k, "need")) return;
    if (settings()?.sounds?.enabled !== false) playSound("blocked");
    if (looking) return;
    const tab = mine && panes().find((p) => p.pane === mine)?.tab;
    toast({ title: `${toastWho(k)} · Needs you`, body: this.asks.find(a=>!permissionActivity(a.approval,a.stale,this.machine))?.words.title ?? "", level: "alert",
      action: tab ? { name: "tab.select", args: { id: tab } } : undefined });
  }

  // An ask closed: its quiet line. Questions have theirs from the log already (log.js "ask").
  askEnded(ask, how) {
    this.loadAskEnds();
    if (ask.words.kind === "questions" || this.askEnds.some((e) => e.id === ask.id)) return;
    this.askEnds = [...this.askEnds, { id: ask.id, title: ask.words.title, how, at: askAt(ask.id), endedAt:Date.now() }].slice(-20);
    try { localStorage.setItem(`askends:${this.addr}`, JSON.stringify(this.askEnds)); } catch {}
  }

  // This agent's closed asks, from before a reload.
  loadAskEnds() {
    if (this.askEndsOf === this.addr) return;
    this.askEndsOf = this.addr;
    try { this.askEnds = (JSON.parse(localStorage.getItem(`askends:${this.addr}`) ?? "[]") ?? []).map(e => ({...e, title: approvalTitle(e.title)})); } catch { this.askEnds = []; }
  }

  decisionsReady(presentation = this.presentationState?.()) {
    return this.presentationVerified?.(presentation)!==false&&!(this.taskPanelHidden || this.presentationBlocked?.(presentation))&&!this.historyClosed&&!this.historical&&this.phase==="ready"&&!this.preparationError&&
      (this.chatRead?.phase==="ready"||this.logPending&&!this.path&&!this.chatRead?.good)&&!this.remoteUnavailable;
  }

  askDecisionCurrent(ask,worker,presentation = this.presentationState?.()) {
    if(!this.decisionsReady(presentation)||!ask?.req||(!this.machine&&approvalChecking(ask.approval)))return false;
    if(worker){
      const task=this.workerTasks().get(ask.terminal), state=inboxSnapshot(shared);
      const listed=state.rows.find(a=>a.id===ask.id&&a.terminal===ask.terminal);
      return !this.machine&&!ask.machine&&this.shownAsks.get(ask.id)===ask&&this.wasks?.includes(ask)&&
        !this.answeredAsks.has(ask.id)&&task?.ref===ask.ref&&ask.copiedScope===this.copiedAskScope()&&
        state.phase==="ready"&&ask.inboxRevision===state.revision&&!!listed&&!listed.hidden&&!listed.unverified&&
        requestIdentity(listed)===ask.inboxIdentity&&ask.taskBinding===copiedTaskBinding(task)&&
        taskMatchesRequest(listed,task,terminals().find(t=>t.address===ask.terminal))&&listed.receiptKey===ask.receiptKey&&
        JSON.stringify(listed.approval)===JSON.stringify(ask.approval);
    }
    return (presentation?.supported!==true || this.presentationRequests===presentation.token)&&this.askRead?.phase==="ready"&&this.askRead.scope===this.askScope()&&this.asks.includes(ask)&&
      ask.sourceAddress===this.addr&&ask.sourceEpoch===this.readEpoch&&(ask.machine??null)===(this.machine??null);
  }

  async verifyAskDecision(ask,worker,revision,approval,hash,inboxRevision=ask.inboxRevision) {
    const presentation=this.presentationState?.().token ?? null;
    const pendingLog=this.logPending&&!this.path&&!this.chatRead?.good,logLease=this.chatRead?.authority(),askLease=worker?null:this.askRead?.authority();
    const expected=worker?copiedTaskBinding(this.workerTasks().get(ask.terminal)):JSON.stringify(terminalStamp(this.t));
    const current=()=>this.presentationCurrent?.(presentation)!==false&&revision===this.decisionRevision&&(this.chatRead?.permits(logLease)||pendingLog&&this.logPending&&!this.path&&!this.chatRead?.good)&&
      (worker?inboxSnapshot(shared).revision===inboxRevision:this.askRead?.permits(askLease))&&this.askDecisionCurrent(ask,worker)&&requestHash(ask.req)===hash&&
      JSON.stringify(ask.approval)===approval&&expected===(worker?copiedTaskBinding(this.workerTasks().get(ask.terminal)):JSON.stringify(terminalStamp(this.t)));
    const refused=()=>{throw new Error("The request changed or is not verified. Refresh before deciding.");};
    if(!current())refused();
    const address=worker?ask.terminal:this.addr,machine=ask.machine??this.machine;
    if(machine&&this.taskView?.featureOwner)await checkedTaskCore(machine,this.taskView.featureOwner);
    if(!current())refused();
    const link=machine?await remoteConnection(hc,address):null;
    if(machine&&(!this.readLink||JSON.stringify(link)!==JSON.stringify(this.readLink)||JSON.stringify(link)!==JSON.stringify(this.askRead?.link)))refused();
    const result=await hc(["get",address,"--json"]);
    let terminal;
    try{terminal=JSON.parse(result.stdout);}catch{refused();}
    if(result.code!==0||terminal?.address!==address||terminal.state!=="live"||!terminal.foreground?.pid||!current())refused();
    if(worker){
      const task=this.workerTasks().get(address);
      if(!task?.key||!taskMatchesRequest(ask,task,terminal))refused();
    }else if(!this.t||JSON.stringify(terminalStamp(terminal))!==JSON.stringify(terminalStamp(this.t)))refused();
    const {rows}=await this.requestSample(address,machine,ask.id);
    if(machine&&this.taskView?.featureOwner)await checkedTaskCore(machine,this.taskView.featureOwner);
    const latest=await hc(["get",address,"--json"]);
    let live;
    try{live=JSON.parse(latest.stdout);}catch{refused();}
    if(latest.code!==0||live?.state!=="live"||JSON.stringify(terminalStamp(live))!==JSON.stringify(terminalStamp(terminal)))refused();
    if(machine&&JSON.stringify(link)!==JSON.stringify(await remoteConnection(hc,address)))refused();
    const sample=rows[0];
    if(!current()||rows.length!==1||sample.requestHash!==hash||JSON.stringify(sample.approval)!==approval||
        (worker?receiptKey(...JSON.parse(sample.receipt))!==ask.receiptKey:sample.receipt!==ask.receipt)||
        ask.words?.kind==="questions"&&(!ask.fileReceipt||JSON.stringify(sample.fileReceipt)!==JSON.stringify(ask.fileReceipt)))refused();
    return sample.fileReceipt;
  }

  startVerifiedPermission(ask,machine,action,cx,run,worker=false) {
    if(!this.askDecisionCurrent(ask,worker))return false;
    const revision=this.decisionRevision,approval=JSON.stringify(ask.approval),hash=requestHash(ask.req),inboxRevision=ask.inboxRevision;
    const origin=worker?null:this.myPane?.(),presentation=this.presentationState?.().token ?? null;
    return startNativePermission(ask,machine,action,cx,async workCx=>{
      try {
        await this.verifyAskDecision(ask,worker,revision,approval,hash,inboxRevision);
        if(this.presentationCurrent?.(presentation)===false||worker&&inboxSnapshot(shared).revision!==inboxRevision||revision!==this.decisionRevision||!this.askDecisionCurrent(ask,worker)||requestHash(ask.req)!==hash||JSON.stringify(ask.approval)!==approval)
          throw new Error("The request changed before dispatch.");
      } catch (error) {
        // This exact verification failed before the helper was invoked. A
        // fresh explicit cancel click is not a replay of a transport.
        if(action==='cancel-advice')return 'not-sent';
        throw error;
      }
      try { return await run(); }
      finally {
        if(!machine && workCx) {
          // Delivery may be uncertain; observe, never resend. Use the host
          // job context, not the expired click context.
          try{
            setShared(INBOX_REFRESH,{at:Date.now(),id:ask.id,origin});
            if(!worker&&!this.historyClosed&&ask.sourceAddress===this.addr&&ask.sourceEpoch===this.readEpoch)
              workCx.spawn(async cx=>{await this.readRequests(cx);});
          }catch{} // a lost presentation context cannot turn a receipt into a failure
        }
      }
    },this.askDir);
  }

  // The card's answer goes to the waiting hook; it prints it as Claude's decision.
  reply(ask, text, cx) {
    if (this.presentationBlocked?.()) return false;
    const presentation=this.presentationState?.().token ?? null;
    const where = howAnswered(ask, text, this.thread || this.t?.labels?.["herdr.task"] ? "in the task's chat" : "in its chat");
    if (ask.words.kind === "permission" && ask.req) {
      if (!this.asks.includes(ask)) return false;
      return this.submitPermission(ask,text,where,cx,false);
    }
    if(ask.words.kind==="questions")return this.submitHumanQuestion(ask,text,where,cx,false);
    this.asks = this.asks.filter((a) => a !== ask);
    const how = howAnswered(ask, text, "in the chat");
    if (how) this.askEnded(ask, how);
    cx.notify();
    cx.spawn(async () => { if(this.presentationCurrent?.(presentation)===false)return; return ask.machine ? answerRemote(ask.machine, ask.id, text, where, ask.req) : answerAsk(this.askDir, ask.id, text, where, ask.req); });
    return true;
  }

  humanQuestionKey(ask) {
    return JSON.stringify([ask.id,ask.requestHash??requestHash(ask.req),ask.fileReceipt,ask.sourceEpoch,ask.inboxIdentity]);
  }

  submitHumanQuestion(ask,text,how,cx,worker){
    if(!this.askDecisionCurrent(ask,worker)||ask.words.kind!=="questions"||ask.words.terminalOnly&&text)return false;
    const hash=requestHash(ask.req),revision=this.decisionRevision,approval=JSON.stringify(ask.approval);
    const key=this.humanQuestionKey(ask);
    this.questionAnswers??=new Set();
    if(this.questionAnswers.has(key))return false;
    this.questionAnswers.add(key);
    cx.notify();
    const address=this.addr,epoch=this.readEpoch,presentation=this.presentationState?.().token??null;
    const machine=ask.machine??this.machine;
    cx.spawn(async workCx=>{
      try{
        const receipt=await this.verifyAskDecision(ask,worker,revision,approval,hash,ask.inboxRevision);
        if(this.presentationCurrent?.(presentation)===false||revision!==this.decisionRevision||!this.askDecisionCurrent(ask,worker))throw new Error("The question changed. Refresh first.");
        if(machine)await answerRemote(machine,ask.id,text,how,ask.req,receipt);
        else await answerAsk(this.askDir,ask.id,text,how,ask.req,receipt);
        if(this.addr===address&&this.readEpoch===epoch&&!this.historyClosed){
          if(!text){if(worker)this.workerCards.host.toTerminal(ask);else this.toTerminal();}
          else if(text===chatAbout()){if(worker)this.workerCards.host.chatAbout(ask);else this.box.focus();}
        }
      }catch(error){toast({title:"Question",body:String(error?.message??"The question could not be sent."),level:"alert"});}
      finally{
        try{
          setShared(INBOX_REFRESH,{at:Date.now(),id:ask.id,origin:this.myPane?.()});
          if(!worker&&!this.historyClosed&&this.addr===address&&this.readEpoch===epoch)await this.readRequests(workCx);
        }catch{}
        this.questionAnswers.delete(key);
        workCx.notify();
      }
    });
    return true;
  }

  // The exclusive claim remains the authority. Do not remove the card or
  // manufacture a quiet outcome when delivery throws. Readers close it on
  // authoritative disappearance/answer, independently of the transport.
  submitPermission(ask,text,how,cx,worker) {
    const action = !text ? 'terminal' : how?.startsWith('Dismissed') ? 'dismiss' : how?.startsWith('Allowed') ? 'allow' : 'deny';
    const address = this.addr, epoch = this.readEpoch, machine = ask.machine ?? this.machine;
    const hash = ask.requestHash ?? requestHash(ask.req), revision=this.decisionRevision;
    return this.startVerifiedPermission(ask,machine,action,cx,async () => {
      if (machine) {
        if(this.taskView?.featureOwner){
          await checkedTaskCore(machine,this.taskView.featureOwner);
          if(this.addr!==address||this.readEpoch!==epoch||this.historyClosed||revision!==this.decisionRevision||!this.askDecisionCurrent(ask,worker))throw new Error("The worker conversation changed. Refresh the original request.");
        }
        await answerRemote(machine,ask.id,text,how,ask.req);
      }
      else await answerAsk(this.askDir,ask.id,text,action==='terminal'?TERMINAL_END:how,ask.req);
      if (action === 'terminal' && this.addr === address && this.readEpoch === epoch && !this.historyClosed &&
          !(worker ? [...this.shownAsks.values()] : this.asks).some(a=>a.id===ask.id && (a.requestHash??requestHash(a.req))!==hash)) {
        if (worker) this.workerCards.host.toTerminal(ask); else this.toTerminal();
      }
      return 'delivered';
    },worker);
  }

  // ---- a task worker's asks (an Assistant's chat) ---------------------------------------------
  // The person's decision (DECISIONS, Tasks: "Answer from the Assistant's chat"): while a task's
  // worker asks (a permission, questions, a plan), its own card shows in the Assistant's chat
  // too, answerable there. The card sits in the timeline just under the task's needs-you line
  // (timelineCards()), headed by its task. One card per task (its oldest ask).
  // The Tasks panel's engine (inbox.js, run by the tab bar) keeps the hook asking for every
  // worker not on screen and lists the waiting requests: shared "inbox.asks" = [{ id, terminal }].
  // The answer goes as the worker's own chat sends it (answerAsk()); every copy then closes
  // with a quiet line saying how. Typing in the box still goes to the Assistant only.

  // This space's tasks by their agents' addresses.
  workerTasks() {
    const space = this.assistant(), out = new Map();
    if (!space || this.machine) return out;
    for (const x of this.spaceTasks ?? []) {
      if ((x.space ?? x.queue?.space) !== space || !x.ref || (x.feature ?? null) !== (this.feature ?? null) || x.featureOwner) continue;
      for (const a of x.live ?? []) if (a.address && !out.has(a.address)) out.set(a.address, x);
    }
    return out;
  }

  copiedAskScope() {
    return JSON.stringify([this.addr,this.readEpoch,this.assistant(),this.feature??null,this.machine??null]);
  }

  // The Inbox publishes verified open rows AND a bounded exact close journal.
  // Terminal visibility and task/source replacement are presentation changes,
  // not evidence of a decision or a closed request.
  workerAsks(cx) {
    if(this.machine||this.historical)return [];
    const by=this.workerTasks(),scope=this.copiedAskScope(),state=inboxSnapshot(shared),all=terminals();
    const ownerOf=address=>all.find(t=>t.address===address);
    const listed=state.rows.filter(a=>taskMatchesRequest(a,by.get(a.terminal),ownerOf(a.terminal)));
    const ids=new Set(listed.map(a=>a.id));
    const sameTask=a=>a.taskBinding===copiedTaskBinding(by.get(a.terminal))||(this.spaceTasks??[]).some(t=>copiedTaskBinding(t)===a.taskBinding);
    const valid=(a,row)=>a.copiedScope===scope&&a.inboxIdentity===requestIdentity(row)&&sameTask(a);
    let changed=false;
    for(const [id,a] of this.shownAsks) {
      const row=state.rows.find(b=>b.id===id), terminal=ownerOf(a.terminal);
      const available=!!row&&taskMatchesRequest(row,by.get(a.terminal),terminal);
      // Missing owner data is unavailable, not a close. A *known* different
      // owner, or a changed task/view scope, must not inherit this card.
      if(row&&valid(a,row)&&(available||!requestOwner(terminal))) {
        // An equal recovery does not replace the request or its focus.
        a.approval=row.approval; a.receiptKey=row.receiptKey; a.inboxRevision=state.revision;
        a.stale=state.phase!=="ready"||row.unverified||!available; a.hidden=row.hidden;ids.add(id);
        continue;
      }
      const close=state.phase==="ready"&&state.closed.find(e=>requestIdentity(e)===a.inboxIdentity);
      if(close&&a.copiedScope===scope&&!a.answered&&sameTask(a))
        this.workerAskEnded(a,close.how,close.endedAt);
      this.shownAsks.delete(id);this.answeredAsks.delete(id);changed=true;
    }
    // Repair only the unknown line for a previously observed exact copied
    // request. The close time, creation time and original task stay put.
    if(state.phase==="ready"&&state.closed.length) {
      this.loadAskEnds();
      const next=this.askEnds.map(e=>{
        if(!e.worker||!pendingEnd(e)||Date.now()-e.endedAt>=END_WINDOW)return e;
        const close=state.closed.find(c=>requestIdentity(c)===e.inboxIdentity&&c.endedAt===e.endedAt);
        return close&&close.how!==e.how&&close.how!==UNKNOWN_END?{...e,how:close.how}:e;
      });
      if(next.some((e,i)=>e!==this.askEnds[i])){this.askEnds=next;try{localStorage.setItem(`askends:${this.addr}`,JSON.stringify(next));}catch{}}
    }
    const unread=state.phase==="ready"?listed.filter(a=>!a.unverified&&!a.hidden&&!this.shownAsks.has(a.id)&&!this.readingAsks.has(a.id)):[];
    if(changed||unread.length) {
      for(const a of unread)this.readingAsks.add(a.id);
      this.workerCards.keep([...this.shownAsks.keys(),...unread.map(a=>a.id)]);
    }
    if(unread.length)cx.timer.after(0,cx=>cx.spawn(async cx=>{
      let retry=false;
      for(const a of unread) {
        const task=by.get(a.terminal),binding=copiedTaskBinding(task);
        let req;
        try{req=JSON.parse(await readTextFile(`${this.askDir}/req/${a.id}.json`));}catch{}
        this.readingAsks.delete(a.id);
        const latest=inboxSnapshot(shared),row=latest.rows.find(b=>requestIdentity(b)===requestIdentity(a));
        const nowTask=this.workerTasks().get(a.terminal);
        if(!req||requestHash(req)!==a.requestHash){retry=true;continue;}
        if(!row||latest.phase!=="ready"||row.hidden||row.unverified||
            this.historyClosed||scope!==this.copiedAskScope()||binding!==copiedTaskBinding(nowTask)||
            !taskMatchesRequest(row,nowTask,terminals().find(t=>t.address===a.terminal)))continue;
        this.shownAsks.set(a.id,{id:a.id,terminal:a.terminal,owner:a.owner,req,requestHash:a.requestHash,words:words(req),approval:row.approval,
          receiptKey:row.receiptKey,fileReceipt:row.fileReceipt,inboxIdentity:requestIdentity(row),inboxRevision:latest.revision,copiedScope:scope,taskBinding:binding,
          ref:task.ref,title:task.title,at:askAt(a.id)});
      }
      this.workerCards.refreshPermissionFocus?.([...this.shownAsks.values()]);
      if(retry)cx.timer.after(500,cx=>cx.notify());else cx.notify();
    }));
    const order=this.taskOrder??[];
    const rank=a=>{const i=order.indexOf(a.ref);return i<0?order.length:i;};
    const out=[];
    for(const a of [...this.shownAsks.values()].sort((a,b)=>rank(a)-rank(b)||(a.id<b.id?-1:1))) {
      if(ids.has(a.id)&&!a.hidden&&!this.answeredAsks.has(a.id)&&!out.some(b=>b.taskBinding===a.taskBinding))out.push(a);
    }
    // A worker asking for a secret: unchanged, separate masked cards.
    for(const [address,x] of by)for(const secret of this.secretCards.items(address))
      if(!out.some(b=>b.ref===x.ref))out.push({id:`secret:${address}:${secret.name}`,terminal:address,ref:x.ref,title:x.title,words:{kind:"secret",title:`Secret: ${secret.name}`},secret});
    return out;
  }

  // Answered on its card here: the same delivery as the worker's own chat (answerAsk()).
  replyWorker(ask, text, cx) {
    if(this.machine||ask.machine||!this.askDecisionCurrent(ask,true))return false; // stale or copied remote cards never deliver
    const where = howAnswered(ask, text, "in the Assistant's chat");
    if (ask.words.kind === "permission" && ask.req) {
      if (this.shownAsks.get(ask.id) !== ask || !this.wasks?.includes(ask)) return false;
      return this.submitPermission(ask,text,where,cx,true);
    }
    if(ask.words.kind==="questions")return this.submitHumanQuestion(ask,text,where,cx,true);
    this.answeredAsks.add(ask.id);
    ask.answered = true;
    const how = howAnswered(ask, text, "here");
    if (how) {
      let picked = "";
      try { picked = Object.values(JSON.parse(text).hookSpecificOutput?.decision?.updatedInput?.answers ?? {}).join("; "); } catch {}
      this.workerAskEnded(ask, picked ? `${how}: ${picked}` : how);
    }
    cx.notify();
    const presentation=this.presentationState?.().token ?? null;
    cx.spawn(async () => { if(this.presentationCurrent?.(presentation)!==false)return answerAsk(this.askDir, ask.id, text, where, ask.req); });
    return true;
  }

  // A worker's ask closed: its quiet line here, with its task.
  workerAskEnded(ask, how, endedAt=Date.now()) {
    this.loadAskEnds();
    if (this.askEnds.some(e=>e.id===ask.id)) return;
    this.askEnds = [...this.askEnds, { id:ask.id, title:`${ask.ref} · ${ask.words.title}`, how, at:this.afterNews(ask.ref,askAt(ask.id)), endedAt,
      worker:true,inboxIdentity:ask.inboxIdentity }].slice(-20);
    try { localStorage.setItem(`askends:${this.addr}`, JSON.stringify(this.askEnds)); } catch {}
  }

  // A secret ask kept or declined on its card here: its quiet line, at the card's moment.
  secretEnded(ask, how) {
    this.loadAskEnds();
    const id = `secret:${ask.address}:${ask.name}:${Date.now()}`;
    const ref = this.workerTasks().get(ask.address)?.ref;
    const at = ref ? this.afterNews(ref, this.seenAt(`s:${ask.address}|${ask.name}`)) : this.seenAt(`s:${ask.address}|${ask.name}`);
    this.askEnds = [...this.askEnds, { id, title: `${ref ? `${ref} · ` : ""}Secret: ${ask.name}`, how, at }].slice(-20);
    try { localStorage.setItem(`askends:${this.addr}`, JSON.stringify(this.askEnds)); } catch {}
  }

  // When a chat first saw something with no time of its own (a secret ask): shared by every
  // chat (shared "chat.cardseen"), so a task's chat opened later puts its card where it
  // appeared too. New ones go out after this render (render()).
  seenAt(key) {
    const known = shared("chat.cardseen")?.[key] ?? this.seenNew?.[key];
    if (known) return known;
    this.seenNew = { ...(this.seenNew ?? {}), [key]: Date.now() };
    return this.seenNew[key];
  }

  // A worker's card in the Assistant's chat goes just under its task's needs-you line (the news
  // can come a little after the ask): the moment of that line, when there is one near `at`.
  afterNews(ref, at) {
    const near = (this.needsAt?.get(ref) ?? []).filter((n) => n >= at - 300000 && n <= at + 1800000);
    return near.length ? Math.max(at, Math.max(...near) + 1) : at;
  }

  // The cards waiting in this chat, each with its moment: this agent's own (an ask, a secret,
  // its start screen) and, in an Assistant's chat, its tasks' workers'. Each:
  // { id, at, strips, owner (its AskCards, for keys), ask, question (a questions card) }.
  askTimelineCard(ask, owner, at, opts, task = null) {
    const permission = ask.words.kind === "permission"
      ? permissionBinding(ask, owner, ask.terminal ?? this.addr, ask.machine ?? this.machine, task) : undefined;
    const parts = ask.stale&&owner===this.workerCards&&!permission ? [
      {key:"head",kind:"head",who:opts.who,neutral:true,links:[]},
      {key:"title",kind:"title",text:ask.words.title},
      {key:"status",kind:"status",text:"Request unavailable · refresh",attention:false}
    ] : owner.strips(ask,{...opts,stale:owner===this.cards&&["stale","error"].includes(this.askRead?.phase)});
    return {id: `card:${ask.id}`, at, owner, ask, question: ask.words.kind === "questions", permission,
      strips: permission ? permissionLayout(parts, this.width, this.column()) : parts};
  }

  *timelinePlan() {
    const out = [];
    if (this.historical) return out; // no live cards for a recorded worker address
    for (const a of this.asks) { yield;out.push(this.askTimelineCard(a, this.cards, askAt(a.id), {who: this.cli()})); }
    const cq = this.codexCard();
    if (cq) out.push({ id: `card:${cq.id}`, at: cq.at, strips: this.codexCards.strips(cq, { who: "Codex" }), owner: this.codexCards, ask: cq, question: true });
    for (const ask of this.asyncAsks ?? []) { yield; out.push(this.asyncCodexCard(ask)); }
    for (const a of this.sasks ?? []) {
      yield;
      if (!a.kept) out.push({ id: `card:s:${a.name}`, at: this.seenAt(`s:${a.address}|${a.name}`), strips: this.secretCards.strips(a, { who: this.cli() }) });
    }
    const own = this.addr && openCard(this.addr);
    if (own) out.push({ id: `card:${own.id}`, at: own.opened, strips: screenStrips(own, { who: this.cli(),
      busy: this.screenBusy.has(own.id), error: this.screenErr.get(own.id),
      press: (i, cx) => this.pressScreen(own, i, cx), toTerminal: () => this.toTerminal() }) });
    // A worker's: headed by its task, with its chat a quiet link at the right.
    if(this.nativeFeatureBinding && this.remoteTaskError) out.push({id:"feature-task-unavailable",at:this.seenAt("feature-task-unavailable"),strips:[
      {key:"head",kind:"head",who:"Feature tasks",links:[]},
      {key:"notice",kind:"text",tone:"muted",text:"Worker decisions unavailable. The owner task list could not be verified."}
    ]});
    if (this.machine && this.featureTaskOwner && !this.remoteUnavailable) {
      const scope = {kind:"feature",machine:this.machine,space:this.assistant(),feature:this.feature,featureOwner:this.featureTaskOwner};
      for (const {task:x,terminal} of remoteWorkerWaits(this.spaceTasks,scope)) {
        yield;
        const id = JSON.stringify([this.machine,x.folder,x.key,terminal]);
        const [slug,number] = x.key.split("#");
        out.push({id:`worker-unavailable:${id}`,at:this.afterNews(x.ref,this.seenAt(id)),strips:[
          {key:"head",kind:"head",who:x.ref,links:terminal?[linkCtl(`worker-drill-${id}`,"Open worker",()=>openWorkerView({
            terminal,task:x.ref,folder:x.folder,machine:scope.machine,key:{machine:scope.machine,folder:x.folder,slug,id:Number(number)},
            space:x.space,feature:x.feature,featureOwner:x.featureOwner,exactWorker:true
          },{mode:"terminal"}))]:[]},
          {key:"notice",kind:"text",tone:"muted",text:terminal?"Decision unavailable here. Open the worker’s own terminal on its machine.":"Decision unavailable here. The exact waiting worker could not be identified."}
        ]});
      }
    }
    const by = this.workerTasks();
    const open = (id, ref, title, terminal) => [linkCtl(`wask-open-${id}`, "Open chat", () => openTaskThread(terminal, ref, title, "chat"))];
    for (const a of this.wasks ?? []) {
      yield;
      if (a.secret) {
        if (!a.secret.kept) out.push({ id: `card:${a.id}`, at: this.afterNews(a.ref, this.seenAt(`s:${a.secret.address}|${a.secret.name}`)),
          strips: this.secretCards.strips(a.secret, { who: a.ref, links: open(a.id, a.ref, a.title, a.terminal) }) });
      } else out.push(this.askTimelineCard(a, this.workerCards, this.afterNews(a.ref, askAt(a.id)),
        { who: a.ref, links: open(a.id, a.ref, a.title, a.terminal), terminal: false, chatHint: "Or write to it in its own chat." }, by.get(a.terminal)));
    }
    for (const [addr, x] of by) {
      yield;
      // Its secret asks' moments, noted even while a question of its hides them (seenAt()).
      for (const s of this.secretCards.items(addr)) if (!s.kept) this.seenAt(`s:${s.address}|${s.name}`);
      const card = openCard(addr);
      if (card) out.push({ id: `card:${card.id}`, at: this.afterNews(x.ref, card.opened), strips: screenStrips(card, { who: x.ref, links: open(card.id, x.ref, x.title, addr),
        busy: this.screenBusy.has(card.id), error: this.screenErr.get(card.id), press: (i, cx) => this.pressScreen(card, i, cx) }) });
    }
    return out;
  }

  // Accept on a Ready task's news line: the Tasks panel's command (herdr-task accept: merges
  // first when there's something to merge, else done).
  acceptTask(x, _cx) {
    if(x.task?.folderCollision)return;
    const [slug, id] = String(x.task?.key ?? "").split("#");
    const machine = this.machine ?? null;
    return openWorkerView({ task: x.ref, folder: x.folder, machine, space: x.task?.space, feature: x.task?.feature, featureOwner: x.task?.featureOwner,
      key: slug && id ? { machine, folder: x.folder, slug, id: Number(id) } : null },
      { review: view => openOverlay({ mod: "accept-card", kind: "dialog", modal: true, width: 640, height: 640,
        props: { ref: view.task, folder: view.key.folder, machine: view.key.machine, title: view.title, featureOwner:view.featureOwner, key:`${view.key.slug}#${view.key.id}`, feature:view.feature,space:view.space } }) });
  }


  // The agent's status. Parked behind this chat it isn't in agents(); the core's word then.
  status() {
    if (this.historical) return null;
    const a = agents().find((x) => x.address === this.addr);
    if (a) return a.status;
    const k = terminals().find((x) => x.address === this.addr);
    return ["working", "blocked", "done", "idle"].includes(k?.status) ? k.status : null;
  }

  // This chat's agent: hc get's record (locate()) with the live status and turn.
  ownTerminal() {
    if (this.historical) return null;
    const live = terminals().find((x) => x.address === this.addr);
    if (!this.t || this.t.address !== this.addr) return live ?? null;
    return live ? { ...this.t, status: live.status, turn: live.turn, state: live.state } : this.t;
  }

  log(args) {
    if(this.savedHistory)return historicalLog(this.savedHistory,LOG,args);
    return exec("sh", ["-c", LOG, "log", ...args], { on: this.machine });
  }

  // ---- start screens and lost sessions ------------------------------------------------------

  // A new start-screen card: the agent waits on the person, as when it asks. A task's worker
  // alerts from its Assistant's chat (which put the card up), named by its task.
  screenAlert(card) {
    const k = terminals().find((x) => x.address === card.addr);
    const task = this.workerTasks().get(card.addr);
    if (card.addr === this.addr && assistant(k) && !notifies(k, "need")) return;
    if (settings()?.sounds?.enabled !== false) playSound("blocked");
    const mine = this.myPane();
    if (Boolean(mine) && focused()?.pane === mine && appWindow()?.active) return;
    const tab = mine && panes().find((p) => p.pane === mine)?.tab;
    toast({ title: `${task?.ref ?? toastWho(k)} · Needs you`, body: `${card.cli} is waiting on its start screen.`, level: "alert",
      action: tab ? { name: "tab.select", args: { id: tab } } : undefined });
  }

  // A press on a start screen's choice (its card here or in the Assistant's chat).
  // Codex's open question (its log's ask with its questions) while it waits on its screen, as
  // an AskUserQuestion request for the question card; the same object while it stays open, so
  // the card keeps its picks.
  codexCard() {
    if (this.kind !== "codex" || this.status() !== "blocked") return null;
    const x = this.conv?.items?.findLast(i => i.kind === "ask" && !i.async);
    if (!x || x.closed || !x.questions?.length) return null;
    if (this.codexAsk?.item === x) return this.codexAsk;
    const req = { tool_name: "AskUserQuestion", tool_input: { questions: x.questions.map((q) => ({ question: q.text, header: q.header, multiSelect: false, options: q.choices })) } };
    this.codexAsk = { id: `cq-${x.id}`, at: x.at ?? Date.now(), item: x, req, words: words(req) };
    return this.codexAsk;
  }

  asyncQuestionRows() {
    if (this.machine || this.historical || !this.addr) return [];
    const by = this.workerTasks();
    return (this.asyncQuestionSnapshot?.rows ?? []).filter(row => this.asyncQuestionInScope(row,by));
  }

  asyncQuestionInScope(row, by = this.workerTasks()) {
    if (this.machine || this.historical || !this.addr) return false;
    if (row.address === this.addr) return this.kind === "codex";
    const task = by.get(row.address);
    return row.owner === this.addr && !!task && !!row.task && row.task.ref === task.ref &&
      (row.task.space ?? null) === (task.space ?? task.queue?.space ?? null) &&
      (row.task.feature ?? null) === (task.feature ?? null);
  }

  asyncQuestionBinding(row) {
    return JSON.stringify([row.id,row.address,row.questionItemId,row.questionRevision,row.question,row.task,row.owner]);
  }

  asyncCodexAsks() {
    const scope = this.copiedAskScope(), asks = [], keep = [];
    for (const row of this.asyncQuestionRows()) {
      if (["answered","dismissed"].includes(row.state)) continue;
      let ask = this.asyncQuestionCache.get(row.id);
      const binding = this.asyncQuestionBinding(row);
      if (!ask || ask.binding !== binding || ask.scope !== scope) {
        if (ask) this.asyncCards.drop(ask);
        const req = {tool_name:"AskUserQuestion",tool_input:{questions:[{
          question:row.question.text,header:row.question.header,multiSelect:false,options:row.question.choices ?? []
        }]}};
        ask = {id:`ca-${row.id}`,questionId:row.id,at:row.at,terminal:row.address,
          req,words:words(req),binding,scope};
        this.asyncQuestionCache.set(row.id,ask);
      }
      ask.row = row;
      keep.push(ask.id); asks.push(ask);
    }
    // A reader can briefly stop publishing a source while its next receipt
    // is verified. Absence is unavailable, not an answer or dismissal: retain
    // the draft in the unchanged task scope, but asyncQuestionCurrent fences it.
    const present = new Set((this.asyncQuestionSnapshot?.rows ?? []).map(row=>row.id));
    const by = this.workerTasks();
    for (const [id,ask] of this.asyncQuestionCache) {
      if (!present.has(id) && ask.scope === scope && this.asyncQuestionInScope(ask.row,by)) {
        keep.push(ask.id); asks.push(ask);
      }
    }
    this.asyncCards.keep(keep);
    for (const [id,ask] of this.asyncQuestionCache) if (!keep.includes(ask.id)) {
      this.asyncQuestionCache.delete(id); this.asyncQuestionErrors.delete(id);
    }
    return asks;
  }

  asyncQuestionCurrent(ask, actionable = true) {
    if (this.chatClosed || this.historyClosed || this.swapping || this.taskPanelHidden || this.presentationBlocked?.() || this.presentationVerified?.() === false ||
        ask.scope !== this.copiedAskScope() || this.asyncQuestionCache.get(ask.questionId) !== ask) return false;
    const row = this.asyncQuestionRows().find(row => row.id === ask.questionId);
    if (!row || this.asyncQuestionBinding(row) !== ask.binding) return false;
    return !actionable || this.asyncQuestionSnapshot.ready && Date.now() - (this.asyncQuestionRefreshedAt ?? 0) < 6500 &&
      row.state === "open" && typeof row.questionRevision==="string" && !this.asyncQuestionBusy.has(row.id);
  }

  async refreshAsyncCodex(cx) {
    if (this.asyncQuestionRefreshing) return;
    this.asyncQuestionRefreshing = true;
    const scope = this.copiedAskScope();
    try {
      await this.codexQuestions.refresh(cx,this.addr);
      if (this.historyClosed || this.copiedAskScope() !== scope) return;
      const snapshot = this.codexQuestions.snapshot();
      this.asyncQuestionRefreshedAt = Date.now();
      const stamp = JSON.stringify(snapshot);
      if (stamp !== this.asyncQuestionStamp) {
        this.asyncQuestionSnapshot = snapshot; this.asyncQuestionStamp = stamp;
        this.asyncQuestionVersion = (this.asyncQuestionVersion ?? 0) + 1;
        cx.notify();
      }
    } catch {
      if (!this.historyClosed && this.copiedAskScope() === scope && this.asyncQuestionSnapshot.ready) {
        this.asyncQuestionSnapshot = {...this.asyncQuestionSnapshot,ready:false};
        this.asyncQuestionStamp = null;
        this.asyncQuestionVersion = (this.asyncQuestionVersion ?? 0) + 1;
        cx.notify();
      }
    } finally { this.asyncQuestionRefreshing = false; }
  }

  navigateAsyncCodex(ask, mode) {
    if (!this.asyncQuestionCurrent(ask,false)) return;
    // Navigation never sends an answer or dismisses the question. Owner
    // Chat about this always targets the original asking worker.
    if (ask.terminal === this.addr) {
      if (mode === "terminal") this.toTerminal(); else this.box.focus();
    } else openTaskThread(ask.terminal,ask.row.task.ref,ask.row.task.title,mode);
  }

  answerAsyncCodex(ask, text, cx) {
    let decision;
    try { decision = JSON.parse(text).hookSpecificOutput?.decision; } catch { return; }
    if (!decision || !this.asyncQuestionCurrent(ask)) return;
    const answer = decision.updatedInput?.answers?.[ask.row.question.text];
    const dismiss = !decision.updatedInput?.answers;
    if (!dismiss && (typeof answer !== "string" || !answer.trim())) return;
    const id = ask.questionId, presentation = this.presentationState?.().token ?? null;
    this.asyncQuestionBusy.add(id); this.asyncQuestionErrors.delete(id);
    this.asyncQuestionVersion = (this.asyncQuestionVersion ?? 0) + 1;
    cx.notify();
    cx.spawn(async cx => {
      try {
        if (this.presentationCurrent?.(presentation) === false || !this.asyncQuestionCurrent(ask,false)) return;
        if (dismiss) await this.codexQuestions.dismiss(id,cx,ask.row.questionRevision);
        else await this.codexQuestions.answer(id,answer,cx,ask.row.questionRevision);
        if (!this.historyClosed && this.copiedAskScope() === ask.scope) {
          // A concurrent refresh may still be in flight. Publish the action's
          // authoritative client snapshot before dropping the local send guard.
          this.asyncQuestionSnapshot = this.codexQuestions.snapshot();
          this.asyncQuestionStamp = JSON.stringify(this.asyncQuestionSnapshot);
        }
      } catch (error) {
        if (!this.historyClosed) this.asyncQuestionErrors.set(id,String(error?.message ?? "Reply could not be sent. Refresh before trying again."));
      } finally {
        this.asyncQuestionBusy.delete(id);
        this.asyncQuestionVersion = (this.asyncQuestionVersion ?? 0) + 1;
        await this.refreshAsyncCodex(cx);
        if (!this.historyClosed) cx.notify();
      }
    });
  }

  asyncCodexCard(ask) {
    const row = ask.row, ready = this.asyncQuestionCurrent(ask);
    const busy = this.asyncQuestionBusy.has(row.id) || row.state === "sending";
    let parts;
    if (ready) {
      parts = this.asyncCards.strips(ask,{who:row.task?.ref ?? "Codex",chatHint:"Open the asking agent’s Chat."});
    } else {
      const status = busy ? "Sending reply…" : !this.asyncQuestionCurrent(ask,false) ? "Questions unavailable · refresh" : row.state === "sent" ? "Reply sent · awaiting Codex" :
        row.state === "uncertain" ? "Reply delivery uncertain · check the original terminal before replying again" : "Questions unavailable · refresh";
      parts = [
        {key:"head",kind:"head",who:row.task?.ref ?? "Codex",neutral:true,links:this.asyncQuestionCurrent(ask,false) ? [
          linkCtl(`async-terminal-${row.id}`,"Open terminal",()=>this.navigateAsyncCodex(ask,"terminal"))] : []},
        {key:"title",kind:"title",text:row.question.text},
        {key:"status",kind:"status",text:status,attention:false}
      ];
    }
    const error = this.asyncQuestionErrors.get(row.id) ?? row.error;
    if (error) parts.push({key:"error",kind:"text",tone:"muted",text:error});
    return {id:`card:${ask.id}`,at:ask.at,owner:this.asyncCards,ask,question:true,strips:parts};
  }

  // The card's answer (as a hook's would be: core/asks.js answers() or a refusal) pressed on
  // Codex's screen, only while it shows these questions: picks and Other words (codexSteps),
  // Dismiss and "Chat about this" are Esc, "Answer in terminal" presses nothing.
  answerCodex(ask, text, cx) {
    let d = null;
    try { d = JSON.parse(text).hookSpecificOutput?.decision; } catch {}
    if (!d || this.codexAnswerBusy || this.presentationVerified?.()===false) return;
    const presentation=this.presentationState?.().token ?? null;
    const qs = ask.item.questions, map = d.updatedInput?.answers;
    const address = this.addr;
    // Append replay forks open question objects. Bind to their stable exact
    // payload and recording/agent lifetime, never the mutable object's address.
    const owner = () => JSON.stringify([this.addr, this.machine, this.kind, this.path,
      this.logIdentity, this.logOwnerStamp, this.readEpoch, terminalStamp(this.t)]);
    const expectedOwner = owner(), question = JSON.stringify([ask.item.id, ask.item.text, qs]);
    const current = () => {
      const item = this.codexCard()?.item;
      return this.presentationCurrent?.(presentation)!==false && !this.historyClosed && !this.swapping && owner() === expectedOwner && item && !item.closed &&
        JSON.stringify([item.id, item.text, item.questions]) === question;
    };
    const claim=JSON.stringify([expectedOwner,question]);
    if (!this.t?.created_ms || !this.t?.pid || !this.t?.foreground?.pid || !current()||this.codexAnsweredQuestion===claim) return;
    const ticket = {};
    this.codexAnswerBusy = ticket;
    cx.notify();
    cx.spawn(async (cx) => {
      const failed = (body) => toast({ title: "Codex", body, level: "alert" });
      try {
        const io = this.sendIo(cx);
        const screen = await io.hc(["read", address]).catch(() => null);
        if (!current()) return;
        if (!screen || screen.code !== 0) { failed("Its terminal can't be read: answer it there."); return; }
        if (!codexOnScreen(screen.stdout, qs)) { failed("Its screen shows something else now: answer it in the terminal."); return; }
        const steps = map ? codexSteps(qs, qs.map((q) => map[q.text] ?? "")) : [{ keys: ["esc"] }];
        if (!steps) { failed("Answer every question first."); return; }
        if (this.machine && steps.some(st => st.paste !== undefined)) { failed("Free text cannot be safely pasted into a blocked remote agent. Answer it in Terminal."); return; }
        for (const st of steps) {
          if (!current()) return;
          this.codexAnsweredQuestion=claim;
          const r = await io.hc(st.paste !== undefined ? ["send", "--force", address, st.paste] : ["keys", address, ...st.keys]).catch(() => null);
          if (!r || r.code !== 0) { failed("It didn't go through: answer it in the terminal."); return; }
          await cx.sleep(150);
        }
      } catch {
        if (current()) failed("Its question could not be sent: answer it in the terminal.");
      } finally {
        if (this.codexAnswerBusy === ticket) this.codexAnswerBusy = null;
        cx.notify();
      }
    });
  }

  pressScreen(card, i, cx) {
    if(this.presentationBlocked?.())return;
    if (this.screenBusy.has(card.id)) return;
    const presentation=this.presentationState?.().token ?? null;
    this.historyRevision=(this.historyRevision??0)+1;
    this.screenBusy.add(card.id);
    this.screenErr.delete(card.id);
    cx.notify();
    cx.spawn(async (cx) => {
      const screen = presentation == null ? this.screens : Object.assign(Object.create(this.screens), {
        io: {...this.screens.io, hc: args => this.presentationCurrent(presentation)
          ? this.screens.io.hc(args) : Promise.resolve({code:1,stdout:"",stderr:"Chat view changed."})},
      });
      const err = await screen.press(card, i).catch((e) => String(e?.message ?? e));
      this.historyRevision=(this.historyRevision??0)+1;
      this.screenBusy.delete(card.id);
      if (err) this.screenErr.set(card.id, err);
      cx.notify();
    });
  }

  // A worker that may have ended at its shell after a resume (its CLI no longer runs there):
  // looked at once.
  lostCandidate(k) {
    return Boolean(k) && k.state === "live" && !cliOf(k) && !k.status && !this.lostTried.has(k.address);
  }

  // Did the agent at `addr` stop because the session it resumed is gone ("No conversation
  // found")? Then a new one starts by itself. Looked at once per agent.
  async checkLost(addr, cx, t = null) {
    if (this.presentationBlocked?.() || this.alternatePresentation || this.companion || addr.includes("/")) return false; // remote recovery is explicit and exact
    const presentation=this.presentationState?.().token ?? null,owner=this.addr,epoch=this.readEpoch;
    const current=()=>this.presentationCurrent?.(presentation)!==false&&!this.historyClosed&&this.addr===owner&&this.readEpoch===epoch;
    const abandon=()=>{this.lostTried.delete(addr);return false;};
    if (this.lostTried.has(addr)) return false;
    this.lostTried.add(addr);
    if (!t) { try { t = JSON.parse((await hc(["get", addr, "--json"])).stdout || "null"); } catch {} }
    if(!current())return abandon();
    const kind = cliOf({ agent: (t?.argv ?? []).map((a) => String(a).split("/").pop()).find((a) => /^(claude|codex)$/.test(a)) });
    const fresh = kind ? agent.freshArgv(kind, t?.argv) : null;
    if (!fresh) return false;
    if (t.state !== "live" && (t.exit_code ?? 1) === 0) return false;
    const screen = (await hc(["read", addr, "--lines", "40"]).catch(() => null))?.stdout ?? "";
    if(!current())return abandon();
    if (!LOST.test(screen.split("\n").slice(-30).join("\n"))) return false;
    // Explicit history resumes must never silently turn into a fresh conversation.
    if (t.labels?.["herdr.session"] || t.labels?.["herdr.role"] === 'feature' || this.role==='feature') { this.resumeMissing = true; return false; }
    // One start for it, whichever chat saw it first (its own, its Assistant's): shared "chat.lost"
    // = { [address]: when }.
    const lost = shared("chat.lost") ?? {};
    if (Date.now() - (lost[addr] ?? 0) < 120000) return true;
    if(!current())return abandon();
    const claim=Date.now();
    setShared("chat.lost", { ...Object.fromEntries(Object.entries(lost).filter(([, at]) => claim - at < 120000)), [addr]: claim });
    const started=await this.lostSession(t, kind, fresh, cx, current);
    if(started===false){
      const all={...(shared("chat.lost")??{})};
      if(all[addr]===claim){delete all[addr];setShared("chat.lost",all);}
      return abandon();
    }
    return true;
  }

  // As Shepherdr: the session is gone, so a new one starts in the same chat with a short
  // handover, and the chat says so in one quiet line (brief()). The agent still at its shell
  // (a task's worker) gets the new agent typed into that shell: the same terminal, labels and
  // task. One whose terminal ended starts again the way the model picker restarts (agent.js).
  async lostSession(t, kind, fresh, cx, lease = null) {
    const presentation=this.presentationState?.().token ?? null,owner=this.addr,epoch=this.readEpoch;
    const current=()=>lease?.()!==false&&this.presentationCurrent?.(presentation)!==false&&!this.historyClosed&&!this.alternatePresentation&&this.addr===owner&&this.readEpoch===epoch;
    if(!current())return false;
    let admitted=false;
    let noticeCurrent=current;
    // A task's worker: its task's id (herdr-task names its agents hat-4-fix-login).
    const named = /^([a-z][a-z0-9]*)-(\d+)(?:-|$)/.exec(t.name ?? "");
    const ref = this.workerTasks().get(t.address)?.ref ?? (t.labels?.["herdr.task"] && named ? `${named[1].toUpperCase()}-${named[2]}` : null);
    // An Assistant's role is in its first message (its template): it gets that again.
    const template = assistant(t) && !t.address.includes("/") ? await readTextFile(`${home()}/.config/herdr-core/templates/assistant.md`).catch(() => null) : null;
    if(!current())return false;
    const labels = t.labels ?? {};
    const role = labels["herdr.role"] === "worker" && labels["herdr.task.kind"] === "plan"
      ? "planner" : labels["herdr.role"];
    const space = labels["herdr.task.space"] ?? labels["herdr.space"] ?? labels["herdr.coordinator.space"];
    const machine = t.address.includes("/") ? t.address.split("/")[0] : null;
    let msg = lostMessage({ ref, template });
    if (role && INSTRUCTION_ROLES.includes(role)) {
      msg = await appendTooling(msg, argv => exec(argv[0], argv.slice(1), { on: machine, timeout: 5000 }), role, space);
      if(!current())return false;
    }
    const mine = t.address === this.addr;
    if (mine) { this.note = { id: `note-${Date.now()}`, text: WORDS.sessionGone }; cx.notify(); }
    try {
      if (t.state === "live") {
        // hc send pastes the line into the shell and presses Enter.
        const send=()=>{
          if(!current())return Promise.resolve({code:1,stderr:"Chat view changed before recovery."});
          admitted=true;
          return hc(["send",t.address,[...fresh,msg].map(shellWord).join(" ")]);
        };
        const managed=assistant(t)||t.labels?.["herdr.task"]||t.labels?.["herdr.role"]==="feature";
        const r=managed?await nativeAdmission({kind:"lost-session",scope:`terminal:${t.address}:${t.created_ms}`,lane:"recovery",born:t.created_ms??0,terminal:t.address,created:t.created_ms},permit=>permit.effect(send)):await send();
        if(!admitted)return false;
        if (r.code !== 0) throw new Error(refusal(r).message);
      } else {
        const pane = this.myPane();
        if (!mine || !pane || !current()) return current();
        // herdr-task would resume the same gone session again: its task starts it anew.
        if (t.labels?.["herdr.task"]) throw new Error("ask the Assistant to resume its task.");
        this.swapping = true;
        admitted=true; // unknown failures after this boundary must not replay
        const next = await agent.restart(t, { argv: [...fresh, msg], resume: true, base: fresh, automatic:true }, pane, {current});
        if(current()){
          this.follow_to(next);
          // Rebinding intentionally retires the action lease. Only the success
          // notice belongs to the new scope; it grants no further agent action.
          const address=this.addr,readEpoch=this.readEpoch;
          noticeCurrent=()=>!this.historyClosed&&this.addr===address&&this.readEpoch===readEpoch;
        }
      }
      if (mine && noticeCurrent()) this.note = { id: `note-${Date.now()}`, text: sessionStarted };
    } catch (e) {
      if(e?.notStarted)admitted=false;
      if (mine && current()) this.note = { id: `note-${Date.now()}`, text: sessionFailed(String(e?.message ?? e)) };
    } finally {
      this.swapping = false;
    }
    const notice=this.note;
    if (mine && noticeCurrent()) cx.timer.after(8000, (cx) => { if(noticeCurrent()&&this.note===notice){this.note = null; cx.notify();} });
    if(noticeCurrent())cx.notify();
    return admitted || current();
  }

  // ---- following the log --------------------------------------------------------------------

  // The agent's process and its log, again every few seconds: a /clear, a resume or a new
  // agent started in the same terminal writes another file.
  async locate(cx, readOnly = false, read = null) {
    readOnly ||= this.alternatePresentation;
    if (this.presentationBlocked?.() || this.swapping || this.historyClosed || (readOnly&&this.remoteReopening)) {
      if (readOnly) throw new Error("Conversation is changing. Try again.");
      return false;
    }
    if(this.savedHistory)return this.locateSavedHistory(cx,read);
    if(this.gatedFeature()&&!this.historical)return this.locateNativeFeature(cx,readOnly,read);
    // A recorded history is not a live address, even if core has reused its name.
    if (this.historical) return this.locateRecordedTask(cx, read);
    const address=this.addr, epoch=this.readEpoch;
    const presentation=this.presentationState?.().token ?? null;
    const current=()=>this.presentationCurrent?.(presentation)!==false&&address===this.addr&&epoch===this.readEpoch&&!this.historyClosed&&!this.swapping;
    if(this.taskView?.featureOwner)try{await checkedTaskCore(this.taskKey.machine,this.taskView.featureOwner);}
    catch(e){if(!current())return false;if(readOnly)throw e;this.remoteUnavailable=true;this.set("unsupported",cx);return false;}
    const r = await observeCore(hc,["get", address, "--json"],current);
    if(this.taskView?.featureOwner)try{await checkedTaskCore(this.taskKey.machine,this.taskView.featureOwner);}
    catch(e){if(!current())return false;if(readOnly)throw e;this.remoteUnavailable=true;this.set("unsupported",cx);return false;}
    if(!current())return false;
    this.logPending=false;
    let t = null;
    try { t = JSON.parse(r.stdout || "null"); } catch {}
    // Gone for good (removed after a restart from here), or unreachable for now (another
    // machine offline: try again later, don't call it ended).
    // Only a failed lookup can report a missing terminal. A successful core record contains
    // the original launch prompt in argv (and foreground.argv), not an error diagnostic.
    const failed = r.code !== 0 || Boolean(t?.error);
    // A transport/host "not found" error is not proof of a missing
    // terminal. Only the core's terminal-specific structured refusal is.
    let diagnostic=null;
    try{diagnostic=JSON.parse(r.stderr||"null");}catch{}
    const missing=value=>value?.error?.kind==="not_found"&&/^no terminal\b/i.test(value.error.message??"");
    const gone=failed&&(missing(t)||missing(diagnostic));
    if (readOnly) {
      // Refresh is a read, not the normal lifecycle/recovery pass. Never
      // adopt, restart, keep, relabel, or send to a terminal from this action.
      if (failed || !t || t.address !== address || t.state !== "live") throw new Error("Cannot verify the current agent. Try again.");
      if (this.machine && (this.remoteUnavailable || (this.t && JSON.stringify(terminalStamp(this.t)) !== JSON.stringify(terminalStamp(t)))))
        throw new Error("Remote conversation needs reopening.");
      if (this.role === 'feature' && !this.thread && !this.companion && !runningFeatureAssistant({...t,address},this.currentFeature()))
        throw new Error("Cannot verify the current Feature Assistant.");
      if (this.thread && this.taskView && !liveTaskTerminal({...t,address},this.taskKey,this.taskView))
        throw new Error("Cannot verify the current task agent.");
      const kind=this.machine?foregroundKind(t):KINDS[t.status?.app]??KINDS[t.foreground?.name];
      const pid=t.foreground?.pid;
      if (!kind||!Number.isInteger(pid)||pid<=0) throw new Error("No recorded agent conversation is available yet.");
      const f=await exec("sh", ["-c", FIND, "chat", kind, String(pid), "receipt"], {on:this.machine});
      if(!current())return false;
      let source;
      try { source=foundLog(f); } catch(e) { this.logUnverified=true;throw e; }
      if(source[0]!==pid||source[2]!==kind){this.logUnverified=true;throw new Error("Cannot verify the current session log.");}
      this.t=t;
      this.acceptLog(source[5],kind,read,source,logOwner(t));
      if(this.alternatePresentation)this.loadAgentMetadata?.(t,kind,cx);
      return true;
    }
    if (!gone && (failed || !t || t.address !== address || !["live","finished"].includes(t.state))) {
      this.logUnverified=true;
      return false;
    }
    if(!gone&&t.state==="live"&&this.path&&(!t.foreground||typeof t.foreground.name!=="string"||!Number.isInteger(t.foreground.pid)||t.foreground.pid<=0)){
      this.logUnverified=true;return false;
    }
    if(this.machine && !this.thread && foregroundKind(t) && this.t?.address===address && (this.t.created_ms!==t.created_ms||this.t.pid!==t.pid||this.t.labels?.["herdr.role"]!==t.labels?.["herdr.role"]||this.t.labels?.["herdr.coordinator.space"]!==t.labels?.["herdr.coordinator.space"])) {this.remoteUnavailable=true;this.set("unsupported",cx);return;}
    if(this.machine && !this.thread && !foregroundKind(t)){
      this.remoteUnavailable=true;this.set("unsupported",cx);for(const m of this.queue.splice(0))this.pending.push({id:`pending-${m.id}`,text:m.text,at:Date.now(),msg:m,failed:REMOTE_UNREADY,notAttempted:true});this.saveSoon(cx);return;
    }
    if(this.machine && foregroundKind(t) && this.remoteUnavailable)return; // an explicit reopen clears the refusal
    if(this.role==='feature'&&!this.thread&&!this.companion){
      const record=this.currentFeature();
      if(gone||!runningFeatureAssistant({...t,address},record)){
        const current=this.slotAgent();
        if(current&&current!==address){this.follow_to(current);return;}
        // An old terminal is not a conversation, and a missing resume must not
        // enter the generic "start a new one" recovery.
        if(!gone&&t)await this.checkLost(address,cx,t);
        this.set('unsupported',cx);return;
      }
      if(this.phase==='unsupported'){this.path=null;this.reset();this.set('finding',cx);}
    }
    if (this.thread && this.taskView && !gone && !liveTaskTerminal({ ...t, address }, this.taskKey, this.taskView)) {
      // Do not follow unrelated processes or retained shells.
      return this.locateRecordedTask(cx, read);
    }
    if (gone || t?.state !== "live") {
      // Restarted from here (perhaps before Herdr restarted): the new agent carries the origin.
      const next = !this.thread && terminals().find((x) => x.state === "live" && x.address !== this.addr && x.labels?.["herdr.chat.origin"] === this.originKey);
      if (next) { this.follow_to(next.address); return; }
      // It ended because the session it resumed is gone: a new one starts by itself.
      if (!gone && t && !this.thread && !this.companion && await this.checkLost(this.addr, cx, t)) return;
      // A thread's worker that ended: its conversation stays to read, the box goes (composer()).
      if (this.thread) {
        return this.locateRecordedTask(cx, read);
      }
      this.set("ended", cx);
      return;
    }
    // Parked behind this chat, the terminal lost core keep (terminal.park turns it off): turn it
    // back on, so the agent survives a lost core like any pane's terminal.
    // A thread only shows a task worker, which has no pane by design: its keep is Herdr's.
    if (!this.thread && !this.companion && t.keep === false && !t.labels?.["herdr.tab"] && !panes().some((p) => p.terminal === this.addr)) await hc(["keep", this.addr]);
    // The agent lost its link to this chat (herdr.chat) while it has no pane of its own: link it
    // again, or the header, the agents list and the sweep take it for an agent without a chat.
    // Only to the pane this chat last knew as its own, while that is still a chat pane.
    const pane = this.lastPane ?? (this.slot && this.slotRec()?.pane) ?? null;
    if (!this.thread && !this.inner && !this.companion && !this.swapping && !t.labels?.["herdr.chat"] && pane && !panes().some((p) => p.terminal === this.addr)
      && panes().some((p) => p.pane === pane && p.mod === "chat")) await hc(["label", this.addr, `herdr.chat=${chatLabel(pane)}`]);
    if(!current())return false;
    const kind = this.machine ? foregroundKind(t) : KINDS[t.status?.app] ?? KINDS[t.foreground?.name];
    // Back at its shell because the session it resumed is gone: a new agent starts there.
    if (!kind) { if (!(await this.checkLost(this.addr, cx, t))) this.set("unsupported", cx); return false; }
    this.t = t;
    this.loadAgentMetadata?.(t, kind, cx);
    const pid=t.foreground?.pid;
    if (!Number.isInteger(pid)||pid<=0) { this.logUnverified=true; if (this.phase !== "ready") this.set("none", cx); return false; }
    const findEpoch=this.readEpoch;
    const f = await exec("sh", ["-c", FIND, "chat", kind, String(pid), "receipt"], { on: this.machine });
    if(address!==this.addr||findEpoch!==this.readEpoch||this.historyClosed||this.swapping)return false;
    if(f.code !== 0){this.logUnverified=true;throw new Error("Cannot locate the current session log.");}
    let path = String(f.stdout??"").trim(),source;
    if(path==='"pending"')path="pending";
    else if(path!=="null")try{source=foundLog(f);path=source[5];}catch(e){this.logUnverified=true;throw e;}
    else path="";
    // Not in its session yet (no report, no turn): perhaps on its own start screen, which
    // shows as a card under an empty chat.
    if (!path && starting(t)) path = "pending";
    if (path === "pending") {
      // A Claude Code that hasn't written its first line yet has no file: an empty chat.
      if (this.phase === "finding") { this.kind = kind; this.conv = new Conversation(kind); this.start = 0; this.set("ready", cx); }
      this.logUnverified=true;this.logPending=!this.path;
      return false;
    }
    if (!path) { this.logUnverified=true;if (this.phase !== "ready") this.set("none", cx); return false; }
    if(!path.startsWith("/")||!path.endsWith(".jsonl")||path.includes("\n")){this.logUnverified=true;throw new Error("Cannot locate the current session log.");}
    if(!source||source[0]!==pid||source[2]!==kind){this.logUnverified=true;throw new Error("Cannot verify the current session log.");}
    this.acceptLog(path,kind,read,source,logOwner(t));
    rememberChatSession(this, cx);
    // Record live remote ownership before any later reconnect loses its foreground.
    if(this.machine && !this.historical && !this.companion && this.path && this.remoteSaved !== `${address}|${pid}|${this.path}` && !this.remoteSaving && Date.now()-(this.remoteAttempt??0)>15000){
      const signature=`${address}|${pid}|${this.path}`;this.remoteSaving=true;this.remoteAttempt=Date.now();
      cx.spawn(async()=>{try{await reopenRemote({hc,exec:(on,args)=>exec(args[0],args.slice(1),{on,timeout:30000})},address,terminalStamp(t));this.remoteSaved=signature;}catch{}finally{this.remoteSaving=false;}});
    }
  }

  // Process/account discovery has no launch, label, keep or placement effects.
  // Both the ordinary lifecycle and a cold retained alternate reuse it.
  loadAgentMetadata(t, kind, cx) {
    const pid=t.foreground?.pid,address=this.addr,machine=this.machine,presentation=this.presentationState?.().token ?? null;
    if(!Number.isInteger(pid)||pid<=0||this.presentationBlocked?.())return;
    this.loadFirst(cx,t.labels);
    this.argv=t.foreground?.argv ?? t.argv ?? null;
    const key=`${kind}|${pid}`;
    if(this.dflt?.home&&this.dfltFor===key){
      const raw=this.argv??[],at=agent.agentAt(raw);
      this.argv=[...agent.launchPrefix(kind,t.argv??raw,this.dflt.home),...raw.slice(at+1)];
    }
    if(this.dfltFor===key&&this.metadataPresentation===presentation)return;
    this.dfltFor=key;this.metadataPresentation=presentation;
    const current=()=>this.presentationCurrent?.(presentation)!==false&&!this.historyClosed&&this.addr===address&&this.machine===machine&&
      this.t?.foreground?.pid===pid&&this.dfltFor===key&&this.metadataPresentation===presentation;
    cx.spawn(async cx=>{
      try{
        const defaults=await agent.defaults(kind,machine,{pid});if(!current())return;
        const skills=kind==="codex"?await slash.skills(machine,t.foreground?.cwd??t.cwd,defaults.home):[];if(!current())return;
        const profiles=await agent.profiles(machine);if(!current())return;
        this.dflt=defaults;this.skills=skills;this.profileName=profiles.find(x=>x.agent===kind&&x.home===defaults.home)?.name??agent.NAMES[kind];
        const raw=t.foreground?.argv??t.argv??[],at=agent.agentAt(raw);
        this.argv=[...agent.launchPrefix(kind,t.argv??raw,defaults.home),...raw.slice(at+1)];
      }catch(error){if(current()){this.dfltFor=null;this.note={id:"account-unavailable",text:String(error.message??error)};cx.notify();}}
      if(current())cx.notify();
    });
    cx.spawn(async cx=>{const cmds=await slash.commands(kind,machine,t.foreground?.cwd??t.cwd);if(current()){this.cmds=cmds;cx.notify();}});
    for(const load of [()=>this.loadTasks(),()=>this.loadReach(),...(this.assistant()?[()=>this.loadSpaceTasks()]:[])])
      cx.spawn(async cx=>{if(current()){await load();if(current())cx.notify();}});
  }

  // The selected task's recorded path is a different source of identity
  // from live process discovery. A failed FIND must not veto reading that
  // fixed path after the worker ends (the LOG reader still verifies its bytes).
  // Prefer the path already located for this worker, otherwise the record
  // supplied by the exact task opening. Never discover by the reused address.
  async locateSavedHistory(cx,read) {
    const saved=this.savedHistory;
    const verified=await verifySavedHistory(saved);
    if(this.historyClosed||this.savedHistory!==saved||read&&!read.current())return false;
    const finding=this.finding,q=this.findBox?.value();
    this.acceptLog(verified.path,KINDS[verified.kind],read);
    if(finding){this.finding=true;this.findBox.set_value(q??"");this.findJump=true;}
    this.keepHistory=true;
    this.timelineIdentity=JSON.stringify([saved.home,saved.session,saved.identity]);
    return true;
  }

  // Reuse the normal reader and bounded earlier pages, not an agent process.
  // Every successful page contributes to Find, including pages not on screen.
  async readSavedHistory(cx,manual=false) {
    if(this.historyClosed||this.savedReading)return;
    this.savedReading=true;
    if(manual)this.earlierError=null;
    try {
      await this.readLatest(cx,true,manual);
      if(this.chatRead?.phase!=="ready")return;
      while(!this.historyClosed&&this.start&&this.records.length<FIND_LIMITS.pageRecords&&!this.earlierError){
        if(this.earlierRead){await this.earlierRead;continue;}
        const before=this.start;
        this.loadEarlier(cx);
        if(!this.earlierRead)break;
        await this.earlierRead;
        if(this.start===before)break;
      }
    } finally {this.savedReading=false;if(!this.historyClosed)cx.notify();}
  }

  locateRecordedTask(cx, read) {
    if (!this.historical) {
      this.historical = this.ended = true;
      this.askWait?.dispose();
      this.askRead?.dispose(); this.askRead = null;
      if (this.asks?.length) { this.asks = []; this.cards?.keep([]); }
      this.decisionRevision = (this.decisionRevision ?? 0) + 1;
      this.permissionPress = null;
      cx.notify();
    }
    const log = this.endedLog;
    if (!this.path && log?.path && KINDS[log.kind]) this.acceptLog(log.path, KINDS[log.kind], read);
    if (!this.path) { this.set("ended", cx); return; }
    this.sourceReceipt=null;this.logOwnerStamp=null;
    this.logUnverified = false; // discovery is settled, NOT a successful LOG read
    if (["ended", "unsupported", "none"].includes(this.phase)) this.set(this.conv ? "ready" : "finding", cx);
  }

  acceptLog(path, kind, read = null, source = null, owner = null) {
    this.logUnverified=false;
    const previous=this.sourceReceipt, changed=previous&&source&&
      (JSON.stringify(previous)!==JSON.stringify(source)||this.logOwnerStamp!==owner);
    if (path !== this.path || kind !== this.kind || changed) {
      const retain=changed&&kind===this.kind&&this.logOwnerStamp===owner&&sameLogThread(previous,source)&&!!this.conv;
      this.path = path;
      this.kind = kind;
      this.reset(read,retain);
      if(retain){this.replacement=true;this.retainStart=this.start;}
      else this.pinned = true;
    }
    this.sourceReceipt=source;this.logOwnerStamp=owner;
    if(source)this.timelineIdentity=JSON.stringify([owner,...source.slice(0,5),...source.slice(7)]);
    const cached=!this.conv && !this.replacement && takeChatRead(this,source,owner);
    if(cached){
      Object.assign(this,cached);
      this.reconcileNeeded=true;
      this.phase="ready";
      read?.showCached?.();
    }
    read?.rebase();
  }

  // Stage-2 native props retain the bare owner binding. A remote slot or
  // label alone cannot nominate a conversation. The machine-local capture
  // API proves the provider, process and account, including after recovery.
  nativeFeatureTarget() {
    const b=this.nativeFeatureBinding, machine=this.addr?.includes('/')?this.addr.split('/')[0]:null;
    if(!REMOTE_FEATURES_ENABLED||!b||!machine||this.addr!==`${machine}/${b.terminal}`||this.feature!==b.id)
      throw new Error(REMOTE_FEATURES_GATED);
    return {scope:{machine,owner:b.owner,space:b.space},id:b.id,request:b.request};
  }
  async verifyNativeFeature(controller=nativeRemoteFeatures(),readOnly=false) {
    const {scope,id,request}=this.nativeFeatureTarget(),addr=this.addr;
    const result=await controller.verifiedOwner(scope,id,request,null,readOnly);
    if(result.address!==addr||this.addr!==addr)throw new Error(REMOTE_UNREADY);
    if(this.companion) {
      const rec=companionRecords()[this.companion],p=panes().find(p=>p.pane===rec?.pane&&p.tab===rec?.tab&&p.mod==='chat');
      if(rec?.featureKey!==featureKey(scope,id)||rec?.terminal!==addr||!p||!spaces().some(s=>s.id===`${scope.machine}/${scope.space}`&&s.tabs.some(t=>t.id===p.tab)))throw new Error(REMOTE_UNREADY);
    } else {
      const current=await controller.primary(scope,id,request,false,readOnly);
      if(current.view?.view!=='chat'||current.view?.address!==addr||this.myPane()!==current.view.pane||current.record.session!==result.record.session||JSON.stringify(current.record.sessionOwner)!==JSON.stringify(result.record.sessionOwner))throw new Error(REMOTE_UNREADY);
    }
    if(this.addr!==addr)throw new Error(REMOTE_UNREADY);
    return result;
  }
  async locateNativeFeature(cx,readOnly=false,read=null) {
    const address=this.addr,epoch=this.readEpoch,current=()=>this.addr===address&&this.readEpoch===epoch&&!this.historyClosed&&!this.swapping;
    try {
      if(readOnly&&(this.remoteUnavailable||!this.featureRecord?.sessionOwner||!this.t))throw new Error('Remote Feature conversation needs reopening.');
      const live=await this.verifyNativeFeature(undefined,readOnly);
      if(!current())return false;
      const {record,terminal:t}=live;
      if(this.path&&!sameSession(record.kind,this.path,record.log))throw new Error(REMOTE_UNREADY);
      if(readOnly){
        // SHEP-92 Refresh is read-only: verify an existing exact proof, don't
        // capture/rebind/recover a replacement owner or consume pending text.
        if(JSON.stringify(terminalStamp(this.t))!==JSON.stringify(live.stamp)||JSON.stringify(this.featureRecord.sessionOwner)!==JSON.stringify(record.sessionOwner)||this.featureRecord.session!==record.session)throw new Error('Remote Feature conversation needs reopening.');
        this.t=t;this.acceptLog(record.log,record.kind,read);return true;
      }
      const changed=this.t?.pid!==t.pid||this.t?.foreground?.pid!==t.foreground?.pid||this.path!==record.log;
      if(changed||this.remoteUnavailable) {
        for(const m of this.queue.splice(0))this.pending.push({id:`pending-${m.id}`,text:m.text,at:Date.now(),msg:m,failed:REMOTE_UNREADY,notAttempted:true});
        this.saveSoon(cx);
      }
      this.t=t;this.featureRecord=record;this.remoteUnavailable=false;this.remoteError=null;
      this.argv=record.argv;this.dflt={home:record.home,model:record.settings?.model,effort:record.settings?.effort};
      this.dfltFor=`${record.kind}|${t.foreground.pid}`;
      this.logUnverified=false;
      if(changed||this.phase==='unsupported'){this.kind=record.kind;this.path=record.log;this.reset(read);this.pinned=true;this.set('finding',cx);}
      return true;
    }catch(e){
      if(!current())return false;
      this.logUnverified=true;
      if(readOnly)throw e;
      this.remoteUnavailable=true;this.featureTaskOwner=null;this.spaceTasks=[];this.spaceTasksPayload="";this.remoteError=String(e.message??e);this.set('unsupported',cx);
      for(const m of this.queue.splice(0))this.pending.push({id:`pending-${m.id}`,text:m.text,at:Date.now(),msg:m,failed:REMOTE_UNREADY,notAttempted:true});
      this.saveSoon(cx);return false;
    }
  }

  // Shows another terminal from now on (the agent was restarted).
  follow_to(addr) {
    if(this.alternatePresentation)return;
    this.addr = addr;
    if (this.companion) companionAgent(this.companion, addr);
    this.flag();
    // The box comes back once the new agent's conversation shows: give it the keyboard again.
    this.wasFocused = false;
    this.machine = addr.includes("/") ? addr.split("/")[0] : null;
    this.path = null;
    this.dfltFor = null;
    this.reset();
    this.phase = "finding";
  }

  set(phase, cx) {
    if (this.phase === phase) return;
    this.phase = phase;
    cx.notify();
  }

  async rebuild(recs, cx) {
    const previous=this.records,epoch=this.readEpoch,presentation=this.presentationState?.().token ?? null;
    const append=this.conv&&previous.length<=recs.length&&previous.every((record,i)=>record===recs[i]);
    const conv=append?this.conv.fork():new Conversation(this.kind);
    // Native outbox settlement can remove `from` from an earlier user row.
    // Keep that presentation mutation private to the candidate as well.
    if(append)conv.items=conv.items.map(item=>item.kind==="user"&&Object.hasOwn(item,"from")?{...item}:item);
    let n=0,slice=Date.now();
    const current=()=>epoch===this.readEpoch&&!this.historyClosed&&this.presentationCurrent?.(presentation)!==false;
    // A native sleep creates a new foreground task. Amortize those wakeups for
    // cheap records but retain the same 3 ms target, checked after every record.
    // Reset the count on a time-driven yield too; cap it even if the clock stalls.
    const due=()=>++n>=256||Date.now()-slice>=3;
    for(let i=append?previous.length:0;i<recs.length;i++){
      conv.feed([recs[i]]);
      if(due()){
        await cx.sleep(0);if(!current())return null;
        n=0;slice=Date.now();
      }
    }
    // Settle against the candidate before publishing either its data or offsets.
    // If decoding/settling throws, pull retries the same page/tail next time.
    const own=new Set();
    for(const id of this.own??[]){
      own.add(id);
      if(due()){
        await cx.sleep(0);if(!current())return null;
        n=0;slice=Date.now();
      }
    }
    if(!current())return null;
    return {conv,own};
  }

  commitConversation(next,state) {
    // Take the outbox at the commit boundary, after every asynchronous yield.
    // Settlement and publication are synchronous: a new send or written answer
    // can never be overwritten by an older reconstruction's pending array.
    const candidate=Object.assign(Object.create(Object.getPrototypeOf(this)),this,next);
    candidate.settlePending();
    Object.assign(this,state,next,{pending:candidate.pending,replied:candidate.replied,own:candidate.own});
  }

  async historyRecords(before, added, cx) {
    const out=[],epoch=this.readEpoch;
    let n=0;
    for(const list of [before,added])for(const record of list){
      out.push(record);if(++n%64===0){await cx.sleep(0);if(epoch!==this.readEpoch||this.historyClosed)return null;}
    }
    return out;
  }

  // A message sent from here is in once the log has it (its typed words, at least: an image
  // path becomes an image, a quote stays in front).
  settlePending() {
    if (!this.conv) return;
    const users = this.conv.items.filter((x) => x.kind === "user");
    // An answer written in the box is in once the log has it as an answer.
    if (this.replied?.length) this.replied = this.replied.filter((r) => !users.some((u) => u.answer && (u.at ?? 0) >= r.at - 5000 && norm(u.text).includes(norm(r.text))));
    // The person's words that came wrapped as another machine's process's message (a send that named its caller):
    // theirs, as sent from here (core/chat-view.js ownWords).
    for (const u of users) if (this.own?.has(u.id)) delete u.from;
    if (!this.pending?.length) return;
    const matches = (u, p) => !p.notAttempted && (u.at ?? 0) >= p.at - 5000 &&
      (same(u.text, p.sent) || (p.match && norm(u.text).includes(p.match)) || (!p.match && u.images));
    for (const id of ownWords(users, this.pending, matches)) {
      (this.own ??= new Set()).add(id);
      delete users.find((u) => u.id === id).from;
    }
    this.pending = this.pending.filter((p) => !users.some((u) => matches(u, p)));
  }

  // The newest page first; after that, what the log gained since.
  async pull(cx, manual = false, replace = false, read = null) {
    if (this.logUnverified) throw new Error("Cannot verify the current session log.");
    if (!this.path) {
      if(manual)throw new Error("No recorded session log is available yet.");
      return false;
    }
    const path=this.path,epoch=this.readEpoch,previous=this.records,end=this.end,source=this.sourceReceipt,receipt=this.byteReceipt;
    const current=()=>path===this.path&&epoch===this.readEpoch&&previous===this.records&&end===this.end&&
      source===this.sourceReceipt&&receipt===this.byteReceipt&&!this.historyClosed&&(!read||read.current());
    // A retained alternate is always a read-only observer, but its regular
    // follower is not a manual refresh. Keep lifecycle restrictions and
    // source/terminal checks independent of transcript reconciliation.
    const forced=read?read.reconcile:manual;
    let sample;
    try {
      read?.sample?.();
      read?.mark?.("projection-start");
      const log=async args=>{
        const result=await this.log(args);
        if(result?.code!==0||String(result?.stdout).startsWith('partial')){
          let detail;try{detail=JSON.parse(result.stderr??'null')?.reader_error;}catch{}
          if(read)read.readerError=diagnosticError(detail||result?.stderr||`Reader exit ${result?.code??'unknown'}`);
        }
        return result;
      };
      sample=await recordedSample(log,this,{manual:forced,replace:replace||this.replacement,
        coldPage:!this.conv&&!this.historical&&!this.savedHistory&&!this.thread&&!this.machine&&!replace&&!this.replacement,
        preserveHistory:!!this.finding||!!this.keepHistory,want:PAGE,keep:this.finding||this.keepHistory?FIND_LIMITS.pageRecords:KEEP});
      read?.mark?.("projection-read");
      if(!current())return false;
      if(this.savedHistory&&(sample.retire||sample.byteReceipt?.identity.at(-1)?.[1]!==this.savedHistory.identity))
        throw Error("The saved recording changed. Reopen it from history.");
      if(sample.retire){
        // A changed physical identity is never an append. A live writer
        // whose receipt changed must be rediscovered at the existing cadence.
        if(source&&sample.retire!==source[6]){
          this.logUnverified=true;throw Error("Cannot verify the current session log.");
        }
        const owner=this.logOwnerStamp,retain=!!this.conv&&(!!source||sample.retire===this.logIdentity);
        this.reset(read,retain);
        this.sourceReceipt=source;this.logOwnerStamp=owner;this.logIdentity=sample.retire;
        if(retain){this.replacement=true;this.retainStart=this.start;}else this.pinned=true;
        read?.rebase();
        this.set("finding",cx);
        return this.pull(cx,manual,true,read);
      }
      read?.mark?.("parse-start");
      const next=sample.changed?await this.rebuild(sample.records,cx):null;
      read?.mark?.("parsed");
      if(sample.changed&&!next||!current())return false;
      // Forced reconciliation (and an automatically detected rewrite) checks
      // the sampled retained bytes again at the publication boundary.
      let ahead=sample.ahead;
      if(this.savedHistory||forced||this.reconcileNeeded||sample.rewritten||sample.windowed||this.replacement||read?.readOnly&&sample.verifyFull){
        read?.mark?.("byte-check-start");
        ahead=(await recordedCheck(log,this,sample))||ahead;
        read?.mark?.("bytes-verified");
        if(!current())return false;
      }
      await read?.verify?.();
      if(!current())return false;
      if(replace&&!this.replacement&&this.logIdentity&&this.logIdentity!==sample.logIdentity)throw Error("Recording changed during the read.");
      const replacing=this.replacement||sample.rewritten||sample.windowed;
      if(replacing){
        // Cached output text is not in the projected record. Any changed
        // suffix can alter it even if the displayed row itself is equal.
        this.resultEpoch=(this.resultEpoch??0)+1;
        const from=this.replacement||sample.windowed?0:sample.from;
        for(const item of this.conv?.items??[])if(item.kind==="tools")
          for(const step of item.steps??[])if(step.out>=from||this.results?.get(step.id)===null)this.results?.delete(step.id);
        this.historyRevision=(this.historyRevision??0)+1;
        // Offset-keyed optimistic ownership must not attach to another
        // provider record at that position. Keep verified prefix only.
        const prior=new Set(previous),versions=new Map(),intact=new Set(),oldAt=new Map(),oldUnique=new Map(),newUnique=new Map();
        const unique=(map,r)=>map.set(r.data,map.has(r.data)?null:r.off);
        for(const record of previous)if(record.kind==="J"){oldAt.set(record.off,record.data);unique(oldUnique,record);}
        for(const record of sample.records){
          if(!prior.has(record))versions.set(record.off,this.historyRevision);
          else if(!versions.has(record.off))versions.set(record.off,this.recordVersions?.get(record.off)??0);
          if(record.kind==="J"){unique(newUnique,record);if(prior.has(record))intact.add(record.off);}
        }
        this.recordVersions=versions;
        // A shifted, uniquely identical provider record can keep its
        // presentation anchor/selection. Its physical offset and action id
        // still come from the new log; duplicate/changed records never guess.
        const remap=id=>{
          if(id==null)return null;
          let valid=true;
          const mapped=String(id).replace(/(^|:)(u[a]?|a|e|q|t|s|art)(\d+)(?=$|:)/,(_whole,sep,kind,bytes)=>{
            const off=Number(bytes),data=oldAt.get(off);
            if(intact.has(off))return sep+kind+bytes;
            const to=oldUnique.get(data)===off?newUnique.get(data):null;
            if(to==null){valid=false;return _whole;}
            return sep+kind+to;
          });
          return valid?mapped:null;
        };
        const remapSet=set=>new Set([...set??[]].map(remap).filter(id=>id!=null));
        if(next)next.own=remapSet(next.own);
        this.myReacts=new Map([...this.myReacts].map(([id,mine])=>[remap(id),mine]).filter(([id])=>id!=null));
        if(this.opened)this.opened=remapSet(this.opened);
        if(this.unfolded)this.unfolded=remapSet(this.unfolded);
        if(this.findSelected){
          const id=remap(this.findSelected.id),logicalId=remap(this.findSelected.logicalId);
          if(id!=null&&(!this.findSelected.logicalId||logicalId!=null)){
            if(id!==this.findSelected.id||logicalId!==this.findSelected.logicalId&&this.findSelected.logicalId!=null){
              this.findSelected={...this.findSelected,id,...(logicalId!=null?{logicalId}:{})};this.findJump=true;
            }
          }else{this.findSelected=null;this.findJump=true;}
        }
        this.findCloseAnchor=remap(this.findCloseAnchor);
        const anchorId=this.anchor?.id??(!this.pinned?this.history?.snapshot?.rows[this.range?.start??0]?.id:null);
        const moved=remap(anchorId);
        if(moved==null)this.rewriteAnchor=null;
        else if(moved!==anchorId||this.rewriteAnchor)this.rewriteAnchor=moved;
        if(this.anchor)this.anchor=moved==null?null:{...this.anchor,id:moved};

      }
      const state={records:sample.records,start:sample.start,end:sample.end,byteReceipt:sample.byteReceipt,tailAhead:ahead,
        logIdentity:sample.logIdentity,historyMode:sample.historyMode,historyWindowed:this.historyWindowed||sample.windowed,
        reconcileNeeded:false,replacement:false,retainStart:null};
      if(next)this.commitConversation(next,state);else Object.assign(this,state);
      const changed=this.phase!=="ready"||sample.changed||replacing;
      this.phase="ready";
      // Your reactions just sent stay shown as sent until the log says the same.
      if(next)for (const [id, mine] of this.myReacts) {
        const logged = this.conv.reactions.get(id) ?? [];
        for (const [emoji, on] of mine) if (logged.some((r) => r.by === "you" && r.emoji === emoji) === on) mine.delete(emoji);
        if (!mine.size) this.myReacts.delete(id);
      }
      if(next){this.stick=true;if (this.call&&!read?.readOnly) this.callRecent();}
      read?.rebase();
      if(changed&&!read)cx.notify();
      return true;
    } catch(e) {
      if(read?.readerError&&e&&typeof e==="object")e.readerDiagnostic=read.readerError;
      if(current()){
        if(forced||this.reconcileNeeded||sample?.rewritten||sample?.windowed||this.replacement||e?.reconcile||read?.readOnly&&sample?.verifyFull)this.reconcileNeeded=true;
        if(source&&String(e?.message??e).includes("session log"))this.logUnverified=true;
      }
      throw e;
    }
  }

  readScope() {
    return JSON.stringify([this.addr,this.machine,this.kind,this.path,this.logIdentity,this.sourceReceipt,this.logOwnerStamp,this.readEpoch,this.readLink]);
  }

  // A lane per exact conversation. An overlapping request latches one trailing
  // sample; its locate/manual intent is consumed by that sample, not the first.
  // The automatic follower still waits for the whole transaction before its
  // separate lifecycle work. Manual Refresh never invokes that follower.
  readLatest(cx, locateDue, manual = false) {
    if(this.historyClosed || this.presentationBlocked?.())return Promise.resolve(false);
    let lane=this.chatRead;
    const scope=this.readScope();
    if(!lane||lane.scope!==scope){
      lane?.dispose();
      lane=this.chatRead=new RefreshLane(scope);
      this.logRead=null;
    }
    lane.locateDue ||= locateDue || manual;
    lane.reconcile ||= manual;
    const changed=({content,status,authority})=>{
      if(this.chatRead!==lane||this.historyClosed)return;
      if(authority||status)this.decisionRevision=(this.decisionRevision??0)+1;
      if(content||status)cx.notify();
    };
    const read=async ticket=>{
      const address=this.addr, epoch=this.readEpoch, presentation=this.presentationState?.().token ?? null;
      const identity={terminal:address,created:this.t?.created_ms??this.taskView?.workerStamp?.created_ms,pid:this.t?.pid??this.taskView?.workerStamp?.pid,epoch};
      const profile=!lane.good||!!lane.error,trace=viewTrace('chat-read',identity);
      if(!this.history?.snapshot&&!this.presentationTrace)this.presentationTrace=viewTrace('chat-description',identity);
      const mark=stage=>{trace.mark(stage);this.presentationTrace?.mark(stage);};
      const locate=lane.locateDue, alternate=!!this.alternatePresentation;
      const readOnly=!!lane.reconcile||alternate;
      // Cold or newly presented alternate sessions still establish a fully
      // verified initial receipt before regaining decision authority. Later
      // samples follow the incremental reader unless a full check is due.
      const reconcile=!!lane.reconcile||alternate&&(!lane.good||this.presentationRead!==presentation);
      lane.locateDue=lane.reconcile=false;
      lane.sampled=false;
      const transaction={
        readOnly,reconcile,mark,
        showCached:()=>cx.notify(),
        sample:()=>{lane.sampled=true;},
        current:()=>this.presentationCurrent?.(presentation)!==false&&this.chatRead===lane&&lane.current(ticket)&&!this.historyClosed&&this.addr===address,
        rebase:()=>lane.rebase(ticket,this.readScope(),changed),
      };
      if(this.earlierRead)await this.earlierRead;
      if(!transaction.current()||epoch!==this.readEpoch)return {ok:false,error:"Conversation changed. Try again."};
      if(reconcile)this.reconcileNeeded=true;
      try{
        if(this.machine){
          if(this.remoteUnavailable&&readOnly&&!this.historical)throw new Error("Remote conversation needs reopening.");
          const link=await remoteConnection(hc,address);
          if(!transaction.current()||epoch!==this.readEpoch)return {ok:false,error:"Conversation changed."};
          if(this.readLink&&JSON.stringify(this.readLink)!==JSON.stringify(link)){
            // This is not the source of the last verified conversation. An
            // explicit reopen is required; don't sample the replacement link.
            this.remoteUnavailable=true;
            this.reset();this.set("unsupported",cx);
            this.chatRead=new RefreshLane(this.readScope());
            this.chatRead.unavailable("Remote conversation needs reopening.",()=>cx.notify());
            return {ok:false,error:"Remote conversation needs reopening."};
          }
          if(!this.readLink){this.readLink=link;transaction.rebase();}
          transaction.verify=async()=>{
            if(JSON.stringify(link)!==JSON.stringify(await remoteConnection(hc,address)))
              throw new Error("Remote link changed during the read.");
          };
        }
        if(locate||this.logUnverified){
          this.logPending=false;
          mark("locate-start");
          const located=await this.locate(cx,readOnly,transaction);
          mark("located");
          if(!transaction.current())return {ok:false,error:"Conversation changed. Try again."};
          Object.assign(identity,{created:this.t?.created_ms??identity.created,pid:this.t?.pid??identity.pid});
          if(located===false && this.phase!=="ended")throw new Error(this.remoteUnavailable?"Remote conversation needs reopening.":"Cannot verify the current session log.");
        }
        if(this.swapping||this.phase==="ended"||this.phase==="unsupported")
          return {ok:false,error:"Conversation is not ready to read."};
        if(this.sourceReceipt&&!this.historical){
          const verify=transaction.verify, expected=this.t;
          transaction.verify=async()=>{
            await verify?.();
            const latest=terminals().find(t=>t.address===address);
            if(latest&&(latest.state!=="live"||latest.created_ms!=null&&latest.created_ms!==expected?.created_ms||
                latest.pid!=null&&latest.pid!==expected?.pid||latest.foreground?.pid&&latest.foreground.pid!==expected?.foreground?.pid))
              throw Error("Current agent changed during the read. Try again.");
          };
        }
        if(readOnly&&this.sourceReceipt&&!this.historical){
          const verify=transaction.verify, stamp=terminalStamp(this.t);
          transaction.verify=async()=>{
            await verify?.();
            const result=await observeCore(hc,["get",address,"--json"],transaction.current);
            const actual=JSON.parse(result.stdout||"null");
            if(result.code!==0||actual?.state!=="live"||JSON.stringify(terminalStamp(actual))!==JSON.stringify(stamp))
              throw Error("Current agent changed during the read. Try again.");
            if(this.machine)await verify?.();
          };
        }

        if(!await this.pull(cx,true,false,transaction)||!transaction.current())
          return {ok:false,error:"Conversation changed. Try again."};
        transaction.rebase();
        this.retryPreparation(cx);
        this.presentationRead=presentation;
        mark("verified");if(profile)trace.finish("ready");
        return {ok:true,data:this.conv,contentKey:this.conv,authorityKey:lane.scope};
      }catch(e){
        const error=String(e?.message??e)+(e?.readerDiagnostic?` (${e.readerDiagnostic})`:"");
        trace.finish("error",error);this.presentationTrace?.finish("error",error);this.presentationTrace=null;
        return {ok:false,error};
      }
    };
    const pending=lane.flight;
    const work=lane.request(read,changed,{manual});
    if(pending)return this.logRead??work;
    this.logRead=work;
    const clear=()=>{if(this.logRead===work)this.logRead=null;};
    work.then(clear,clear);
    return work;
  }

  refreshChat(cx) {
    if(this.savedHistory){cx.spawn(async cx=>this.readSavedHistory(cx,true));return;}
    if(!this.addr||this.historyClosed||this.presentationBlocked?.())return;
    if(this.chatRead?.manual){if(this.chatRead.sampled)this.readLatest(cx,true,true);return;}
    if(this.refreshQueued)return;
    const queued=this.refreshQueued={};
    const address=this.addr,epoch=this.readEpoch;
    if(!this.historical&&!this.machine&&this.assistant())setShared(INBOX_REFRESH,{at:Date.now()});
    cx.spawn(async cx=>{
      // Independent read lanes: a slow log lookup does not delay the local
      // approval inventory refresh, and neither path runs maintenance.
      const requests=!this.historical&&!this.machine?this.readRequests(cx,true):null;
      try{
        try{await this.readLatest(cx,true,true);}finally{if(this.refreshQueued===queued)this.refreshQueued=null;}
        if(this.historyClosed||this.addr!==address||this.readEpoch!==epoch)return;
        if(this.chatRead?.phase==="ready"&&this.earlierError)this.loadEarlier(cx);
        if(this.machine&&!this.historical&&this.askRead?.error)await this.readRequests(cx,true);
      }finally{await requests;}
    });
  }

  refreshBar(t, review = null) {
    const scope=this.readScope();
    const refresh = cx => {
      if (!this.historyClosed && scope === this.readScope()) this.refreshChat(cx);
    };
    const refreshLabel = "Refresh recorded conversation";
    const refreshIcon = this.iconButton("chat-refresh", "mods/coordinator/rotate-ccw.svg", t, false, refresh)
      .accessibility_label(refreshLabel).tooltip(refreshLabel).tab_stop(true)
      .on_key_down((e, cx) => {
        if (["enter", "space", " "].includes(e.key)) {
          cx.stop_propagation();
          refresh(cx);
        }
      });
    const inbox=!this.machine&&this.assistant()&&!this.historical?inboxSnapshot(shared):null;
    const statuses=[
      ...(inbox&&["stale","error","refreshing"].includes(inbox.phase)?[{key:"worker-asks",label:"Worker requests — decisions unavailable",phase:inbox.phase,hasGood:inbox.rows.length>0,error:inbox.phase==="refreshing"?null:"Request inventory unavailable"}]:[]),
      {key:"log",label:this.chatRead?.error&&!this.logPending?"Recorded messages — decisions unavailable":"Recorded messages",...(this.chatRead?.status??{phase:"pending"})},
      ...(this.preparationError?[{key:"prepare",label:"Prepare conversation — decisions unavailable",phase:"stale",hasGood:!!this.history?.snapshot,error:this.preparationError.error}]:[]),
      ...(this.earlierError?[{key:"earlier",label:"Earlier messages",phase:"stale",hasGood:!!this.conv,error:this.earlierError}]:[]),
      ...(this.askRead?.error?[{key:"asks",label:"Requests — decisions unavailable",...this.askRead.status}]:[]),
    ];
    const detail=refreshDetail("chat-refresh-status",statuses,t);
    return v_flex().flex_none()
      .when(!!this.historyWindowed&&!!this.start,el=>el.child(div().px(10).py(4).text_size(12).text_color(t.muted)
        .child("Showing recent history to keep Chat responsive. Scroll up to load earlier messages.")))
      .child(h_flex().w_full().h(34).flex_none().px(10).gap(8).items_center().child(div().flex_1())
        .when(Boolean(review), el => el.child(review))
        .child(refreshIcon))
      .when(!!detail,el=>el.child(detail));
  }

  // The page before what is shown, when the person reaches the top. The row that was first
  // stays where it was: the list is scrolled back to it once the new rows are in.
  loadEarlier(cx) {
    if (this.presentationBlocked?.() || this.logRead || this.loadingEarlier || !this.start || !this.path || this.records.length>=FIND_LIMITS.pageRecords) return;
    this.loadingEarlier = true;
    let finish;
    const earlier=this.earlierRead=new Promise(resolve=>{finish=resolve;});
    const path = this.path, before = this.start, epoch=this.readEpoch, previous=this.records, end=this.end, presentation=this.presentationState?.().token ?? null;
    const rows = this.rows();
    const first = rows[Math.min(rows.length - 1, Math.max(1, this.range?.start ?? 1))]?.id;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const link=this.readLink;
        if(this.machine&&(!link||JSON.stringify(link)!==JSON.stringify(await remoteConnection(hc,this.addr))))throw new Error("Remote link changed.");
        if(path!==this.path||epoch!==this.readEpoch||(this.historyClosed || this.presentationCurrent?.(presentation)===false))return;
        const sample=await recordedSample(args=>this.log(args),this,{earlier:true,want:Math.min(PAGE,FIND_LIMITS.pageRecords-this.records.length)});
        if (path!==this.path||epoch!==this.readEpoch||(this.historyClosed || this.presentationCurrent?.(presentation)===false))return;
        const next=await this.rebuild(sample.records,cx);
        if(!next||path!==this.path||before!==this.start||epoch!==this.readEpoch||previous!==this.records||end!==this.end||(this.historyClosed || this.presentationCurrent?.(presentation)===false))return;
        await recordedCheck(args=>this.log(args),this,sample,true);
        if(this.machine&&JSON.stringify(link)!==JSON.stringify(await remoteConnection(hc,this.addr)))throw new Error("Remote link changed.");
        if(path!==this.path||before!==this.start||epoch!==this.readEpoch||previous!==this.records||end!==this.end||(this.historyClosed || this.presentationCurrent?.(presentation)===false))return;
        if(this.savedHistory&&sample.byteReceipt.identity.at(-1)?.[1]!==this.savedHistory.identity)throw Error("The saved recording changed.");
        this.commitConversation(next,{start:sample.start,records:sample.records,byteReceipt:sample.byteReceipt,keepHistory:true});
        this.anchor = first ? { id: first, until: Date.now() + 3000 } : null;
        this.reanchor = true;
        if(this.finding&&!this.findSelected)this.findJump=true;
        this.earlierError=null;
      } catch (e) {
        if(epoch===this.readEpoch&&!(this.historyClosed || this.presentationCurrent?.(presentation)===false))this.earlierError=String(e?.message??e);
      } finally {
        if(this.earlierRead===earlier)this.earlierRead=null;
        finish();
        if(epoch===this.readEpoch&&!this.historyClosed){this.loadingEarlier = false;if(this.presentationCurrent?.(presentation)!==false)cx.notify();}
      }
    });
  }

  // An opened tools row shows each call's output, read from the log only now.
  loadResults(row, cx) {
    if(this.presentationBlocked?.())return;
    const want = row.steps.filter((s) => s.out !== undefined && !this.results.has(s.id));
    if (!want.length || !this.path) return;
    this.historyRevision=(this.historyRevision??0)+1;
    for (const s of want) this.results.set(s.id, null);
    for (const k of this.results.keys()) { if (this.results.size <= KEEP) break; this.results.delete(k); }
    const offs = [...new Set(want.map((s) => s.out))].slice(0, 40);
    const path = this.path,epoch=this.readEpoch,resultEpoch=this.resultEpoch,presentation=this.presentationState?.().token ?? null;
    cx.spawn(async (cx) => {
      try {
        const output=await recordedOutput(args=>this.log(args),this,offs);
        if (path !== this.path || epoch!==this.readEpoch || resultEpoch!==this.resultEpoch || this.historyClosed) return;
        if(this.presentationCurrent?.(presentation)===false){
          for(const s of want)if(this.results.get(s.id)===null)this.results.delete(s.id);
          return;
        }
        for (const part of output.split("\x1e").slice(1)) {
          const nl = part.indexOf("\n");
          const off = Number(part.slice(0, nl));
          const line = part.slice(nl + 1).replace(/\n$/, "");
          for (const s of want) if (s.out === off) this.results.set(s.id, resultText(line, s.id) ?? "");
        }
      } catch {
        if(path===this.path&&epoch===this.readEpoch&&resultEpoch===this.resultEpoch)
          for(const s of want)if(this.results.get(s.id)===null)this.results.delete(s.id);
      }
      if(this.presentationCurrent?.(presentation)===false && path===this.path && epoch===this.readEpoch && resultEpoch===this.resultEpoch)
        for(const s of want)if(this.results.get(s.id)===null)this.results.delete(s.id);
      this.historyRevision=(this.historyRevision??0)+1;
      cx.notify();
    });
  }

  async follow(cx) {
    if(this.logFollowing)return;
    this.logFollowing=true;
    const wait = this.logWait = new BoundedWait();
    let last = 0;
    try { for (;;) {
      try {
        if(this.historyClosed)return;
        if((this.taskPanelHidden || this.presentationBlocked?.())) { wait.clear(); await cx.sleep(1000); continue; }
        const locateDue=!this.path||this.logUnverified||Date.now()-last>4000;
        if(locateDue)last=Date.now();
        await this.readLatest(cx,locateDue);
        if(this.historyClosed)return;
        if((this.taskPanelHidden || this.presentationBlocked?.()))continue;
        if(this.tailAhead){
          this.tailAhead=false;
          await this.readLatest(cx,false);
          if(this.historyClosed)return;
          if((this.taskPanelHidden || this.presentationBlocked?.()))continue;
        }
        if((this.role==='feature'||this.machine)&&this.phase==='unsupported') { await cx.sleep(2000); continue; }
        if (this.phase === "ended" && !this.swapping) {
          // A thread stays open on its notice; ✕ closes it.
          if (this.thread || this.companion || this.alternatePresentation) return;
          // An Assistant that ran and ended (its /exit, GitHub #1039): its tab stays, with Restart Assistant (the same
          // conversation, resumed) where its chat was. Closing it is the person's call.
          if (this.resumable()) { this.endedAssistant = true; cx.notify(); return; }
          // A Coordinator tab's chat stays: empty again, ready to start the next one. One that ended before it ever
          // ran (its CLI not found on another machine, GitHub #839) says why, and the message goes back in the box.
          if (this.role) {
            const lost = !this.path ? this.pending.filter((p) => p.msg || p.text) : [];
            const why = lost.length ? await this.endedWhy(this.addr) : "";
            this.startFresh();
            if (lost.length) {
              this.pending = this.pending.filter((p) => !lost.includes(p));
              if (!this.box.value().trim()) this.box.set_value(lost.map((p) => p.msg?.text ?? p.text).filter(Boolean).join("\n\n"));
              toast({ title: `The ${this.role === "coordinator" ? "Assistant" : this.role} ended before it started`, body: `${why || "It exited before it was ready."} Your message is back in the box.`, level: "error" });
            }
            cx.notify();
            return;
          }
          this.closeSelf();
          return;
        }
        if (this.historical) return;
        const verified=()=>this.presentationVerified?.()!==false&&!this.historyClosed&&!this.askRead?.error&&(this.chatRead?.phase==="ready"||this.logPending&&!this.path);
        // Process/output inspection is unrelated to transcript availability.
        // Its own single-flight owner rejects replies from an old agent.
        this.observeJobs(cx);
        await this.flag();
        // Its own start screen, while it has no session (or a card is still open).
        const k = this.ownTerminal();
        if (k && (starting(k) || openCard(this.addr))) { await this.screens.tick(this.addr, k); cx.notify(); }
        // The first message hc couldn't hand over (startAgent): once the agent is idle with no screen to answer.
        if (this.firstSend && k?.turn > 0) this.firstSend = null;
        if (verified() && this.firstSend && k?.status?.state === "idle" && !openCard(this.addr)) {
          const text = this.firstSend;
          this.firstSend = null;
          const sent = await this.sendIo(cx).hc(["send", this.addr, text]).catch(() => null);
          if (sent?.code !== 0) { if(this.machine){this.note={id:"remote-first",text:REMOTE_UNREADY};if(!this.box.value().trim())this.box.set_value(text);this.saveSoon(cx);}else this.firstSend = text; }
        }
        this.alerts(cx);
        if(verified())this.drainQueue(cx);
        // Dragged to the top with the scrollbar: no wheel said so.
        if (this.start && (this.range?.start ?? 9) <= 1) this.loadEarlier(cx);
        if (this.error) { this.error = null; cx.notify(); }
      } catch (e) {
        this.error = String(e?.message ?? e);
        cx.notify();
      }
      const working = this.status() === "working" || this.pending.length > 0 || starting(this.ownTerminal());
      if (!this.machine && this.path) {
        // Here: wake on the log's folder changing, and look again now and then anyway.
        const dir = this.path.slice(0, this.path.lastIndexOf("/"));
        // One watch at a time: the folder may stay quiet for hours.
        // A rejected watcher (or a synchronous open failure) is not the
        // end of the log follower. Use its existing bounded polling fallback.
        const watchFailed=Symbol("watch failed");
        const wake=await wait.next(cx,dir,()=>{
          try{return watchFolder(dir);}catch(e){return Promise.reject(e);}
        },4000,()=>watchFailed);
        if(wake===DISPOSED)return;
        if(wake?.value===watchFailed)await cx.sleep(4000);
      } else {
        wait.clear();
        await cx.sleep(working ? 1500 : 4000);
      }
    } } finally { wait.dispose(); this.logFollowing=false; }
  }

  // ---- sending ------------------------------------------------------------------------------

  // Enter: now (while the agent works, it takes it mid-turn). Ctrl+Enter while it
  // works: held, and sent by itself once it is free.
  send(cx, hold = false) {
    if(this.savedHistory)return;
    if ((this.taskPanelHidden || this.presentationBlocked?.())) return;
    if((this.machine||this.gatedFeature()) && this.phase!=="ready"){toast({title:"Remote conversation is not ready",body:REMOTE_UNREADY});return;}
    if (this.clipboardPaste) { toast({ title: 'Paste is still loading', body: 'Wait for the attachment to appear, then send.' }); return; }
    if(this.asks[0]&&this.cards.compactPermission?.(this.asks[0])){toast({title:"Approval in progress",body:"Your draft is kept. Wait for approval or choose Decide myself when available."});return;}
    // A picked "#space" goes as its mention, which names its target (core/mentions.js).
    const text = mentions.expandTasks(mentions.expand(this.box.value().trim(), this.picked), this.pickedTasks);
    this.picked = [];
    this.pickedTasks = [];
    // Also while the agent asks in its terminal: the words answer it there (deliver()).
    if (!text && !this.files.length) return;
    if((this.kind??this.choice?.sel?.agent)==='codex' && /^\/(status|skills)\s*$/.test(text) && this.files.length){toast({title:'Remove attachments to run this command',body:'Your draft and files are retained.'});return;}
    const msg = { id: `m${Date.now()}`, text, files: this.files, quote: this.quote, ...(this.machine ? { remoteTarget:terminalStamp(this.t) } : {}) };
    this.box.set_value("");
    // If the textarea still adds Enter's new line after this, take it out again.
    cx.timer.after(30, () => { if (!this.box.value().trim()) this.box.set_value(""); });
    this.files = [];
    this.quote = null;
    this.recall = -1;
    // /model (with or without a name) never reaches the CLI, which would keep it as the default
    // for every later agent: it opens the model picker instead, that model chosen.
    const mm = !msg.files.length && /^\/model(?:\s+(\S+))?\s*$/i.exec(text);
    if (mm) { this.quote = msg.quote; this.modelCommand(mm[1] ?? null, cx); this.saveSoon(cx); cx.notify(); return; }
    note("send", { n: msg.files.length });
    if (hold && this.status() === "working") this.queue.push(msg);
    else this.deliver(msg, cx);
    this.saveSoon(cx);
    this.pinned = true;
    this.stick = true;
    cx.notify();
  }

  // Enter (the textarea's submit and the key both say so; once is enough): takes the chosen
  // "/" command while the list shows, else sends (held with Ctrl).
  enter(cx, hold) {
    if(this.savedHistory)return;
    if(this.presentationBlocked?.())return;
    if (Date.now() - (this.enterAt ?? 0) < 120) return;
    this.enterAt = Date.now();
    const list = this.suggestions();
    if (list.length) {
      const c = list[Math.min(this.slashSel, list.length - 1)];
      if (c.task || c.space || c.skill || c.skillPicker) { this.pick(c, cx); const v = this.box.value(); cx.timer.after(30, () => this.box.set_value(v)); return; }
      if (this.box.value().trim() !== `/${c.name}`) { this.pick(c, cx); cx.timer.after(30, () => this.box.set_value(`/${c.name} `)); return; }
    }
    this.send(cx, hold);
  }

  nativeStatus(cx) {
    if(!this.addr){toast({title:'Starting the terminal',body:'Once the agent is ready, enter /status there to see its native status screen.'});this.startAgent(null,cx,true);return;}
    if(this.status()==='working'||this.asks.length||openCard(this.addr)) {
      toast({title:'Run /status in Terminal',body:'Finish the current turn or answer the pending prompt first.'});this.toTerminal();return;
    }
    cx.spawn(async()=>{const r=await this.sendIo(cx).hc(['send',this.addr,'/status']);if(r?.code)toast({title:'Status did not open',body:r.stderr??'Try /status in Terminal.'});else this.toTerminal();});
  }

  // A held message goes once the agent stops working (and isn't asking something).
  drainQueue(cx) {
    if(this.presentationBlocked?.() || this.presentationVerified?.()===false)return;
    if (!this.queue.length || this.phase !== "ready") return;
    const st = this.status();
    if (st === "working" || st === "blocked" || this.asks.length || openCard(this.addr) || this.pending.some((p) => !p.failed && !p.late)) return;
    const msg = this.queue.shift();
    if (msg.raw) this.sendIo(cx,this.addr,this.kind,msg.remoteTarget).hc(["send", this.addr, msg.text]);
    else this.deliver(msg, cx);
    this.saveSoon(cx);
    cx.notify();
  }

  deliver(msg, cx, verified = false) {
    if(this.savedHistory)return;
    if ((this.taskPanelHidden || this.presentationBlocked?.())) return;
    if(this.machine && this.addr && !verified){
      const address=this.addr,io=this.sendIo(cx,address,this.kind,msg.remoteTarget);
      cx.spawn(async(cx)=>{try{const target=await io.verify();if(this.addr!==address)throw new Error(REMOTE_UNREADY);msg.remoteTarget=target.stamp;this.deliver(msg,cx,true);}catch{
        this.pending.push({id:`pending-${msg.id}`,text:msg.text,at:Date.now(),msg,failed:REMOTE_UNREADY,notAttempted:true});this.saveSoon(cx);cx.notify();
      }});return;
    }
    // /model never reaches the CLI by any way in (held, or sent by another mod): send() says why.
    if ((this.kind??this.choice?.sel?.agent) === 'codex' && /^\/skills\s*$/.test(msg.text??'')) { this.box.set_value('$'); this.box.focus(); cx.notify(); return; }
    if ((this.kind??this.choice?.sel?.agent) === 'codex' && /^\/status\s*$/.test(msg.text??'')) { this.nativeStatus(cx); return; }
    const mm = !msg.files?.length && /^\/model(?:\s+(\S+))?\s*$/i.exec(msg.text ?? "");
    if (mm) { this.modelCommand(mm[1] ?? null, cx); return; }
    if (this.phase === "fresh") { this.startAgent(msg, cx); return; }
    // The CLI shows its own start screen (a card here): typed words could pick one of its
    // choices, so they wait until it is answered (drainQueue()).
    if (openCard(this.addr)) { this.queue.push(msg); return; }
    // A card asks (a question, a permission, a plan): the words answer it, as typing in the
    // CLI would (cards.js replyWith); the card's buttons still work too.
    if (this.asks.length && msg.text && !msg.files?.length) {
      const ask = this.asks[0];
      if(!this.askDecisionCurrent(ask,false)){this.box.set_value(msg.text);this.box.focus();this.saveSoon(cx);cx.notify();return;}
      if(this.machine&&ask.item){this.pending.push({id:`pending-${msg.id}`,text:msg.text,at:Date.now(),msg,failed:"Use Terminal to answer this remote question safely. Your text is kept.",notAttempted:true});this.saveSoon(cx);cx.notify();return;}
      if (ask.words.kind === 'permission' && permissionBlocked(nativePermission(ask,this.machine),'deny')) {
        this.box.set_value(msg.text); this.box.focus(); this.saveSoon(cx); cx.notify(); return;
      }
      const accepted=this.cards.replyWith(ask,msg.text,cx);
      if(accepted===false){this.box.set_value(msg.text);this.box.focus();this.saveSoon(cx);cx.notify();return;}
      this.replied = [...this.replied.slice(-20), { id: msg.id, text: msg.text, at: Date.now() }];
      return;
    }
    // Herdr tag lines before the words: the message it replies to, the tasks it mentions.
    const body = messageBody({ text: msg.text, quote: msg.quote?.text ?? null, tags: this.taskTags(msg.text) });
    const p = { id: `pending-${msg.id}`, text: msg.text, replyTo: msg.quote ? excerpt(msg.quote.text, 80) : null, files: msg.files.filter((f) => !f.image).map((f) => f.name),
      paths: msg.files.filter((f) => f.image).map((f) => f.path), at: Date.now(), sent: body,
      match: norm(msg.text).slice(0, 60) || null, msg };
    this.pending.push(p);
    const menu = msg.files.length ? null : slash.opensMenu(this.kind, msg.text);
    if (menu) this.note = { id: `note-${msg.id}`, text: `/${menu} opens a menu in the terminal. Switching to it.` };
    const address=this.addr,kind=this.kind,machine=this.machine,io=this.sendIo(cx,address,kind,msg.remoteTarget);
    cx.spawn(async (cx) => {
      let r;
      try {
        if(io.verify)await io.verify();
        if(this.addr!==address)throw new Error(REMOTE_UNREADY);
        const paths = await attach.deliver(msg.files, address, machine);
        p.sent = [body, ...paths].filter(Boolean).join("\n\n");
        if(this.addr!==address)throw new Error(REMOTE_UNREADY);
        // (a message with pictures: its Enter again if Claude Code lost it, sendTyped(); one that stayed in its box
        // last time gets only its Enter now, never typed twice)
        r = await sendTyped(io, address, kind, p.sent, SETTLE, !!msg.stuck);
        msg.stuck = !!r.stuck;
        // Its own dialog is open in its terminal (a question or a permission with no card
        // here): the words answer it the "Reply instead…" way.
        if (r.code !== 0 && refusal(r).kind === "blocked" && (this.kind === "claude" || this.kind === "codex")) r = await replyInstead(io,address,p.sent);
      } catch (e) {
        r = { code: 1, stderr: String(e?.message ?? e) };
      }
      // Kept as a bubble that sends again when pressed (clickRow), so nothing is lost.
      this.historySourceRevision=(this.historySourceRevision??0)+1;
      if (r.code !== 0) { p.failed = refusal(r).message; this.saveSoon(cx); cx.notify(); return; }
      // In the agent's terminal now: it's sent. The log has it only once taken, so it shows as
      // sent from here.
      this.historySourceRevision=(this.historySourceRevision??0)+1;
      p.delivered = true;
      if(this.machine)this.saveSoon(cx);
      cx.notify();
      // Mid-turn, Claude Code holds a typed message until its turn ends ("ctrl+enter to send
      // now"): send it now, so the agent takes it at once (it steers).
      if (kind === "claude") await steerNow(io,address);
      if (menu) {
        // A command with its own menu: show it where it works, the terminal.
        await cx.sleep(900);
        this.pending = this.pending.filter((x) => x !== p);
        this.note = null;
        this.toTerminal();
        return;
      }
      // Not in the log after a while, with the agent no longer busy: say so, and keep it until it shows up.
      for (let i = 0; i < 60 && this.pending.includes(p) && !p.failed; i++) {
        await cx.sleep(i ? 5000 : 20000);
      this.historySourceRevision=(this.historySourceRevision??0)+1;
        if (this.status() !== "working") { p.late = true; cx.notify(); break; }
      }
    });
  }

  // The agent waits on its own dialog in the terminal (a question, a permission): Esc closes it
  // (Claude Code hears the person declined it; Codex stops), then the words go as a message,
  // once it takes typing again.
  replyInstead(text, cx) {
    return replyInstead(this.sendIo(cx), this.addr, text);
  }

  // What core/send.js needs from here: hc, a sleep, the agent's status now.
  sendIo(cx,address=this.addr,kind=this.kind,expected=this.machine?terminalStamp(this.t):null) {
    const path=this.path, presentation=this.presentationState?.().token ?? null;
    const guard=fn=>(...args)=>{if(this.presentationCurrent?.(presentation)===false)return Promise.reject(new Error("Chat view changed. Retry from the displayed conversation."));return fn(...args);};
    // The person transport may fall back after an unacknowledged connect.
    // Fence its raw transports too, not just the initial outer call.
    const person= presentation!==null || this.alternatePresentation ? {hc:guard(hc),exec:guard(exec)} : {hc,exec};
    const io={ hc: presentation!==null || this.alternatePresentation ? asPerson(person) : personHc,
      send:(a,text,condition)=>sendAsPerson(person,a,text,condition), sleep: (ms) => cx.sleep(ms), status: () => this.status(),
      ...(address?.includes('/')&&kind&&agent.sessionOf(kind,path)?{checkSession:async t=>{const f=await exec("sh",["-c",FIND,"chat",kind,String(t.foreground.pid)],{on:address.split('/')[0]});return f.code===0&&sameSession(kind,path,f.stdout.trim().split('\n').pop());}}:{}) };
    if(presentation!==null || this.alternatePresentation){io.hc=guard(io.hc);io.send=guard(io.send);}
    if(this.gatedFeature()){
      if(!REMOTE_FEATURES_ENABLED||!address?.includes('/')||!this.nativeFeatureBinding)return {...io,verify:async()=>{throw new Error(REMOTE_UNREADY);},hc:async()=>remoteFailure()};
      return remoteChatIo({...io,checkSession:async t=>{
        const live=await this.verifyNativeFeature();
        return live.address===address&&live.record.kind===kind&&sameSession(kind,path,live.record.log)&&JSON.stringify(terminalStamp(t))===JSON.stringify(live.stamp);
      }},address,kind,expected);
    }
    if(this.taskView?.featureOwner&&address?.includes('/')){
      const view=this.taskView,key=this.taskKey;
      return remoteChatIo({...io,checkSession:async t=>{
        if(this.taskView!==view||!liveTaskTerminal(t,key,view))return false;
        try{await checkedTaskCore(key.machine,view.featureOwner);}catch{return false;}
        return io.checkSession?io.checkSession(t):true;
      }},address,kind,expected);
    }
    return remoteChatIo(io,address,kind,expected);
  }

  // A message that didn't go, pressed: it goes again.
  // An agent that ended before it was ready: the last thing its terminal said ("sh: exec: claude: not found"), or "".
  async endedWhy(addr) {
    if (!addr) return "";
    const r = await hc(["read", addr, "--lines", "8"]).catch(() => null);
    const last = String(r?.stdout ?? "").split("\n").map((l) => l.trim()).filter(Boolean).pop() ?? "";
    return last ? `It said: ${last.slice(0, 200)}` : "";
  }

  retry(p, cx) {
    if(this.presentationBlocked?.())return;
    this.pending = this.pending.filter((x) => x !== p);
    if(this.machine && p.msg)p.msg.remoteTarget=terminalStamp(this.t);
    this.deliver(p.msg, cx);
  }

  // Claude Code's "send now" for a message it queued while working: Ctrl+Enter, only when its
  // screen offers it (pressed on an empty prompt it would do something else).
  steerNow(cx) {
    return steerNow(this.sendIo(cx), this.addr);
  }

  // A queued line's row (pendingRows()): its own key, so a press on it is Send now.
  queuedLine(of) {
    return { kind: "queued", id: `qn:${of}` };
  }

  // Send now on a message in Claude Code's own queue (#662): one its screen didn't offer Ctrl+Enter for in time
  // (steerNow() after a send gives up after about a second) waits there until its turn ends. Pressed again here.
  sendQueuedNow(cx) {
    this.steering = true;
    cx.notify();
    cx.spawn(async (cx) => {
      const ok = await this.steerNow(cx).catch(() => false);
      this.steering = ok ? null : WORDS.notNow;
      cx.notify();
      if (!ok) { await cx.sleep(4000); this.steering = null; cx.notify(); }
    });
  }

  // A held message sent at once (the agent takes it mid-turn).
  sendQueued(msg, cx) {
    if(this.presentationBlocked?.())return;
    if (!this.takeQueued(msg)) return;
    if (msg.raw) this.sendIo(cx,this.addr,this.kind,msg.remoteTarget).hc(["send", this.addr, msg.text]);
    else this.deliver(msg, cx);
    this.saveSoon(cx);
  }

  // A queued row can still be visible when drainQueue has already claimed
  // it. In that case neither discard nor Edit may imply it stayed unsent.
  takeQueued(msg) {
    const i = this.queue.indexOf(msg);
    if (i < 0) {
      toast({ title: "Message is no longer held", body: "It may already have reached the agent. Check the conversation.", level: "info" });
      return false;
    }
    this.queue = this.queue.filter((_, n) => n !== i);
    return true;
  }

  // Stop: the CLI's own interrupt. The working line says "Stopping…" until it is idle.
  stop(cx) {
    if (this.status() !== "working") return;
    this.stopping = true;
    hc(["interrupt", this.addr]);
    cx.notify();
  }

  // A held message back into the box, to change it before it goes.
  editQueued(msg, cx) {
    if (!this.takeQueued(msg)) return;
    const now = this.box.value().trim();
    this.box.set_value(now ? `${msg.text}\n\n${now}` : msg.text);
    this.addFiles(msg.files);
    if (msg.quote && !this.quote) this.quote = msg.quote;
    this.box.focus();
    this.saveSoon(cx);
  }

  // Up in an empty box (or one showing a recalled message): the previous message again.
  recallStep(dir) {
    const mine = [...(this.conv?.items ?? []).filter((x) => x.kind === "user" && x.text && !x.from).map((x) => x.text), ...this.pending.map((p) => p.text)];
    const list = [...new Set(mine.reverse())];
    if (!list.length) return false;
    const next = this.recall + dir;
    if (next < -1 || next >= list.length) return true;
    this.recall = next;
    this.recalled = next < 0 ? "" : list[next];
    this.box.set_value(this.recalled);
    return true;
  }

  // ---- slash commands -----------------------------------------------------------------------

  suggestions() {
    // Enter's new line may already be in the box when the submit comes.
    const v = this.box.value().replace(/\n+$/, "");
    if (this.slashOff === v) return [];
    // "#" at the end: the spaces this agent reaches (a pick names one for it).
    const h = mentions.typing(v);
    if (h !== null) {
      const sp = mentions.match(this.reach?.spaces ?? [], h.toLowerCase()).map((x) => ({ space: x, name: `#${x.name}`, about: x.route ? x.machine : "This machine", key: `space-${x.id}` }));
      if (sp.length) return sp;
    }
    // "@" at the end: the tasks on this agent's machine (herdr-task), by ID or title; a pick names
    // the exact one (its folder when not this one's).
    const at = mentions.typingTask(v);
    if (at !== null) {
      const tk = mentions.matchTasks(this.mentionableTasks().map((x) => ({ ref: taskRef(x), title: x.title, status: SECTION_DOT[x.status ?? x.state] ?? x.state, at: x.ready_at ?? x.started ?? 0, x })), at, 8)
        .map(({ x }) => ({ task: x, name: `@${taskRef(x)}`, about: x.title, state: x.status_text ?? x.state, key: `task-${x.folder}-${taskRef(x)}` }));
      if (tk.length) return tk;
    }
    const sk = slash.skillSuggestions(v, this.skills ?? []); if (sk !== null) return sk;
    const w = slash.typing(v);
    if (w === null || !this.cmds.length) return [];
    return slash.match(this.cmds, w).map(c => ({...c,skillPicker:(this.kind??this.choice?.sel?.agent) === "codex" && c.name === "skills"}));
  }

  pick(c, cx) {
    if(c.skillPicker){this.box.set_value("$");this.slashOff=null;this.box.focus();cx.notify();return;}
    if (c.skill) {
      const text=this.box.value().replace(/(?:\/)?\$[\w:.-]*$/,`$${c.name} `); this.box.set_value(text); this.slashOff=text;
    } else if (c.space) {
      const next = mentions.pickInto(this.box.value(), c.space);
      this.picked = [...this.picked.filter((x) => x.name !== c.space.name), c.space];
      this.box.set_value(next);
      this.slashOff = next.replace(/\n+$/, "");
    } else if (c.task) {
      const t = { ref: taskRef(c.task), route: "", folder: c.task.folder ?? "" };
      const next = mentions.pickTaskInto(this.box.value(), t, this.pickedTasks);
      this.pickedTasks = [...this.pickedTasks.filter((x) => x.ref !== t.ref), t];
      this.box.set_value(next);
      this.slashOff = next.replace(/\n+$/, "");
    } else {
      this.box.set_value(`/${c.name} `);
      this.slashOff = `/${c.name} `;
    }
    this.box.focus();
    cx.notify();
  }

  // ---- a chat with no agent yet (Coordinator tab) --------------------------------------------

  // A linked Feature (or a stage-2 owner row) must never consult the
  // legacy ID-only local slot, even if a restored Chat has the same bare ID.
  gatedFeature() {
    return Boolean(this.nativeFeatureBinding||this.t?.labels?.['herdr.feature.start'])||this.role==='feature'&&Boolean(this.machine||this.addr?.includes('/')||this.origin?.includes('/')||
      props()?.space?.includes('/')||this.lastPane?.includes('/')||this.featureRecord?.creation||this.t?.labels?.['herdr.feature.start']);
  }
  // This slot's live agent, if one was started.
  currentFeature() {
    if(this.gatedFeature())return null;
    return (shared('workspace.features')??[]).find(r=>r.id===this.feature&&!r.misplaced&&!r.space?.includes('/')) ?? this.featureRecord ?? {id:this.feature,space:this.slotRec()?.space??props()?.space};
  }
  rebindFeature(resume,cx) {
    if(this.alternatePresentation)return;
    if(this.gatedFeature()||this.slotRec()?.pane!==resume.pane||this.slotRec()?.space!==resume.record.space)return;
    this.featureRecord=resume.record;
    this.resumeMissing=false;
    this.endedAssistant=false;
    if(this.addr!==resume.address||this.phase==='unsupported'||this.phase==='ended')this.follow_to(resume.address);
    cx.spawn(async cx=>this.follow(cx));
    cx.spawn(async cx=>this.watchAsks(cx));
    cx.notify();
  }
  slotAgent() {
    if(this.role==='feature'){
      if(this.gatedFeature())return null;
      const owners=terminals().filter(k=>runningFeatureAssistant(k,this.currentFeature()));
      return owners.length===1?owners[0].address:null;
    }
    const space=props()?.space??this.slotRec()?.space;
    if(space?.includes('/')){
      const [machine,id]=space.split('/');const owners=terminals().filter(x=>x.state==='live'&&x.address.startsWith(`${machine}/`)&&x.labels?.['herdr.chat.slot']===this.slot&&x.labels?.['herdr.role']===this.role&&x.labels?.['herdr.coordinator.space']===id);
      return owners.length===1?owners[0].address:null;
    }
    return terminals().find((x) => x.state === "live" && x.labels?.["herdr.chat.slot"] === this.slot)?.address ?? null;
  }

  // An empty slot chat whose agent is running after all: follow it, as if found at the start.
  adoptSlot(cx) {
    if(this.alternatePresentation || this.presentationBlocked?.())return;
    if (this.addr || this.phase !== "fresh") return;
    // Older saved first messages cannot authorize a launch on reconnect.
    const waited = this.pending.filter((p) => p.waiting);
    if (waited.length && online(waited[0].machine)) {
      for(const p of waited){p.waiting=false;p.failed="Send deliberately after reconnecting. Your text is kept.";p.notAttempted=true;}
      this.saveSoon(cx);cx.notify();
    }
    const a = this.slotAgent();
    if (!a) return;
    this.addr = a;
    this.machine = a.includes("/") ? a.split("/")[0] : null;
    this.path = null;
    this.reset();
    this.phase = "finding";
    cx.spawn(async (cx) => this.follow(cx));
    cx.spawn(async (cx) => this.watchAsks(cx));
    cx.notify();
  }

  // This chat's pane and tab, from mods/coordinator's record (shared "coordinator.slots"); else
  // the only chat pane in its tab without an agent.
  slotRec() {
    if(this.gatedFeature())return null;
    return shared("coordinator.slots")?.[this.slot] ?? null;
  }
  slotPane() {
    if(this.gatedFeature())return null;
    const rec = this.slotRec();
    if (rec?.pane && panes().some((p) => p.pane === rec.pane&&p.mod==='chat')) return rec.pane;
    const taken = new Set(terminals().filter((k) => k.state === "live").map(chatPane).filter(Boolean));
    const tab = rec?.tab ?? focused()?.tab;
    const free = panes().filter((p) => p.mod === "chat" && p.tab === tab && !taken.has(p.pane));
    return free.length === 1 ? free[0].pane : null;
  }

  // The first message starts the agent (its template), parked behind this chat, with the
  // message as its task; then the chat follows it as usual.
  startAgent(msg, cx, thenTerminal = false) {
    if(this.alternatePresentation)return;
    if ((this.taskPanelHidden || this.presentationBlocked?.())) return;
    if(this.gatedFeature()){
      if(msg&&!this.box.value().trim()){
        this.box.set_value(msg.text);this.files=msg.files;this.quote=msg.quote;this.saveSoon(cx);
      }
      toast({title:REMOTE_FEATURES_GATED,level:'info'});cx.notify();return;
    }
    if (this.phase === 'starting') return;
    if (this.slotAgent()) {
      this.adoptSlot(cx);
      if (msg) {this.pending.push({id:`pending-${msg.id}`,text:msg.text,at:Date.now(),msg,failed:"The Assistant opened in another view. Retry your message deliberately.",notAttempted:true});this.saveSoon(cx);}
      if (thenTerminal) this.toTerminal();
      return;
    }
    const pane = this.slotPane();
    if (!pane) { toast({ title: "Couldn't start the Assistant", body: "This chat hasn't found its pane. Try again in a moment.", level: "error" }); return; }
    const rec = this.slotRec();
    const space = spaces().find((x) => x.id === (props()?.space ?? rec?.space));
    const machine = space?.machine ?? null;
    let folder = props()?.folder ?? rec?.folder ?? space?.folder ?? null;
    // Assistants start from the "assistant" template (chats saved before it was renamed say "coordinator").
    const named = props()?.template ?? this.role;
    const template = named === "coordinator" ? "assistant" : named;
    // No message (the header's Terminal): the template alone.
    const reply = msg?.quote ? `<hc reply-to="${excerpt(msg.quote.text, 80)}"/>\n` : "";
    // Files here go as their paths; on another machine they follow once it runs (hc put needs it).
    const local = machine || !msg ? [] : msg.files.map((f) => f.path);
    let task = msg ? [reply + msg.text, ...local].filter(Boolean).join("\n\n") : "";
    const featureRecord = this.feature ? this.currentFeature() : this.featureRecord;
    if (this.feature) task = featureTask(featureRecord ?? { id: this.feature }, task);
    const p = msg ? { id: `pending-${msg.id}`, text: msg.text, replyTo: msg.quote ? excerpt(msg.quote.text, 80) : null, files: msg.files.filter((f) => !f.image).map((f) => f.name),
      paths: msg.files.filter((f) => f.image).map((f) => f.path), at: Date.now(), sent: task, match: norm(msg.text).slice(0, 60) || null, ...(machine ? {msg} : {}) } : { failed: null };
    if (msg) this.pending.push(p);
    // Its machine offline: said plainly under the message, which starts it once the machine is
    // back (adoptSlot); nothing is lost meanwhile.
    if (machine && !online(machine)) {
      if (msg) {this.pending=this.pending.filter(x=>x!==p);this.box.set_value(msg.text);this.files=msg.files;this.quote=msg.quote;this.saveSoon(cx);toast({title:"Remote machine is offline",body:"Your draft is kept. Send again when connected."});}
      else toast({ title: `${machine} is offline`, body: "Try opening it again when connected." });
      cx.notify();
      return;
    }
    this.phase = "starting";
    cx.notify();
    cx.spawn(async (cx) => {
      // A still-empty Assistant may have been opened before its space folder changed.
      if(this.role==='coordinator'&&space)folder=await projectFolder(space);
      let address;
      const spec = { slot: this.slot, pane, tab: rec?.tab, role: this.role, template, space, folder,
        settings: this.choice?.sel ?? props()?.settings, featureRecord, task };
      try {
        if (this.choice?.data && !Object.keys(this.choice.data.menus).length)
          throw new Error("No supported agents installed on this machine.");
        if(this.role==='feature'){
          if(spec.space?.machine||spec.space?.id?.includes('/')||this.addr?.includes('/'))throw new Error(REMOTE_FEATURES_GATED);
          spec.featureRecord=await workspaceCall('feature-get',{id:this.feature,space:spec.space?.id});
        }
        address = await startRole(spec);
      }
      catch (error) {
        p.failed = String(error.message ?? error);
        toast({ title: "Assistant did not start", body: p.failed, level: "error" });
        if (msg) { this.pending = this.pending.filter(x => x !== p); if (!this.box.value().trim()) {this.box.set_value(msg.text);this.files=msg.files;this.quote=msg.quote;}this.saveSoon(cx); }
        this.phase = "fresh"; cx.notify(); return;
      }
      // Another view may have won the shared launch. Its first prompt is already in flight;
      // retain this Chat's message to deliver afterwards rather than start again or lose it.
      if (msg && roleStart(spec)?.task !== task) { this.pending = this.pending.filter(x => x !== p); this.pending.push({...p,msg,failed:"First message not confirmed. Retry deliberately."});this.saveSoon(cx); }
      // Remember what the person asked: the agent's first message is the template's words with it.
      if (msg) {
        this.firstTask = msg.text;
        fs.mkdir(`${appHome()}/data/chat-first`, { recursive: true }).then(() => fs.writeFile(this.firstFile, msg.text)).catch(() => {});
      }
      if(machine&&msg&&roleStart(spec)?.task===task)p.delivered=true;
      this.addr = address;
      this.machine = this.addr.includes("/") ? this.addr.split("/")[0] : null;
      await this.flag();
      this.phase = "finding";
      this.wasFocused = false;
      if (machine && msg?.files.length && roleStart(spec)?.task === task) {
        // The message was taken but attachments have not been delivered. Keep
        // them in the composer rather than replaying them after a reconnect.
        this.files=[...this.files,...msg.files];this.saveSoon(cx);
      }
      cx.spawn(async (cx) => this.follow(cx));
      cx.spawn(async (cx) => this.watchAsks(cx));
      cx.notify();
      // From the header's Terminal: show its terminal once it runs (the usual Chat → Terminal).
      if (thenTerminal) {
        for (let i = 0; i < 40 && terminals().find((k) => k.address === this.addr)?.state !== "live"; i++) await cx.sleep(250);
        this.toTerminal();
      }
    });
  }

  // Before the first message: what the agent will start on (the model button in the box), from
  // props.settings (Shepherdr settings, given when its tab opened), else the CLI's own default.
  // A pick there just changes it: nothing runs yet, so nothing is lost. Kept per slot, so a
  // reload keeps it. On another machine, what is installed there.
  loadChoice(cx) {
    const space = spaces().find((x) => x.id === (props()?.space ?? this.slotRec()?.space));
    if (this.choice) return;
    this.choice = { sel: null, data: null };
    cx.spawn(async (cx) => {
      try {
        const data = await choices.loadChoices(space?.machine ?? null);
        let kept = null;
        try { kept = JSON.parse(localStorage.getItem(`choice:${this.slot}`) ?? "null"); } catch {}
        let st = props()?.settings ?? kept;
        if(st==null&&this.role==='feature')st=this.featureRecord?.settings??featureSettings(shepherdrFor(await readShepherdr(),space?.id));
        // A saved assignment on a linked machine is not permission to switch
        // to a different CLI or account when that assignment is unavailable.
        const sel = st?.agent ? { perm: data.permDefault[st.agent], effort: null, fast: false, ...st } : data.defaults ? { ...data.defaults } : null;
        this.choice = { sel, data, key: this.choice.key };
        if(sel?.agent==='codex' && !choices.choiceIssue(data,sel)) { const selected=await agent.profilePick(sel,space?.machine??null); this.skills=await slash.skills(space?.machine??null,props()?.folder??space?.folder,selected.home??data.codexDefaults?.home);this.cmds=await slash.commands('codex',space?.machine??null,space?.folder); }
      } catch { if (!this.choice?.data) this.choice = null; }
      cx.notify();
    });
  }

  get firstFile() { return `${appHome()}/data/chat-first/${safe(this.slot ?? this.originKey)}.txt`; }

  // What the person asked when this chat started its agent (firstFile), also when the chat was
  // opened again by the agent's address after a reload (no slot here: the agent's labels name it,
  // #592). Read again only when the names it could be under change.
  loadFirst(cx, labels) {
    if(this.gatedFeature())return; // no legacy slot's initial text or replay
    const keys = firstKeys({ slot: this.slot, labels, origin: this.originKey, addr: this.addr });
    const sig = keys.join("|");
    if (!keys.length || this.firstFor === sig) return;
    this.firstFor = sig;
    cx.spawn(async (cx) => {
      for (const k of keys) {
        const text = await fs.readFile(`${appHome()}/data/chat-first/${safe(k)}.txt`, "utf8").catch(() => null);
        if (text) { this.firstTask = text; cx.notify(); return; }
      }
    });
  }

  // The empty state: what to do, and what the assistant does.
  fresh(t) {
    const starting = this.phase === "starting";
    return v_flex().flex_1().min_h(0).items_center().justify_center().px(24).gap(6)
      .child(div().text_size(TEXT.title).font_medium().text_color(t.foreground).child(starting ? WORDS.startingAssistant : WORDS.emptyTitle))
      .child(div().max_w(380).text_center().text_size(TEXT.label).text_color(t.dim)
        .child(WORDS.emptyBody));
  }

  // ---- find (Ctrl+F) ----------------------------------------------------------------------------

  openFind(cx) {
    if(this.presentationBlocked?.())return;
    const presentation=this.presentationState?.().token ?? null;
    if(!this.savedHistory)note("feature", { type: "chat-find" });
    this.finding = true;
    this.findJump = true;
    cx.timer.after(0, () => { if(this.presentationCurrent?.(presentation)!==false&&this.finding&&!this.historyClosed&&focused()?.pane===this.myPane())this.findBox.focus(); });
    cx.notify();
  }

  closeFind(cx) {
    if(this.presentationBlocked?.())return;
    this.findCloseAnchor=this.findSelected?.logicalId??this.findSelected?.id;
    this.finding = false;
    this.findBox.set_value("");
    this.findSnapshot=null;this.findSelected=null;this.findIdx=0;this.findJump=false;
    if(!this.savedHistory)this.box.focus();
    cx.notify();
  }

  findQuery() {
    return this.finding ? this.findBox.value().trim() : "";
  }

  projectFind(text) {
    const cache=this.findProjectionCache??={rows:new Map(),bytes:0};
    const old=cache.rows.get(text);
    if(old)return old.projection;
    const projection=markdownProjection(text), cost=(text.length+projection.html.length)*2;
    if(cost<=2*1024*1024){
      while(cache.rows.size>=4096||cache.bytes+cost>8*1024*1024){
        const first=cache.rows.keys().next().value;cache.bytes-=cache.rows.get(first).cost;cache.rows.delete(first);
      }
      cache.rows.set(text,{projection,cost});cache.bytes+=cost;
    }
    return projection;
  }

  // Every hit comes from the same prepared text that will be painted.
  findData(row,q,limit=FIND_LIMITS.matches) {
    if(!q || row.waiting || row.failed || row.kind==='pending'&&!row.delivered)return {query:q,hits:[],limited:false};
    if(limit<=0)return {query:q,hits:[],limited:true};
    if(row.find?.query===q){const f=row.find;return {...f,hits:f.hits.slice(0,limit),limited:f.limited||f.hits.length>limit};}
    const text=String(row.text??row.code??'');
    if(['user','pending','agent','brief','ask'].includes(row.kind)){
      const md=['user','pending'].includes(row.kind)?typed(this.mentionsIn?.(text)??text):row.kind==='brief'&&!row.who?literal(text):this.mentionsIn?.(text)??text;
      const projection=row.findHtml??this.projectFind(md), got=markdownRanges(projection,q,limit);
      const raw=literalRanges(text,q,limit),person=['user','pending'].includes(row.kind);
      if(row.findHtml||got.hits.length&&(!person||got.hits.length===raw.ranges.length))return projection.compatible!==false&&!projection.limited
        ?{query:q,...got,projection}:{query:q,...got,contextOnly:true};
      // A person's message is literal in web Chat. If the native Markdown
      // renderer hides a character, keep the original occurrence in a clearly
      // labelled source readout instead of inventing a visible match.
      return {query:q,hits:raw.ranges.map(r=>({...r,part:0,text})),limited:got.limited||raw.limited,source:true};
    }
    if(row.kind==='imgs'){
      const hits=[];let limited=false;
      for(const [part,path] of (row.paths??[]).entries()){
        const label=String(path).split('/').pop(), got=literalRanges(label,q,Math.max(0,limit-hits.length));
        limited||=got.limited;hits.push(...got.ranges.map(r=>({...r,part,text:label})));
      }
      return {query:q,hits,limited,imageNames:true,source:true};
    }
    if(['code','diagram','error','video','askend','pilot','tasknews','artifact'].includes(row.kind)){
      const shown=row.kind==='code'?String(row.display??row.code??''):row.kind==='diagram'?String(row.code??''):text;
      const raw=literalRanges(shown,q,limit);
      if(row.kind==='diagram'&&!raw.ranges.length){
        const hits=[];let limited=raw.limited;
        for(const [part,label] of diagramLabelTexts(row.drawing??row.result?.drawing).entries()){
          const got=literalRanges(label,q,Math.max(0,limit-hits.length));limited||=got.limited;
          hits.push(...got.ranges.map(r=>({...r,part,text:label})));
        }
        return {query:q,hits,limited,labels:true};
      }
      return {query:q,hits:raw.ranges.map(r=>({...r,part:0,text:shown})),limited:raw.limited||row.kind==='code'&&row.code?.length>shown.length,source:['code','diagram'].includes(row.kind)};
    }
    return {query:q,hits:[],limited:false};
  }

  findMatches(rows) {
    const plan=this.history?.snapshot;
    if(plan?.rows===rows)return plan.findQuery===this.findQuery()?plan.found:[];
    const q=this.findQuery(),out=[];
    if(!q)return out;
    for(const [index,row] of rows.entries()){
      const f=this.findData(row,q);
      if(f.hits.length)out.push({index,id:row.id,n:f.hits.length,hits:f.hits,source:f.source});
    }
    return out;
  }

  findRow(matches) {
    const plan=this.history?.snapshot;
    if(plan?.found===matches){
      let lo=0,hi=plan.findEnds.length;
      while(lo<hi){const mid=Math.floor((lo+hi)/2);if(this.findIdx<plan.findEnds[mid])hi=mid;else lo=mid+1;}
      return matches[Math.min(lo,matches.length-1)]??null;
    }
    let k=this.findIdx;
    for(const m of matches){if(k<m.n)return m;k-=m.n;}
    return matches.at(-1)??null;
  }

  findOccurrence(matches) {
    const row=this.findRow(matches);
    if(!row)return null;
    const plan=this.history?.snapshot;
    const at=plan?.found===matches?(plan.findOffsets.get(row.id)??0):matches.slice(0,matches.indexOf(row)).reduce((n,m)=>n+m.n,0);
    const hit=row.hits[Math.max(0,Math.min(row.n-1,this.findIdx-at))];
    return {...hit,id:row.id,source:row.source,logicalId:row.logicalId,ordinal:(row.logicalOffset??0)+Math.max(0,Math.min(row.n-1,this.findIdx-at))};
  }

  syncFind(plan) {
    if(plan===this.findSnapshot||plan.findQuery!==this.findQuery())return;
    this.findSnapshot=plan;
    if(!plan.findQuery&&this.findCloseAnchor){
      const id=this.findCloseAnchor;this.findCloseAnchor=null;
      if(plan.positions.has(id)){this.anchor={id,until:Date.now()+3000};this.reanchor=true;this.pinned=false;}
    }
    const old=this.findSelected;
    if(old){
      let row=plan.findById.get(old.id),at=row?.hits.findIndex(h=>h.part===old.part&&h.start===old.start)??-1;
      // Resizing can change a code/Markdown chunk boundary. Its logical
      // occurrence within the original message part is unchanged.
      if(old.logicalId){
        const same=plan.findLogical.get(old.logicalId)?.find(m=>old.ordinal>=m.logicalOffset&&old.ordinal<m.logicalOffset+m.n);
        if(same){row=same;at=old.ordinal-same.logicalOffset;}
      }
      if(at>=0){this.findIdx=plan.findOffsets.get(row.id)+at;if(row.id!==old.id||row.hits[at].start!==old.start)this.findJump=true;}
      else {this.findIdx=Math.min(this.findIdx,Math.max(0,plan.findTotal-1));this.findJump=true;}
    }else this.findIdx=0;
    this.findSelected=this.findOccurrence(plan.found);
    if(old?.id!==this.findSelected?.id||old?.part!==this.findSelected?.part||old?.start!==this.findSelected?.start){this.refreshFindLink(old?.id);this.refreshFindLink(this.findSelected?.id);}
  }

  // Only the current and previous retained link views need to repaint on a
  // step. A keyboard press must not rebuild the entire prepared history.
  refreshFindLink(id) {
    const work=this.linkMarkdownWork,entry=work?.rows.get(id);
    if(!entry||!entry.linked)return;
    entry.ready=false;entry.token++;work.pending.add(entry);
    if(work.cx)this.scheduleLinkedMarkdown(work.cx);
  }

  findStep(d,rows,cx) {
    if(this.history?.snapshot&&(!this.historyCurrent(this.history.snapshot)||this.history.snapshot.rows!==rows))return;
    const matches=this.findMatches(rows);
    const total=this.history?.snapshot?.found===matches?this.history.snapshot.findTotal:matches.reduce((n,m)=>n+m.n,0);
    if(!total)return;
    const old=this.findSelected;
    this.findIdx=(this.findIdx+d+total)%total;
    this.findSelected=this.findOccurrence(matches);
    this.refreshFindLink(old?.id);this.refreshFindLink(this.findSelected?.id);
    this.findJump=true;cx.notify();
  }

  findFor(row) {
    const f=row.find;
    return f?.query===this.findQuery()&&f.hits.length?f:null;
  }

  findColors(t) {return {match:t.accent+"55",active:t.accent+"99"};}

  findActive(row,f) {
    const active=this.findSelected;
    return active?.id===row.id?f.hits.find(h=>h.part===active.part&&h.start===active.start):null;
  }

  // The find bar: the box, how many, up and down, earlier messages, close.
  findBar(t, rows) {
    const matches = this.findMatches(rows);
    const total = this.history?.snapshot?.found===matches?this.history.snapshot.findTotal:matches.reduce((n,m)=>n+m.n,0);
    const q = this.findQuery();
    const plan=this.history?.snapshot;
    const searching=!!q&&(!plan||plan.findQuery!==q);
    const partial=Boolean(this.start)||Boolean(plan?.findLimited);
    const count = !q ? "" : searching ? "Searching…" : total ? `${Math.min(this.findIdx, total-1)+1} of ${total}${plan?.findLimited?"+":""}${partial?" loaded":""}` : `${WORDS.noMatches}${partial?" loaded":""}`;
    const current=!searching&&this.findSelected, context=current&&findContext(current.text,current,40);
    const colors=this.findColors(t);
    const matchingDiagram = this.findDiagram(rows, matches);
    const icon = (id, path, fn) => div().id(id).size(22).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer()
      .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => { cx.stop_propagation(); fn(cx); cx.notify(); })
      .child(svg(path).size(14));
    const take = (fn) => (_e, cx) => { fn(cx); cx.stop_propagation(); cx.notify(); };
    return v_flex().id("chat-find").flex_none().w_full().border_b(1).border_color(t.border).bg(t.background)
      .key_context("chat_find")
      .on_action("chat_find_close", take((cx) => this.closeFind(cx)))
      .on_action("chat_find_next", take((cx) => this.findStep(1, rows, cx)))
      .on_action("chat_find_prev", take((cx) => this.findStep(-1, rows, cx)))
      .on_action("chat_find_expand", take(() => this.expandFindDiagram(rows)))
      .child(h_flex().w_full().h(40).px(8).gap(4).items_center()
      .child(svg("mods/chat/search.svg").size(14).flex_none().text_color(t.dim))
      .child(Input.new(this.findBox).flex_1().text_size(13).text_color(t.foreground))
      .child(div().flex_none().font_family(settings().font_family ?? "JetBrains Mono").text_size(11.5).text_color(t.dim).child(count))

      .child(icon("find-prev", "mods/chat/chevron-up.svg", (cx) => this.findStep(-1, rows, cx)))
      .child(icon("find-next", "mods/chat/chevron-down.svg", (cx) => this.findStep(1, rows, cx)))
      .when(!!matchingDiagram,el=>el.child(div().id("find-expand-diagram").h(24).px(6).flex_none().rounded(6)
        .cursor_pointer().text_size(12).text_color(t.accent).accessibility_label("Expand diagram (Ctrl+Enter)")
        .hover(st=>st.bg(t.hover)).on_click(take(()=>this.expandFindDiagram(rows))).child("Expand ↗")))
      .child(icon("find-x", "mods/chat/x.svg", (cx) => this.closeFind(cx))))
      .when(!!context,el=>el.child(h_flex().w_full().px(10).pb(4).gap(4).items_center()
        .child(div().flex_none().text_size(11).text_color(t.dim).child(current.source?"Source match":"Match"))
        .child(div().flex_1().min_w(0).max_h(48).overflow_hidden().text_size(12).text_color(t.foreground).child(TextView.html("chat-find-context",`<span>${escapeHtml(context.before)}<mark color="${colors.active}">${escapeHtml(context.match.slice(0,160))}</mark>${escapeHtml(context.after)}</span>`).scrollable(false).selectable(true)))))
      .when(Boolean(this.start)||Boolean(plan?.findLimited), el=>el.child(h_flex().w_full().px(10).pb(5).gap(6).items_center()
        .child(div().flex_1().min_w(0).text_size(11).text_color(t.dim).child(plan?.findLimited?"Search limit reached; results are partial.":this.savedHistory&&this.savedReading?"Loading earlier history; search updates as it arrives.":"Only loaded history is searched."))
        .when(!!this.start,el=>el.child(div().id("find-earlier").px(6).py(3).rounded(5).flex_none().text_size(12).text_color(t.accent)
          .when(!this.loadingEarlier&&(this.records?.length??0)<FIND_LIMITS.pageRecords, b=>b.cursor_pointer().hover(st=>st.bg(t.hover)).on_click((_e,cx)=>{cx.stop_propagation();this.loadEarlier(cx);}))
          .child(this.loadingEarlier?"Loading…":(this.records?.length??0)>=FIND_LIMITS.pageRecords?"History limit":WORDS.searchEarlier)))));
  }

  // ---- spaces (#shop) -------------------------------------------------------------------------

  // The spaces the agent's machine reaches, from its herdr-task reach map (what tell-assistant
  // follows); none there yet: the spaces on its own machine.
  async loadReach() {
    const address=this.addr,machine=this.machine,pid=this.t?.foreground?.pid,presentation=this.presentationState?.().token ?? null;
    const r = await exec("sh", ["-c", mentions.REACH_FILE], { on: machine }).catch(() => null);
    if(this.presentationCurrent?.(presentation)===false||this.historyClosed||address!==this.addr||machine!==this.machine||pid!==this.t?.foreground?.pid)return;
    let graph = null;
    try { graph = JSON.parse(r?.stdout || "null")?.graph ?? null; } catch {}
    const here = graph ? null : (spaces() ?? []).filter((x) => (x.machine ?? null) === (this.machine ?? null))
      .map((x) => ({ id: String(x.id).split("/").pop(), name: x.name, route: "", machine: this.machine ?? "", target: String(x.id).split("/").pop(), assistant: false }));
    const next = { from: graph?.core?.name ?? this.machine, spaces: graph ? mentions.reachable(graph) : here };
    // Polls marshal new objects even when nothing changed. Compare outside
    // render so neither history nor retained Markdown is invalidated by them.
    if(JSON.stringify(next)!==JSON.stringify(this.reach))this.reach=next;
  }

  // A message's words with each #-mention in plain markdown: its name and machine, and "out of
  // reach" when this agent can't reach that space.
  mentionsIn(text) {
    if (!mentions.hasMention(text)) return text;
    const ids = this.reach ? new Set(this.reach.spaces.map((x) => x.id)) : null;
    const by = new Map((this.reach?.spaces ?? []).map((x) => [x.id, x.machine]));
    const title = (m) => { const xs = !m.route ? this.mentionableTasks().filter(x => taskRef(x) === m.ref && (!m.folder || x.folder === m.folder)) : []; return xs.length === 1 ? xs[0].title : null; };
    return mentions.plain(text, ids, (m) => by.get(m.id), title);
  }

  // The tasks "@" lists: this folder's, then (an Assistant's) every folder's on its machine.
  mentionableTasks() {
    const groups = new Map();
    for (const x of [...(this.tasks ?? []), ...(this.spaceTasks ?? [])]) {
      if (!x.ref || x.archived) continue;
      const k = JSON.stringify([x.folder, taskRef(x)]);
      const records = groups.get(k) ?? new Map();
      records.set(x.key ?? k, x); groups.set(k, records);
    }
    // Text mentions carry only folder/ref. Do not pick one of two slug
    // identities with the same visible name.
    return [...groups.values()].filter(g => g.size === 1).map(g => g.values().next().value);
  }

  reviewReady(t) {
    if (this.thread || !["feature", "coordinator"].includes(this.role)) return null;
    const space = this.assistant() ?? props()?.space;
    if (!space) return null;
    const saved = taskOwner(spaces(), this.machine ?? null, space);
    if (!saved || this.nativeFeatureBinding && (!this.featureTaskOwner || this.remoteUnavailable)) return null;
    const scope = { kind: this.role === "feature" ? "feature" : "space", feature: this.feature, space: saved.id,
      featureOwner: this.featureTaskOwner,
      folder: this.featureRecord?.folder ?? shared("workspace.roots")?.[saved.id] ?? saved?.folder ?? props()?.folder,
      machine: this.machine ?? null, name: this.role === "feature" ? this.featureRecord?.name : saved?.name };
    const items = (this.spaceTasks ?? []).map(x => ({ ...x, machine: this.machine ?? null })).filter(x =>
      ["ready", "deferred"].includes(x.status) && !x.archived && !x.folderCollision && inReviewScope(scope, x));
    const active = items.filter(x => x.status === "ready").length, later = items.filter(x => x.status === "deferred").length;
    if (!active && !later) return null;
    return h_flex().flex_none().gap(8).items_center()
      .child(button("review-ready", `Review ready (${active})`, { onClick: () => openOverlay({ mod: "accept-card", kind: "dialog", modal: true, width: 680, height: 700, props: { scope, items } }) }))
      .when(later > 0, el => el.child(div().text_color(t.muted).child(`Deferred ${later}`)));
  }

  // ---- tasks (#4) -----------------------------------------------------------------------------

  // This folder's tasks, where the agent works (herdr-task; on its machine for a remote agent).
  // Archived ones too (list leaves them out unless --archived): a mention still finds them.
  async loadTasks() {
    const folder = this.t?.foreground?.cwd ?? this.t?.cwd;
    if (!folder) return;
    const address=this.addr,machine=this.machine,pid=this.t?.foreground?.pid,presentation=this.presentationState?.().token ?? null;
    const args = [...(machine ? ["--on", machine] : []), "list", "--read-only", "--json", "--folder", folder];
    let results;
    if(this.nativeFeatureBinding) {
      if(!this.featureTaskOwner||this.remoteUnavailable)return;
      const scoped=["list","--read-only","--json","--folder",folder,"--feature-owner",JSON.stringify(this.featureTaskOwner)];
      results=await Promise.all([scoped,[...scoped,"--archived"]].map(a=>exec("sh",["-c",'exec "$HOME/.local/bin/herdr-task" "$@"',"feature-tasks",...a],{on:machine}).catch(()=>null)));
    } else results=await Promise.all([args,[...args,"--archived"]].map(a=>exec("herdr-task",a).catch(()=>null)));
    const [r,old]=results;
    if(this.presentationCurrent?.(presentation)===false||this.historyClosed||address!==this.addr||machine!==this.machine||pid!==this.t?.foreground?.pid||folder!==(this.t?.foreground?.cwd??this.t?.cwd))return;
    const tasks = (out) => { try { const d = JSON.parse(out?.stdout ?? "{}"); return (d.tasks ?? []).map((x) => ({ ...x, folder: d.folder })); } catch { return null; } };
    const now = tasks(r);
    if (now) {
      const next=[...now,...(tasks(old)??[])];
      if(JSON.stringify(next)!==JSON.stringify(this.tasks)){
        this.tasks=next;
        this.taskMentionStamp=JSON.stringify(next.map(x=>[x.ref,x.folder,x.title,!!x.archived]));
        this.historyTaskInputs();
      }
    }
  }

  // The tasks a message mentions: by their id (HAT-1, from herdr-task's `ref`) or as #4.
  mentioned(text) {
    const t = String(text ?? "");
    const sources = [this.tasks, this.spaceTasks, this.reach];
    if (!this.mentions || !this.mentionsOf?.every((v, i) => v === sources[i])) { this.mentionsOf = sources; this.mentions = new Map(); }
    const known = this.mentions.get(t);
    if (known) return known;
    const found = mentionedIn(t, this.tasks);
    const seen = new Set(found.map(x => JSON.stringify([x.folder, taskRef(x), this.machine ?? null])));
    for (const part of mentions.split(t)) {
      const m = part.task;
      if (!m) continue;
      const own = this.machine ?? null;
      const route = m.route && this.reach?.spaces.filter(s => s.route === m.route);
      const names = new Set((route || []).map(s => s.machine).filter(Boolean));
      // Route is relative to the message's agent, not the currently selected
      // space. A hop that cannot be identified in this window stays unresolved.
      const machine = !m.route ? own : names.size === 1 ? [...names][0] : (!own && !m.route.includes(">") ? m.route : undefined);
      const visible = machine === coreName() ? null : machine;
      const folder = m.folder || (this.taskKey?.folder ?? (this.tasks ?? [])[0]?.folder);
      const local = visible === own;
      const candidates = local ? this.mentionableTasks().filter(x => taskRef(x).toLowerCase() === m.ref.toLowerCase() && x.folder === folder) : [];
      const key = JSON.stringify([folder, m.ref, visible]);
      if (seen.has(key)) continue;
      seen.add(key);
      if (candidates.length === 1) found.push(candidates[0]);
      else found.push({ ref: m.ref, title: "Open task", folder, machine: visible, mentionOnly: true,
        unresolved: !folder || visible === undefined || (visible && !spaces().some(s => s.machine === visible)) });
    }
    if (this.mentions.size > 1000) this.mentions.clear();
    this.mentions.set(t, found);
    return found;
  }

  // One tag line per task the message mentions, for the agent: what it is and where.
  taskTags(text) {
    return this.mentioned(text).filter(x => !x.mentionOnly).map((x) => taskTag(x, taskRef(x))).join("");
  }

  // ---- task news (an Assistant's chat) --------------------------------------------------------
  // As other news (DECISIONS, Task news): each thing that happens to one of the space's tasks is
  // one slim line in the timeline at its moment (started, needs you, ready, done, ...), never
  // rewritten after. A worker's ask is answered on its card, just under its needs-you line.

  // The space whose Assistant this chat is (its coordinator's label), else null: a worker's
  // thread or any other agent shows no task rows.
  assistant() {
    const l = this.t?.labels ?? {};
    if (this.thread || (l["herdr.role"] !== "coordinator" && l["herdr.role"] !== "feature" && this.role !== "coordinator" && this.role !== "feature")) return null;
    return l["herdr.coordinator.space"] ?? l["herdr.space"] ?? null;
  }

  // Every folder's tasks on its machine (herdr-task list --all): a space's tasks can be in any
  // folder, not only where its Assistant runs.
  async loadSpaceTasks() {
    const address=this.addr,machine=this.machine,pid=this.t?.foreground?.pid,feature=this.feature,epoch=this.readEpoch,presentation=this.presentationState?.().token ?? null;
    const documents = this.role === "feature" ? ["--include-archived-documents"] : [];
    let binding = null, r;
    if (this.nativeFeatureBinding) {
      // No --on auto-install from a Feature read. Verify the selected
      // owner before and after reading its existing task helper.
      try {
        const live = await this.verifyNativeFeature(undefined, true);
        binding = featureTaskBinding({owner:this.nativeFeatureBinding.owner,space:this.nativeFeatureBinding.space}, live.record);
        r = await exec("sh", ["-c", 'exec "$HOME/.local/bin/herdr-task" list --all --read-only --json --feature-owner "$@"', "feature-tasks", JSON.stringify(binding), ...documents], {on:machine});
        if (r.code !== 0 && /unrecognized arguments:.*--include-archived-documents/.test(r.stderr ?? "")) {
          r = await exec("sh", ["-c", 'exec "$HOME/.local/bin/herdr-task" list --all --read-only --json --feature-owner "$1"', "feature-tasks", JSON.stringify(binding)], {on:machine});
        }
        if(r.code!==0)throw new Error(REMOTE_UNREADY);
        const after = await this.verifyNativeFeature(undefined,true);
        if (JSON.stringify(live.stamp)!==JSON.stringify(after.stamp)) throw new Error(REMOTE_UNREADY);
      } catch {
        if(this.presentationCurrent?.(presentation)!==false&&address===this.addr && machine===this.machine && epoch===this.readEpoch && !this.historyClosed){this.spaceTasks=[];this.spaceTasksPayload="unavailable";this.featureTaskOwner=null;this.remoteTaskError=true;}
        return;
      }
    } else {
      const args = [...(machine ? ["--on", machine] : []), "list", "--all", "--read-only", "--json", ...documents];
      const read = () => exec("herdr-task", args).catch(() => null);
      if (machine) r = await read(); // Linked owner/connection proofs remain independent.
      else {
        const connection = () => {
          const m = machines().find(m => (m.name ?? null) === null);
          return JSON.stringify([m?.id ?? null, m?.session ?? null, m?.layout ?? null]);
        };
        const observed = connection(), key = JSON.stringify([machine ?? null, observed, "herdr-task", args]);
        r = await spaceTaskReads.read(key, read, { current: () => this.presentationCurrent?.(presentation)!==false&&!this.historyClosed && address === this.addr &&
          pid === this.t?.foreground?.pid && feature === this.feature && connection() === observed });
      }
    }
    if(this.presentationCurrent?.(presentation)===false||this.historyClosed||address!==this.addr||machine!==this.machine||pid!==this.t?.foreground?.pid||feature!==this.feature||(binding&&epoch!==this.readEpoch))return;
    try {
      const d = JSON.parse(r?.stdout ?? "null");
      if (Array.isArray(d)) {
        const next = d.flatMap((g) => (g.tasks ?? []).map((x) => ({ ...x, folder: g.folder, ...(g.folderCollision ? { folderCollision: true } : {}), ...(binding ? {
          machine, live:(x.live??[]).map(a=>({...a,address:qualifyAddress(machine,a.address)})),
          held_ask:qualifyAddress(machine,x.held_ask), trust_ask:qualifyAddress(machine,x.trust_ask)
        } : {}) }))).filter(x => binding ? scopedTask({kind:"feature",machine,space:binding.space,feature,featureOwner:binding},x) : !this.feature || x.feature === this.feature && !x.featureOwner);
        this.featureTaskOwner = binding; this.remoteTaskError=false;
        const signature = JSON.stringify(next);
        // Keep the complete list for the composer and review dialog. History
        // invalidation uses only the presentation dependencies below.
        if (signature !== this.spaceTasksPayload) {
          this.spaceTasksPayload = signature; this.spaceTasks = next;
          this.spaceTaskMentionStamp=JSON.stringify(next.map(x=>[x.ref,x.folder,x.title,!!x.archived]));
          this.historyTaskInputs();
        }
      }
    } catch {}
  }

  taskSig() {
    // Notify for changes to the full list (including Review and composer
    // suggestions). A notification is not itself a history invalidation.
    return this.spaceTasksPayload ?? JSON.stringify(this.spaceTasks ?? []);
  }

  // The lines: { inline: news item id → its row, extra: [{ at, row }] }. Herdr's news to the
  // Assistant (its <herdr-news> lines, log.js) says needs you, ready, done, failed and gone quiet;
  // a start is the task's `started`; a ready or done the news never said here (before this
  // session's log, or not sent) is the task's own ready_at / done_at.
  *newsPlan(items) {
    const space = this.assistant();
    const inline = new Map(), extra = [];
    if (!space) return { inline, extra };
    // A space's tasks make hundreds of lines: the last render's, unless what they're made of
    // changed (HERD-94: a render past Herdr's 50 ms is stopped).
    const sig = [space, this.feature, this.spaceTasks, items, items.length, items[items.length - 1]?.id, this.start,
      (this.wasks ?? []).map((a) => a.ref).join(","), [...this.accepting].join(",")];
    if (this.newsMemo?.sig.every((v, i) => v === sig[i])) return this.newsMemo.out;
    const scoped = [];
    for (const x of this.spaceTasks ?? []) {
      yield;
      if ((x.space ?? x.queue?.space) !== space || !x.ref || (this.feature && (x.feature !== this.feature || x.featureOwner && !this.featureTaskOwner))) continue;
      scoped.push([x.ref, x]);
    }
    const { all, byKey: tasks, byRef } = yield* newsEventsPlan(items, scoped, { start: this.start });
    const last = new Map(), lastReady = new Map();
    for (const e of all) { yield; last.set(e.taskKey, e); if (e.event === "ready") lastReady.set(e.taskKey, e); }
    this.needsAt = new Map();
    for (const e of all) {
      yield;
      if (byRef.get(e.ref) && tasks.has(e.taskKey) && (e.event === "needs-you" || e.event === "failed") && recordedNewsAt(e.at) !== undefined)
        this.needsAt.set(e.ref, [...(this.needsAt.get(e.ref) ?? []), e.at]);
    }
    const order = [], ordered = new Set();
    for (const e of all) {
      yield;
      const key = e.taskKey, x = tasks.get(key);
      if (!ordered.has(e.ref)) { ordered.add(e.ref); order.push(e.ref); }
      const asks = Boolean(x) && (this.wasks ?? []).some(a => a.ref === e.ref && (byRef.get(e.ref) || x.live?.some(w => w.address === a.terminal)));
      const live = Boolean(x) && last.get(key) === e && (e.event === "needs-you" || e.event === "failed") && (x.status === "needs" || asks);
      const accept = lastReady.get(key) === e && x?.status === "ready" && !x.folderCollision && !asks;
      const planning = this.role === "feature" && last.get(key) === e && ["ready", "done"].includes(e.event)
        && x?.key && !x.folderCollision ? publishedDocument(x) : null;
      const row = { kind: "tasknews", id: e.id, at: e.at, ref: e.ref, task: taskLink(x), taskId: x?.id ?? null, folder: x?.folder ?? null, title: x?.title ?? "",
        ...newsWords(e, x), live, asks: live && asks, accept, busy: accept && this.accepting.has(e.ref),
        ...(planning ? { planning, created: x.created } : {}) };
      if (e.made) extra.push({ at: e.at, row }); else inline.set(e.id, row);
    }
    this.taskOrder = order;
    this.newsMemo = { sig, out: { inline, extra } };
    return { inline, extra };
  }

  // A news line's words: core/chat-view.js newsWords(), as the web app's chat has them.

  // A chip carries its exact source record; legacy numeric chips resolve only
  // within the originating list and only when unambiguous.
  openTask(id, k = null) {
    const matches = (this.tasks ?? []).filter(t => String(t.id) === String(id));
    const x = k ?? (matches.length === 1 ? matches[0] : null);
    if (!x?.folder || x.unresolved) {
      toast({ title: "Task did not open", body: "The exact task could not be identified. Open it from its task list.", level: "error" });
      return;
    }
    const [slug, number] = String(x.key ?? "").split("#");
    const machine = x.machine !== undefined ? x.machine : this.machine ?? null;
    return openWorkerView({ task: taskRef(x), title: x.title, folder: x.folder, machine,
      key: slug && number ? { machine, folder: x.folder, slug, id: Number(number) } : null,
      space: x.space, feature: x.feature, featureOwner: x.featureOwner, folderCollision: x.folderCollision }, { mode: "chat" });
  }

  // A worker's thread ({ terminal, task, title }) is resolved by its exact label.
  openThread(req) {
    return openWorkerView(req, { mode: "chat" });
  }

  // A pane, wherever it is: its space and tab shown, then the pane focused.
  revealPane(pane) {
    const p = panes().find((x) => x.pane === pane);
    if (!p) return;
    const s = spaces().find((x) => x.tabs.some((t) => t.id === p.tab));
    if (s && !s.active) run("space.select", { id: s.id });
    run("tab.select", { id: p.tab });
    run("pane.focus", { pane });
  }

  // A reply's reference was clicked: the message it answers, scrolled to and lit up a moment
  // (the light fades natively: one flip of its target, no timer driving frames).
  goTo(to, before, rows) {
    const i = rows.findIndex((r) => r.id === before);
    const target = [...rows.slice(0, i < 0 ? rows.length : i)].reverse().find((r) => (r.kind === "user" || r.kind === "agent") && r.text && names(r.text, String(to).slice(0, 60)));
    if (!target) return;
    this.pinned = false;
    // A jump into a folded reply opens it.
    this.historyRevision=(this.historyRevision??0)+1;
    if (target.blk) this.unfolded.add(target.blk);
    this.scroll.scroll_to_item(rows.indexOf(target), "center");
    this.flash = { id: target.id, on: true };
  }

  // ---- leaving, closing ---------------------------------------------------------------------

  // Back to the terminal: the header's switch (pane-chat) puts the agent's terminal back in
  // this pane's spot. Route the exact pane and agent, without a focus + broadcast race.
  toTerminal() {
    if(this.savedHistory)return;
    if ((this.taskPanelHidden || this.presentationBlocked?.())) return;
    // A thread's worker has no pane: the Tasks panel's header switches to its terminal there.
    if (this.thread) { if (!this.ended) requestWorkerTerminal(this.addr); return; }
    const mine = this.myPane();
    if(this.gatedFeature()&&!this.companion){try{queueNativeFeature({...nativeFeatureRef(mine,this.addr),type:'swap',mode:'terminal'});}catch(e){toast({title:String(e.message??e),level:'info'});}return;}
    if (!mine) return;
    try { requestPaneSwitch(mine, "terminal", this.addr, this.t); }
    catch (e) { toast({ title: "View didn't switch", body: plainError(e), level: "info" }); }
  }

  // An Assistant whose agent ended after it ran: its session can be resumed (restartAssistant()).
  resumable() {
    return Boolean(!this.thread && !this.inner && !this.companion && this.assistant() && this.addr && this.path && agent.sessionOf(this.kind, this.path));
  }

  // The Coordinator tab's chat empty again, ready to start the next Assistant.
  startFresh() {
    if(this.gatedFeature())return;
    this.endedAssistant = false;
    this.addr = null; this.path = null; this.reset(); this.phase = "fresh";
  }

  // Restart Assistant, after its agent ended (GitHub #1039): the same conversation resumed, with its flags, parked
  // behind this chat, which follows it (as the model picker's restart does).
  reopenRemoteChat(cx) {
    if(this.gatedFeature()&&!REMOTE_FEATURES_ENABLED){toast({title:REMOTE_FEATURES_GATED,level:'info'});return;}
    if(this.remoteReopening||!this.addr)return;
    const address=this.addr;this.remoteReopening=true;this.remoteError=null;cx.notify();
    cx.spawn(async(cx)=>{try{
      if(this.gatedFeature()){
        const {scope,id,request}=this.nativeFeatureTarget(),controller=nativeRemoteFeatures();
        await controller.restore(scope,id,request);
        await controller.reconcile(scope,id,request);
        await this.locateNativeFeature(cx);
        return;
      }
      const t=await reopenRemote({hc,exec:(on,args)=>exec(args[0],args.slice(1),{on,timeout:30000})},address);
      if(this.addr!==address)throw new Error(REMOTE_UNREADY);
      const saved=JSON.parse(t.labels?.["herdr.resume"]??"null");
      if(this.path&&agent.sessionOf(this.kind,this.path)&&saved?.session!==agent.sessionOf(this.kind,this.path))throw new Error(REMOTE_UNREADY);
      this.t=t;this.remoteUnavailable=false;this.path=null;this.reset();this.set("finding",cx);
      // Pending/held text is never replayed by reopening. Leave it for explicit Retry.
      for(const m of this.queue.splice(0))this.pending.push({id:`pending-${m.id}`,text:m.text,at:Date.now(),msg:m,failed:REMOTE_UNREADY,notAttempted:true});
      this.saveSoon(cx);await this.locate(cx);
    }catch(e){this.remoteError=String(e.message??e);this.set("unsupported",cx);}finally{this.remoteReopening=false;cx.notify();}});
  }

  restartAssistant(cx) {
    if(this.presentationBlocked?.())return;
    if(this.alternatePresentation){toast({title:"Open Terminal",body:"Open Terminal to change or restart this agent.",level:"info"});return;}
    if(this.gatedFeature()){this.reopenRemoteChat(cx);return;}
    if(this.machine){this.reopenRemoteChat(cx);return;}
    if(this.role==='feature'){featureRequest(this.feature,null,null,'resume');return;}
    const mine = this.myPane() ?? this.lastPane;
    if (this.restarting || !mine || !this.addr) return;
    const address=this.addr,epoch=this.readEpoch,presentation=this.presentationState?.().token ?? null;
    const current=()=>this.presentationCurrent?.(presentation)!==false&&!this.historyClosed&&this.addr===address&&this.readEpoch===epoch;
    this.restarting = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        if(!current())return;
        const r = await hc(["get", address, "--json"]);
        if(!current())return;
        let t = null;
        try { t = JSON.parse(r.stdout || "null"); } catch {}
        if (!t || t.error) throw new Error("Its old terminal is gone. Start a new Assistant instead.");
        const argv = agent.resumeArgv(this.kind, this.argv ?? t.argv ?? [this.kind], agent.sessionOf(this.kind, this.path));
        this.swapping = true;
        const next = await agent.restart(t, { argv, resume: true, base: argv }, mine, {current});
        if(!current())return;
        this.endedAssistant = false;
        this.follow_to(next);
        this.note = { id: `note-${Date.now()}`, text: "Restarted. The conversation continues." };
        cx.timer.after(6000, (cx) => { this.note = null; cx.notify(); });
        cx.spawn(async (cx) => this.follow(cx));
      } catch (e) {
        if(current())toast({ title: "The Assistant didn't restart", body: plainError(e), level: "error" });
      } finally {
        this.swapping = false;
        this.restarting = false;
        cx.notify();
      }
    });
  }

  // The agent ended: its pane would have closed, so this one does.
  closeSelf() {
    if(this.alternatePresentation || this.presentationBlocked?.())return;
    if (this.inner) { backToTasks(); return; }
    const mine = this.myPane() ?? this.lastPane;
    if(this.gatedFeature()&&!this.companion){try{queueNativeFeature({...nativeFeatureRef(mine,this.addr),type:'close'});}catch(e){toast({title:String(e.message??e),level:'info'});}return;}
    if(this.savedHistory){if(mine)run("pane.close",{pane:mine});return;}
    if (mine) { if (this.companion) closeCompanion(mine); else if (!closeAssistantPane(mine)) run("pane.close", { pane: mine }); }
  }

  // ---- message actions ----------------------------------------------------------------------

  // The column's left and right edges in the pane, for the action buttons under messages.
  edges() {
    return columnEdges(this.width, this.column());
  }

  // A message's band, every part in order with its left edge in the pane: { what, x, w,
  // hover (shown only on hover), pill? }. The time takes a fixed width, so the places never
  // depend on how its digits draw.
  barLayout(bar) {
    const { left, right } = this.edges();
    const time = clock(bar.at);
    const parts = [];
    let at = 0;
    const add = (what, w, gap, more = {}) => { at += parts.length ? gap : 0; parts.push({ what, x: at, w, ...more }); at += w; };
    // Many pills in a narrow pane: the time goes first, so the row stays inside the column.
    const room = right - left, timeW = time ? (time.length > 5 ? 82 : 38) + ACT_GAP : 0;
    const need = bar.acts.length * (ACT + ACT_GAP) + ACT + (bar.pills?.length ?? 0) * (PILL + PILL_EDGE);
    // Reactions off (an add-on): no smiley; the pills already there still show.
    const order = bandOrder(bar.side, bar.acts, { time: Boolean(time) && need + timeW <= room, react: addonOn("reactions") });
    for (const what of order) {
      if (what === "time") add("time", timeW - ACT_GAP, ACT_GAP, { hover: true, text: time });
      // The pills PILL_GAP apart, PILL_EDGE from what comes before or after them.
      else if (what === "pills") (bar.pills ?? []).forEach((p, i) => add(`pill:${p.emoji}`, PILL, i ? PILL_GAP : PILL_EDGE, { pill: p }));
      else add(what, ACT, what === "react" && bar.side !== "user" ? PILL_EDGE : ACT_GAP, { hover: what !== "feature" });
    }
    const x0 = bar.side === "user" ? right - at : left;
    for (const p of parts) p.x += x0;
    return { x: x0, w: at, parts };
  }

  // Which part of a band the press was on (rows take no handlers of their own): the band is a
  // row of its own, so the list names it exactly; across, barLayout()'s places. The time
  // isn't a button.
  hitBar(row) {
    const x = this.press?.x;
    if (row.kind !== "band" || x === undefined || Date.now() - (this.press?.at ?? 0) > 3000) return null;
    const p = this.barLayout(row.bar).parts.find((p) => p.what !== "time" && x >= p.x && x <= p.x + p.w);
    if (p) this.hitLeft = p.x;
    return p?.what ?? null;
  }

  act(row, what, cx) {
    if (!what||this.savedHistory&&what!=="copy") return;
    // row: a message's bar ({ id, of, target, text, side, acts }) or its footer row.
    if (what === "copy") this.copy(row.text, row.id, cx);
    if (what === "reply") {
      const t = row.text.replace(/\s+$/, "");
      this.quote = { text: t.length > 280 ? t.slice(0, 279).trimEnd() + "…" : t };
      this.box.focus();
      this.saveSoon(cx);
    }
    if (what === "rewind") this.rewind(row, cx);
    if (what === "discard") this.discardTurn(row, cx);
    if (what === "fork") this.fork(cx);
    if (what === "feature") this.featureFrom(row, cx);
    if (what === "react") { this.keepIcons = row.of; this.openReactions(row, this.hitLeft); }
    // A pill: your reaction on or off.
    if (what.startsWith("pill:")) this.toggleReaction(row.of, row.target, what.slice(5), cx);
  }

  // ---- reactions ------------------------------------------------------------------------------

  // A message's reactions as pills: { emoji, you, agent }, the log's word with yours just sent.
  pills(id) {
    if (!id) return [];
    const list = [...(this.conv?.reactions?.get(id) ?? [])];
    const mine = this.myReacts.get(id);
    if (mine) for (const [emoji, on] of mine) {
      const i = list.findIndex((r) => r.by === "you" && r.emoji === emoji);
      if (on && i < 0) list.push({ emoji, by: "you" });
      if (!on && i >= 0) list.splice(i, 1);
    }
    const by = new Map();
    for (const r of list) {
      const p = by.get(r.emoji) ?? { emoji: r.emoji, you: false, agent: false };
      p[r.by === "you" ? "you" : "agent"] = true;
      by.set(r.emoji, p);
    }
    return [...by.values()];
  }

  // The emoji picker (mods/chat-react), anchored to the button that was pressed: its left edge
  // at the button's, above it when there is room, else below; inside the pane's window area.
  openReactions(row, anchor) {
    const W = 360, H = 420;
    const p = this.pressWin, local = this.press;
    let at = "pointer";
    if (p && local?.rx !== undefined) {
      // In the window's pixels (pressWin's): the chat's own numbers are at zoom 1.
      const z = zoomOf();
      const paneX = p.x - local.rx, paneY = p.y - (local.ry ?? 0);
      const left = anchor !== undefined && anchor !== null ? anchor * z : local.rx;
      const x = Math.max(8, Math.min(paneX + left, paneX + this.width * z - W - 8));
      const rowTop = p.y - 14, rowBottom = p.y + 14;
      const y = rowTop - H - 4 >= 8 ? rowTop - H - 4 : Math.min(rowBottom + 4, paneY + (this.height ?? 800) * z - H - 8);
      at = { x, y: Math.max(8, y) };
    }
    const fr = this.frequent(18);
    openOverlay({ mod: "chat-react", kind: "popup", width: W, height: H, at,
      props: { pane: this.myPane(), target: row.of, text: row.target, height: H, width: W,
        frequent: [...fr, ...FREQUENT.filter((e) => !fr.includes(e))].slice(0, Math.max(FREQUENT.length, fr.length)),
        mine: this.pills(row.of).filter((p) => p.you).map((p) => p.emoji) } });
  }

  // How often and how lately you used each emoji (data/chat-emoji-uses.json): Slack's
  // frecency, each of the last ten uses weighed by how long ago it was.
  frequent(n) {
    const H = 3600000, now = Date.now();
    const weight = (age) => [[4 * H, 100], [24 * H, 80], [72 * H, 60], [168 * H, 40], [720 * H, 20], [2160 * H, 10]].find(([upTo]) => age <= upTo)?.[1] ?? 0;
    const score = (u) => (u.t?.length ? (u.n * u.t.reduce((s, t) => s + weight(now - t), 0)) / u.t.length : 0);
    return Object.entries(this.uses ?? {}).map(([e, u]) => [e, score(u)]).filter(([, v]) => v > 0)
      .sort((a, b) => b[1] - a[1]).slice(0, n).map(([e]) => e);
  }


  useEmoji(emoji) {
    const u = this.uses[emoji] ?? { n: 0, t: [] };
    this.uses = { ...this.uses, [emoji]: { n: u.n + 1, t: [Date.now(), ...u.t].slice(0, 10) } };
    fs.mkdir(`${appHome()}/data`, { recursive: true }).then(() => fs.writeFile(`${appHome()}/data/chat-emoji-uses.json`, JSON.stringify(this.uses))).catch(() => {});
  }

  // Your reaction on (or off) a message: one tag line to the agent, shown at once.
  // While the agent waits on the person (a menu, a question), it waits in the queue instead.
  toggleReaction(id, text, emoji, cx) {
    const on = !this.pills(id).some((p) => p.emoji === emoji && p.you);
    const mine = new Map(this.myReacts.get(id) ?? []);
    mine.set(emoji, on);
    this.historyRevision=(this.historyRevision??0)+1;
    this.myReacts.set(id, mine);
    if (on) this.useEmoji(emoji);
    const line = reactionLine(emoji, text, on);
    const st = this.status();
    if (st === "blocked" || this.asks.length) {
      this.queue.push({ id: `r${Date.now()}`, text: line, files: [], quote: null, raw: true, ...(this.machine?{remoteTarget:terminalStamp(this.t)}:{}), label: on ? `${emoji} reaction` : `${emoji} reaction removed` });
      this.saveSoon(cx);
    } else this.sendIo(cx).hc(["send", this.addr, line]);
    cx.notify();
  }

  copy(text, id, cx) {
    cx.write_to_clipboard(text);
    this.copied = id;
    cx.timer.after(1500, (cx) => { if (this.copied === id) { this.copied = null; cx.notify(); } });
  }

  // The provider owns the destructive confirmation. We identify only the
  // exact latest prompt of a single-prompt Codex turn, show the scope, then
  // open the existing terminal (no keypress, restart or transcript edit).
  discardTurn(row, cx) {
    const candidate = this.kind === "codex" && this.historyMode === "paginated" && discardableTurn(this.records, agent.sessionOf("codex", this.path));
    if (!candidate || candidate.id !== row.of || candidate.token !== row.discard) {
      toast({ title: "That turn changed", body: "Select the latest prompt again.", level: "info" }); return;
    }
    if (!candidate.closed || !["idle", "done"].includes(this.status())) {
      toast({ title: "Stop the agent first", body: "Wait until the turn has stopped, then select Discard mistaken turn again.", level: "info" }); return;
    }
    const pane = this.pickKey();
    if (!pane || !this.t?.foreground?.pid || this.queue.length || this.pending.length || this.asks.length || openCard(this.addr)) {
      toast({ title: "Cannot prepare discard yet", body: "Wait for sends and questions to settle, and withdraw any queued messages.", level: "info" }); return;
    }
    openOverlay({ mod: "confirm-chat", kind: "dialog", width: 500, height: 355, props: {
      title: DISCARD_TITLE, detail: discardDetail(row.text), verb: "Open Terminal", cancel: "Cancel",
      discard: { pane, address: this.addr, pid: this.t.foreground.pid, path: this.path, id: row.of, token: candidate.token }
    } });
  }

  openDiscard(req, cx) {
    if(this.presentationBlocked?.())return;
    const presentation=this.presentationState?.().token ?? null;
    cx.spawn(async (cx) => {
      try {
        const same = () => this.presentationCurrent?.(presentation)!==false&&!this.historyClosed&&this.addr === req.address && this.path === req.path && this.kind === "codex" &&
          !this.queue.length && !this.pending.length && !this.asks.length && !openCard(this.addr);
        const check = async () => {
          if (!same()) throw new Error("The conversation changed. Select its latest prompt again.");
          const r = await hc(["get", req.address, "--json"]);
          const t = JSON.parse(r.stdout || "null");
          if (!same() || r.code !== 0 || t?.state !== "live" || t.foreground?.pid !== req.pid ||
              !["idle", "done"].includes(t.status?.state)) throw new Error("The original agent is not idle.");
        };
        await check();
        const f = await exec("sh", ["-c", FIND, "chat", "codex", String(req.pid)], { on: this.machine });
        if (f.code || f.stdout.trim() !== req.path) throw new Error("The active session changed. Select the latest prompt again.");
        if(!same())throw new Error("The conversation changed. Select its latest prompt again.");
        const result = await this.log(["page", req.path, "999999999999999", String(PAGE)]);
        const parsed = records(result.stdout);
        const latest = !result.code && parsed.head[3] === "paginated" && discardableTurn(parsed.records, agent.sessionOf("codex", req.path));
        if (!latest?.closed || latest.id !== req.id || latest.token !== req.token) throw new Error("That is no longer the latest completed or interrupted turn.");
        await check();
        if(same())this.toTerminal();
      } catch (e) { toast({ title: "Discard not started", body: plainError(e), level: "error" }); }
    });
  }

  // The CLI's own rewind, on that message as nearly as it can: Claude Code's /rewind lists
  // the prompts with the newest last (Up once per later prompt); Codex's Esc Esc browses the
  // transcript from the last prompt (Left once per later prompt). Then the terminal shows it.
  rewind(row, cx) {
    if(this.presentationBlocked?.())return;
    if (this.status() === "working") { toast({ title: "The agent is working", body: "Stop it first, then rewind.", level: "info" }); return; }
    const users = (this.conv?.items ?? []).filter((x) => x.kind === "user" && !x.from && !/^\//.test(x.text ?? ""));
    const i = users.findIndex((u) => u.id === row.of);
    const back = i < 0 ? 1 : users.length - i;
    const address=this.addr,kind=this.kind,path=this.path,presentation=this.presentationState?.().token ?? null,io=this.sendIo(cx);
    const current=()=>this.presentationCurrent?.(presentation)!==false&&!this.historyClosed&&this.addr===address&&this.kind===kind&&this.path===path;
    cx.spawn(async (cx) => {
      try {
        if(!current())return;
        if (kind === "claude") {
          const sent=await io.hc(["send", address, "/rewind"]);if(sent?.code!==0||!current())return;
          await cx.sleep(700);if(!current())return;
          const keys=await io.hc(["keys", address, ...Array(back).fill("up")]);if(keys?.code!==0)return;
        } else {
          const keys=await io.hc(["keys", address, "esc", "esc"]);if(keys?.code!==0||!current())return;
          await cx.sleep(500);if(!current())return;
          if (back > 1) {const keys=await io.hc(["keys", address, ...Array(back - 1).fill("left")]);if(keys?.code!==0)return;}
        }
        if(current())this.toTerminal();
      } catch (error) { if(current())toast({title:"Rewind did not open",body:plainError(error),level:"info"}); }
    });
  }

  // A copy of this conversation, continued in a new tab of this space (the CLI's own fork).
  fork(cx) {
    const session = agent.sessionOf(this.kind, this.path);
    if (!session) { toast({ title: "Can't fork", body: "This conversation has no saved session.", level: "info" }); return; }
    const tab = panes().find((p) => p.pane === this.myPane())?.tab;
    const space = spaces().find((s) => s.tabs.some((x) => x.id === tab));
    const folder = this.t?.foreground?.cwd ?? this.t?.cwd ?? undefined;
    const args = { space: space?.id, folder, argv: agent.forkArgv(this.kind, this.argv, session) };
    // #1050: the task's agent still runs in that folder: a fork would be a second agent there, so ask first
    if (agent.liveTaskAgent(this.t, terminals())) {
      const ask = agent.FORK_LIVE;
      openOverlay({ mod: "confirm-chat", kind: "dialog", width: 420, height: 188, props: { title: ask.title, detail: ask.detail,
        verb: ask.verb, cancel: ask.cancel, command: { name: "tab.new", args } } });
      return;
    }
    run("tab.new", args);
  }

  openChatLink(href, cx) {
    const origin=panes().find(p=>p.pane===this.myPane()),tab=origin?.tab??focused()?.tab;
    const space=spaces().find(s=>s.tabs.some(t=>t.id===tab));
    const folder=this.t?.foreground?.cwd??this.t?.cwd??props()?.folder??space?.folder??'';
    const target=chatLink(href,folder);
    if(target.kind==='web'){cx.open_url(target.url);return;}
    if(target.kind!=='file'){toast({title:'Link could not be opened',body:'Use a website URL or a local project-file path.'});return;}
    const doc=panes().find(p=>p.tab===tab&&p.mod==='workspace-document');
    const file={file:target.file,on:this.machine??null,line:target.line,column:target.column,root:folder,space:space?.id};
    if(doc){setShared('workspace.document.open',{...file,pane:doc.pane,at:Date.now()});run('pane.focus',{pane:doc.pane});return;}
    const slot=`doc-link-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const args=origin?{pane:origin.pane,direction:'right',mod:'workspace-document',props:{...file,slot}}
      :{space:space?.id,name:target.file.split('/').pop(),mod:'workspace-document',props:{...file,slot}};
    cx.spawn(async cx=>{try{
      const r=await exec('herdr-app',['do',origin?'pane.split':'tab.new',JSON.stringify(args)]);
      const out=JSON.parse(r.stdout||'{}');if(r.code||!out.pane)throw new Error(out.error||r.stderr||'Document pane did not open.');
      setShared('workspace.documents',{...(shared('workspace.documents')??{}),[slot]:out.pane});
    }catch(e){toast({title:'File could not be opened',body:String(e?.message??e),level:'error'});}cx.notify();});
  }

  featureFrom(row, cx) {
    const tab=panes().find(p=>p.pane===this.myPane())?.tab;
    const space=spaces().find(s=>s.tabs.some(t=>t.id===tab));
    try {
      if(!space)throw new Error('The selected reply’s space is unavailable.');
      if(space.machine||space.id.includes('/')){
        if(!REMOTE_FEATURES_ENABLED)throw new Error(REMOTE_FEATURES_GATED);
        const scope=linkedFeatureListing(space)?.scope,selection=selectionStamp(),address=this.addr,path=this.path,kind=this.kind,pane=this.myPane();
        const exact={...row};
        cx.spawn(async cx=>{try{
          const handoff=await nativeRemoteFeatures().replyHandoff(scope,{address,path,kind,pane,row:exact,items:this.conv?.items??[]});
          if(selectionStamp()!==selection||this.addr!==address||this.path!==path||JSON.stringify(featureReply(this.conv?.items??[],exact,agent.sessionOf(kind,path)))!==JSON.stringify(handoff))throw new Error('The chosen reply changed. Select it again.');
          queueNativeFeature({type:'create',scope,handoff});
        }catch(e){toast({title:'Feature did not start',body:String(e.message??e),level:'error'});}cx.notify();});return;
      }
      const handoff=featureReply(this.conv?.items??[],row,agent.sessionOf(this.kind,this.path));
      startFeature(space,handoff.context,handoff.source);
    }catch(e){toast({title:'Feature did not start',body:String(e.message??e),level:'error'});}
  }

  clipboardText(row) {
    const message=this.conv?.items?.find(x=>x.id===(row?.blk??row?.id));
    return message?.text??row?.text??row?.code??row?.bar?.text??'';
  }

  clipboardMenu(kind,e,cx,text='') {
    if(this.savedHistory){cx.stop_propagation();if(text)cx.write_to_clipboard(text);return;}
    cx.stop_propagation(); this.pressMoved=kind!=='input';
    const range=this.box.selected_range();
    const request=`${Date.now()}-${Math.random()}`;
    // Text and selection stay in this view, never in persisted shared state.
    this.clipboardPending={request,kind,text,value:this.box.value(),range};
    setShared('workspace.clipboard.request',null);
    openOverlay({mod:'workspace-clipboard',kind:'popup',frame:'none',width:230,height:kind==='input'?140:76,
      at:{x:e.position.x,y:e.position.y},props:{target:this.pickKey()??this.areaKey(),request,kind,
        canCopy:Boolean(range&&range.start!==range.end),canMessage:Boolean(text),
        copyKey:appWindow()?.platform==='macos'?'Cmd+C':'Ctrl+C'}});
  }

  takeClipboardRequest(req,cx) {
    const pending=this.clipboardPending;
    if(!pending||req?.request!==pending.request||req.target!==(this.pickKey()??this.areaKey())||Date.now()-req.at>5000)return;
    this.clipboardPending=null;
    this.clipboardAction({...pending,action:req.action},cx);
    cx.notify();
  }

  clipboardAction(req,cx) {
    if(req.kind!=='input') {
      if(req.action==='message')cx.write_to_clipboard(req.text);
      return;
    }
    if(req.value!==this.box.value()){toast({title:'Text changed',body:'Open the clipboard menu again.'});return;}
    const range=req.range??{start:0,end:0},text=this.box.value().slice(range.start,range.end);
    if(req.action==='copy'||req.action==='cut')cx.write_to_clipboard(text);
    if(req.action==='cut'){this.box.set_selected_range(range);this.box.replace('');this.saveSoon(cx);}
    if(req.action==='paste'){
      this.box.focus();this.box.set_selected_range(range);
      this.pasteClipboard(cx, req);
    }
    if(req.action==='select-all'){this.box.focus();this.box.set_selected_range({start:0,end:this.box.value().length});}
  }

  // A paste belongs to the captured draft and agent, even if a picker/task changes this view
  // while the OS reader runs. Text is captured synchronously and never interpreted as code.
  clipboardOwner() {
    return JSON.stringify([this.draftFile, this.originKey, this.addr, this.kind, this.slot, this.companion, this.machine, this.choice?.sel?.profile, this.dflt?.home]);
  }

  pasteClipboard(cx, req = null) {
    const owner = this.clipboardOwner();
    if (this.clipboardPaste?.owner === owner) return; // Duplicate notifications share the in-flight extraction.
    const job = { owner, value: req?.value ?? this.box.value(),
      range: req?.range ?? this.box.selected_range(), files: this.files, quote: this.quote,
      text: cx.read_from_clipboard() };
    this.clipboardPaste = job;
    cx.notify();
    const current = () => this.clipboardPaste === job && this.clipboardOwner() === job.owner && this.box.value() === job.value && this.files === job.files && this.quote === job.quote;
    cx.spawn(async (cx) => {
      let got = [], error = null, imageFailed = false;
      try { got = await attach.fromClipboard(); }
      catch (e) { error = String(e?.message ?? e); imageFailed = !!e?.clipboardImage; }
      try {
        if (!current()) {
          got.forEach(attach.drop);
          toast({ title: 'Paste canceled', body: 'The draft or agent changed. Paste again in the intended chat.' });
          return;
        }
        this.error = error;
        if (error) toast({ title: 'Clipboard image could not be read', body: error, level: 'error' });
        if (got.length) this.addFiles(got);
        else if (!imageFailed && typeof job.text === 'string' && job.text.length) {
          this.box.set_selected_range(job.range);
          this.box.replace(job.text);
        }
        this.saveSoon(cx);
      } finally { if (this.clipboardPaste === job) this.clipboardPaste = null; cx.notify(); }
    });
  }

  // ---- dictation ----------------------------------------------------------------------------

  // Ctrl+Shift+D, the mic button and Done: start recording, or stop and write it down.
  toggleDictation(cx) {
    if(this.presentationBlocked?.())return;
    if (this.dict.state === "writing") return;
    if (this.dict.state === "recording") {
      cx.notify();
      const writing = this.dict.n;
      // a slow writing says so
      cx.spawn(async (cx) => { await cx.sleep(DICT_SLOW); if (this.dict.state === "writing" && this.dict.n === writing) cx.notify(); });
      cx.spawn(async (cx) => {
        cx.notify();
        const stopping=this.dict.stop(); this.notePresentationVoice?.();
        const text = await stopping; this.notePresentationVoice?.();
        // Into the box where the cursor is (the box is the text's place either way).
        if (text) {
          if (!this.box.value().trim()) this.box.set_value(text);
          else this.box.replace(text);
          this.saveSoon(cx);
        }
        this.box.focus();
        cx.notify();
      });
      return;
    }
    note("feature", { type: "dictation" });
    cx.spawn(async (cx) => {
      const starting=this.dict.start(); this.notePresentationVoice?.();
      await starting; this.notePresentationVoice?.();
      cx.notify();
      // The mic's level for the wave, while recording.
      await this.followLevels(cx, () => this.dict.level(), () => this.dict.state === "recording");
    });
  }

  // Cancel: the recording goes, the box stays as it was.
  cancelDictation(cx) {
    this.dict.cancel(); this.notePresentationVoice?.();
    this.box.focus();
    cx.notify();
  }

  // While recording, the box's bottom row is the recording (the shared live row): the red X
  // throws it away, the mic's level, "Recording" and the time, Done in Send's spot. After Done
  // the mic and the wave stop at once: a calm spinner and "Writing…" until the words land (saying
  // so after DICT_SLOW), the red X still drops it. The typed text stays above.
  recordingRow(t) {
    if (this.dict.state !== "writing") return this.liveRow(t, "chat-rec",
      this.round("rec-x", "mods/chat/x.svg", t, "danger", (cx) => this.cancelDictation(cx)),
      "Recording", true, this.dict.started ?? Date.now(),
      this.round("rec-done", "mods/chat/check.svg", t, "call", (cx) => this.toggleDictation(cx)));
    const slow = Date.now() - (this.dict.doneAt || Date.now()) >= DICT_SLOW;
    return h_flex().id("chat-rec").w_full().h(44).flex_none().px(8).gap(12).items_center()
      .child(this.round("rec-x", "mods/chat/x.svg", t, "danger", (cx) => this.cancelDictation(cx)))
      .child(h_flex().id("chat-rec-writing").flex_1().min_w(0).gap(8).items_center()
        .child(svg("mods/workspace-chrome/spinner.svg").size(14).flex_none().text_color(t.dim).spin(900))
        .child(div().truncate().text_size(12.5).font_medium().text_color(t.muted).child(slow ? "Taking longer than usual…" : "Writing…")))
      .child(this.round("rec-done", "mods/chat/check.svg", t, "off", null));
  }

  // ---- voice call ---------------------------------------------------------------------------

  get callDir() { return `${appHome()}/data/chat-voice/${safe(this.originKey)}`; }

  toggleCall(cx) {
    if(this.presentationBlocked?.())return;
    if (this.call) { cx.spawn(async (cx) => { await this.hangup(); cx.notify(); }); return; }
    if (this.dict.state === "recording") this.dict.cancel();
    this.call = { phase: "connecting", who: null, muted: false, error: null, started: Date.now() };
    note("feature", { type: "voice-call" });
    if (shared("chat.callError")) setShared("chat.callError", null);
    this.callShared();
    cx.timer.after(0, () => { if (this.call) this.callFocus.focus(); });
    const call = this.call;
    cx.spawn(async (cx) => this.followLevels(cx, async () => {
      const v = Number((await readTextFile(`${this.callDir}.level`).catch(() => null)) ?? 0);
      return Number.isFinite(v) ? v : 0;
    }, () => this.call === call));
    cx.spawn(async (cx) => this.runCall(cx));
  }

  async runCall(cx) {
    const dir = this.callDir;
    const keyFile = `${appHome()}/secrets/elevenlabs.env`;
    const ok = await exec("sh", ["-c", 'grep -q "^[[:space:]]*\\(export[[:space:]]*\\)\\{0,1\\}ELEVENLABS_API_KEY=." "$1" 2>/dev/null && echo yes', "x", keyFile]);
    // Or kept in Settings › Secrets (Everywhere), here or on the machine that keeps the secrets: voice.ts reads it
    // itself. The help only when that machine truly has none: one that can't be asked now (entries() fails) lets the
    // call try, and voice.ts says it can't reach it.
    const list = ok.stdout.trim() === "yes" ? null : await secrets.entries().catch(() => null);
    const kept = !list || list.some((e) => e.name === "ELEVENLABS_API_KEY" && e.scope === "everywhere");
    if (!kept) {
      this.call = null;
      this.callHelp = true;
      this.callShared();
      cx.notify();
      return;
    }
    this.callHelp = false;
    // the voice agent's screen tool reads and acts on this window (call-screen.js): refs start again each call
    this.callScreen = new CallScreen(this);
    const name = `${agent.NAMES[this.kind] ?? "the agent"}`;
    await exec("sh", ["-c", 'rm -rf "$1" "$1.level" && mkdir -p "$1/in" && touch "$1/alive"', "x", dir]);
    this.callRecent();
    this.callWhereWas = null;
    // The helper runs beside the app (setsid: not tied to this mod's exec; macOS has no setsid: its own process group
    // and no hangup instead); it ends itself when the chat stops touching `alive`.
    await exec("sh", ["-c", BUN_PATH + 'if command -v setsid >/dev/null 2>&1; then setsid bun "$2" "$1" "$3" "$4" </dev/null >"$1/log" 2>&1 & else set -m; nohup bun "$2" "$1" "$3" "$4" </dev/null >"$1/log" 2>&1 & fi', "x", dir, `${appHome()}/mods/chat/voice.ts`, this.addr, name]);
    return this.followCall(cx);
  }

  // SHEP-173: a call still on from before this copy of the chat started (the chat mod reloaded on an update, which
  // used to end it 20 s later: nobody touched `alive`): this copy carries on with it. Only once nobody else touched
  // `alive` for a few seconds (another copy of this chat that runs it does every 4 s), and only one copy (owner).
  async adoptCall(cx) {
    if (this.call || !addonOn("voice") || !this.addr) return;
    const dir = this.callDir;
    let st = null;
    try { st = JSON.parse((await readTextFile(`${dir}/state.json`)) ?? "null"); } catch { return; }
    if (!st || st.phase === "ended" || !Number.isInteger(st.pid)) return;
    const age = await exec("sh", ["-c", 'kill -0 "$1" 2>/dev/null || exit 1; m=$(stat -c %Y "$2" 2>/dev/null || stat -f %m "$2" 2>/dev/null) || exit 1; echo $(( $(date +%s) - m ))', "x", String(st.pid), `${dir}/alive`]);
    const secs = Number(age.stdout?.trim());
    if (age.code !== 0 || !Number.isFinite(secs) || secs < 6 || secs > 17) return;
    const me = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    await fs.writeFile(`${dir}/owner`, me).catch(() => {});
    await cx.sleep(300);
    if ((await readTextFile(`${dir}/owner`).catch(() => null)) !== me || this.call) return;
    await exec("touch", [`${dir}/alive`]);
    this.call = { phase: st.phase, doing: st.doing ?? "", who: null, muted: Boolean(st.muted), error: null, started: Number(st.since) || Date.now(), pid: st.pid, said: st.said ?? "" };
    this.callScreen = new CallScreen(this);
    this.callWhereWas = null;
    this.callShared();
    const call = this.call;
    cx.spawn(async (cx) => this.followLevels(cx, async () => {
      const v = Number((await readTextFile(`${this.callDir}.level`).catch(() => null)) ?? 0);
      return Number.isFinite(v) ? v : 0;
    }, () => this.call === call));
    cx.notify();
    return this.followCall(cx);
  }

  async followCall(cx) {
    this.voiceWait?.dispose();
    const wait = this.voiceWait = new BoundedWait();
    const dir = this.callDir;
    const call = this.call;
    let touched = 0, lastStatus = null, seen = new Set((this.conv?.items ?? []).map((x) => x.id));
    try { while (this.call === call) {
      const s = await readTextFile(`${dir}/state.json`).catch(() => null);
      let st = null;
      try { st = JSON.parse(s ?? "null"); } catch {}
      if (st) {
        const changed = st.phase !== call.phase || (st.doing ?? "") !== (call.doing ?? "") || st.error !== call.error || (st.who ?? null) !== call.who || (st.said ?? "") !== (call.said ?? "");
        call.phase = st.phase; call.doing = typeof st.doing === "string" ? st.doing.slice(0, 60) : ""; call.error = st.error; call.pid = st.pid; call.who = st.who ?? null; call.said = st.said ?? "";
        if (changed) { this.callShared(); cx.notify(); }
        if (st.phase === "ended") {
          if (st.error) this.callError(st.error);
          this.call = null; this.callShared(); cx.notify();
          return;
        }
      } else if (Date.now() - call.started > 15000) {
        const log = (await readTextFile(`${dir}/log`).catch(() => "")) ?? "";
        this.callError(log.trim().split("\n").pop() || "The call helper didn't answer.");
        this.call = null; this.callShared(); cx.notify();
        return;
      }
      // The call's clock ticks once a second; the bar elsewhere knows the call is still on.
      if (Date.now() - (call.beat ?? 0) > 15000) { call.beat = Date.now(); this.callShared(); }
      cx.notify();
      if (Date.now() - touched > 4000) { touched = Date.now(); exec("touch", [`${dir}/alive`]); }
      // The agent's status and its finished replies go to the voice agent.
      const now = this.status();
      if (now !== lastStatus) {
        const prev = lastStatus;
        lastStatus = now;
        this.callSay({ type: "status", status: now, asking: now === "blocked" ? (this.asks[0]?.words?.title ?? this.asking()) : null });
        if (prev === "working" && now !== "working") {
          const fresh = (this.conv?.items ?? []).filter((x) => x.kind === "agent" && !seen.has(x.id));
          if (fresh.length) this.callSay({ type: "reply", text: fresh.slice(-2).map((x) => x.text).join("\n\n") });
        }
        seen = new Set((this.conv?.items ?? []).map((x) => x.id));
      } else if (now !== "working") {
        // A reply written while it wasn't marked working (a quick answer).
        const fresh = (this.conv?.items ?? []).filter((x) => x.kind === "agent" && !seen.has(x.id));
        if (fresh.length) { this.callSay({ type: "reply", text: fresh.slice(-2).map((x) => x.text).join("\n\n") }); fresh.forEach((x) => seen.add(x.id)); }
      }
      // One watch at a time (a new one each second would pile up while the folder is quiet).
      // Start watching before callNav: an event arriving during navigation is kept.
      wait.prepare(dir, () => watchFolder(dir));
      this.callWhere();
      await this.callNav();
      if (await wait.next(cx, dir, () => watchFolder(dir), 1000, () => null) === DISPOSED) return;
    } } finally { wait.dispose(); }
  }

  // What the window shows now, for the voice agent's "here", "this task" (voice.ts reads where.json): the space
  // selected, and the task open in the Tasks panel with its tab. Written only when it changes.
  callWhere() {
    const find = (node, id) => { if (!node || typeof node !== "object") return null; if (node.id === id) return node; for (const c of node.children ?? []) { const hit = find(c, id); if (hit) return hit; } return null; };
    const s = spaces().find((x) => x.active);
    const place = s ? (s.machine && !String(s.id).includes("/") ? `${s.machine}/${s.id}` : String(s.id)) : null;
    const tree = layout();
    const panel = find(tree, "panel"), thread = activeTaskThread();
    const open = panel && !panel.hidden && find(tree, "panel-body")?.active === TASKS_STACK && find(tree, TASKS_STACK)?.active === THREAD && thread?.task;
    const m = open ? thread.key?.machine ?? null : null;
    const TAB = { [THREAD_CHAT]: "chat", [THREAD_TERM]: "terminal", [THREAD_PR]: "pr", [THREAD_BROWSER]: "browser" };
    const w = JSON.stringify({ place, task: open ? (m ? `${m}:${thread.task}` : String(thread.task)) : null, taskFolder: open ? thread.key?.folder ?? null : null, taskMachine: open ? m : null, tab: open ? TAB[find(tree, THREAD_BODY)?.active] ?? "chat" : null });
    if (w === this.callWhereWas) return;
    this.callWhereWas = w;
    fs.writeFile(`${this.callDir}/where.json`, w).catch(() => {});
  }

  // What the voice agent asked to show (service/voice-tools.ts Nav, written by voice.ts into nav/), done here.
  async callNav() {
    const box = `${this.callDir}/nav`;
    const names = (await fs.readdir(box).catch(() => [])).filter((f) => f.endsWith(".json")).sort();
    for (const f of names) {
      let nav = null;
      try { nav = JSON.parse(await fs.readFile(`${box}/${f}`, "utf8")); } catch {}
      await fs.unlink(`${box}/${f}`).catch(() => {});
      if (!nav) continue;
      // said back by the nav's name (voice.ts waits for it before the voice agent may say it's on screen)
      let ack;
      try { ack = await this.voiceNav(nav) ?? { ok: true }; if (ack.view) { const { view, ...result } = ack; ack = result; } } catch (e) { console.error(`voice nav: ${e?.message ?? e}`); ack = { ok: false, why: "it failed in the window" }; }
      // what the voice opened says why the window changed by itself (SHEP-105): a short quiet toast
      if (ack.ok && nav.kind !== "screen") toast({ title: "Opened by voice", body: voiceOpened(nav), level: "info", timeout: 3500 });
      await fs.mkdir(`${this.callDir}/navved`, { recursive: true }).catch(() => {});
      await fs.writeFile(`${this.callDir}/navved/${f}`, JSON.stringify(ack)).catch(() => {});
    }
  }

  // The voice call's screen tool scrolls this chat (call-screen.js): a few rows at a time, or to an end.
  scrollBy(direction) {
    const n = this.rows().length;
    if (!n || !this.range) return null;
    if (direction === "bottom") { this.pinned = true; this.scroll.scroll_to_bottom(); return "Scrolled the call's chat to the newest"; }
    if (direction === "top") { this.pinned = false; this.scroll.scroll_to_item(0, "top"); return "Scrolled the call's chat to the oldest loaded (older ones load from there)"; }
    const span = Math.max(1, this.range.end - this.range.start);
    const to = direction === "up" ? Math.max(0, this.range.start - span) : Math.min(n - 1, this.range.end + span - 1);
    this.pinned = direction === "down" && to >= n - 1;
    this.scroll.scroll_to_item(to, direction === "up" ? "top" : "bottom");
    return `Scrolled the call's chat ${direction}`;
  }

  scrollWords() {
    const n = this.rows().length;
    if (!n || !this.range) return "";
    return `messages ${this.range.start + 1} to ${Math.min(n, this.range.end)} of ${n} loaded${this.range.end < n ? " (more below)" : ""}${this.range.start > 0 ? " (more above)" : ""}`;
  }

  // What the voice agent asked to show, done in this window: { ok } once done, else { ok: false, why }.
  async voiceNav(nav) {
    const spaceOf = (place) => spaces().find((x) => String(x.id) === place || (x.machine && `${x.machine}/${x.id}` === place));
    const no = (why) => ({ ok: false, why });
    if (nav.kind === "screen") return (this.callScreen ??= new CallScreen(this)).act(nav);
    if (nav.kind === "panel") {
      if (nav.panel === "terminal" || nav.panel === "chat") return no("the window switches an Assistant between Chat and Terminal on its own tab, which a call can't reach yet");
      run("layout.select", { stack: "panel-body", child: nav.panel === "artifacts" ? "artifacts" : nav.panel });
      run("layout.show", { id: "panel" });
      return { ok: true };
    }
    if (nav.kind === "space") {
      const sp = spaceOf(nav.place);
      if (!sp) return no("this window doesn't have that space");
      run("space.select", { id: sp.id });
      return { ok: true };
    }
    if (nav.kind === "chat") {
      // the call's own chat: its pane; another chat: its space, or its task's chat in the Tasks panel
      if (nav.addr === this.addr) { const mine = this.myPane() ?? this.lastPane; if (!mine) return no("its pane isn't open"); this.revealPane(mine); return { ok: true }; }
      if (/\/worker$/.test(nav.chat ?? "")) return openWorkerView({ terminal: nav.addr, task: nav.ref ?? nav.chat.slice(0, -7).split(":").pop(), folder: nav.folder, machine: nav.machine }, { mode: "chat" });
      if (String(nav.chat ?? "").startsWith("p:")) { const sp = spaceOf(nav.chat.slice(2).replace(":", "/")); if (!sp) return no("this window doesn't have that space"); run("space.select", { id: sp.id }); return { ok: true }; }
      return no("that chat isn't running");
    }
    if (nav.kind === "task") {
      const want = { terminal: nav.addr, task: nav.ref ?? String(nav.task).split(":").pop(), folder: nav.folder, machine: nav.machine };
      return openWorkerView(want, { mode: nav.tab === "review" ? "chat" : nav.tab ?? "chat",
        ...(nav.tab === "review" ? { review: view => openOverlay({ mod: "accept-card", kind: "dialog", modal: true, width: 640, height: 640,
          props: { ref: view.task, folder: view.key.folder, machine: view.key.machine, title: view.title, key:`${view.key.slug}#${view.key.id}`, featureOwner:view.featureOwner, feature:view.feature, space:view.space } }) } : {}) });
    }
    if (nav.kind === "tasks" || nav.kind === "needs") {
      run("layout.select", { stack: "panel-body", child: TASKS_STACK });
      backToTasks();
      run("layout.show", { id: "panel" });
      // the filter row's chip and the search field, as the Tasks list's own keys set them (mods/tasks)
      const FILTER = { need: "needs", work: "working", ready: "ready", deferred: "deferred", merging: "merging", queued: "queued", scheduled: "scheduled", todo: "todo", done: "done", automations: "automations" };
      const at = Date.now();
      const filter = nav.kind === "needs" ? "needs" : FILTER[nav.filter] ?? "all";
      if (nav.kind === "tasks" && nav.search) setShared("tasks.searchreq", { q: String(nav.search), filter, at });
      else setShared("tasks.filterreq", { key: filter, at });
      return { ok: true };
    }
    if (nav.kind === "artifact") { openViewer({ id: nav.artifact, title: nav.title, version: nav.v, machine: nav.machine ?? null }); return { ok: true }; }
    if (nav.kind === "settings") { run("app.settings", nav.section ? { section: String(nav.section).toLowerCase() } : {}); return { ok: true }; }
    return no("the window can't show that");
  }

  callSay(m) {
    const dir = this.callDir;
    const name = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}.json`;
    fs.writeFile(`${dir}/in/${name}`, JSON.stringify(m)).catch(() => {});
  }

  // What read_chat tells the voice agent: the status and the last messages.
  callRecent() {
    const items = (this.conv?.items ?? []).filter((x) => x.kind === "user" || x.kind === "agent" || x.kind === "ask").slice(-10);
    const st = this.status();
    const text = [`The coding agent is ${st === "blocked" ? "waiting for the person" : st ?? "idle"}.${this.conv?.doing ? ` Now: ${this.conv.doing}.` : ""}`,
      ...items.map((x) => `${x.kind === "user" ? "Person" : "Agent"}: ${String(x.text).slice(0, 1500)}`)].join("\n\n");
    fs.writeFile(`${this.callDir}/recent.txt`, text).catch(() => {});
  }

  callMute(cx) {
    if (!this.call) return;
    this.call.muted = !this.call.muted;
    this.callSay({ type: "mute", on: this.call.muted });
    this.callShared();
    cx.notify();
  }

  async hangup() {
    this.voiceWait?.dispose();
    const call = this.call;
    this.call = null;
    this.callShared();
    if (!call) return;
    this.callSay({ type: "hangup" });
    const pid = call.pid;
    if (pid) exec("sh", ["-c", 'sleep 1; kill "$1" 2>/dev/null; true', "x", String(pid)]);
  }

  // The call for the sidebar's call card (mods/spaces-chat voiceRow): shared "chat.calls" =
  // { <chat pane>: { phase, who, muted, started, beat, name, tab, said } }.
  callShared() {
    this.notePresentationVoice?.();
    const mine = this.myPane() ?? this.lastPane;
    if (!mine) return;
    const all = { ...(shared("chat.calls") ?? {}) };
    const c = this.call;
    if (c) {
      const tab = panes().find((p) => p.pane === mine)?.tab ?? null;
      all[mine] = { phase: c.phase, doing: c.doing ?? "", who: c.who, muted: c.muted, started: c.started, beat: c.beat ?? Date.now(),
        name: agent.NAMES[this.kind] ?? "the agent", tab, said: c.said ?? "" };
    } else if (all[mine]) delete all[mine];
    else return;
    setShared("chat.calls", all);
  }

  // Why a call ended or didn't start: shown at the top of the window (mods/chat-call) until closed.
  callError(text) {
    setShared("chat.callError", { text, pane: this.myPane() ?? this.lastPane ?? null, at: Date.now() });
  }

  // ---- model button and picker -----------------------------------------------------------------

  current() {
    if (!this.kind) return null;
    // A resumed conversation's log names the model it ran on before: until this process
    // writes, its arguments and settings say what it runs on.
    let meta = this.conv?.meta ?? {};
    const born = this.t?.created_ms;
    if (born && meta.at && meta.at < born) meta = { used: meta.used, window: meta.window };
    return agent.current(this.kind, this.argv, meta, this.dflt);
  }

  // The model picker (mods/chat-models), as a popover just above the model button: the chat
  // works out everything it shows (both agents' models, efforts, permission modes) and passes
  // it as props. `at`: where the button was pressed, in the window.
  openPicker(at, cx, name = null) {
    const c = this.current();
    if (!c || this.picking) return;
    if (this.kind === "codex" && !this.dflt?.home) { toast({ title: "Account settings are loading", body: "Try again once this account has been identified." }); return; }
    this.picking = true;
    cx.spawn(async (cx) => {
      try {
        const stale = !this.pickCache || Date.now() - this.pickCache.at > 60000 || this.pickCache.machine !== this.machine;
        if (stale) {
          const [claude, codex, known] = await Promise.all([agent.defaults("claude", this.machine), agent.defaults("codex", this.machine),
            knownAgents({ on: this.machine }).catch(() => [])]);
          const prog = (key) => known.find((a) => a.key === key || (a.run ?? [])[0] === key);
          this.pickCache = { at: Date.now(), machine: this.machine, dflts: { claude, codex },
            icons: Object.fromEntries(["claude", "codex"].map((k) => [k, { icon: prog(k)?.icon ?? null, tint: Boolean(prog(k)?.tint) }])),
            installed: Object.fromEntries(["claude", "codex"].map((k) => [k, prog(k) ? prog(k).installed !== false : true])) };
        }
        const { dflts, icons, installed } = this.pickCache;
        if (this.kind) dflts[this.kind] = this.dflt ?? dflts[this.kind];
        // its machine out of reach now: the menu says so once a change is chosen (the restart waits for it)
        const offline = this.machine && !online(this.machine) ? this.machine : null;
        const currentRow = agent.rowFor(c.agent, c);
        // Installed agents only (and always the one running).
        const menus = Object.fromEntries([c.agent]
          .map((k) => [k, agent.menuFor(k, dflts[k], k === c.agent ? currentRow : null)]));
        // As tall as the menu can get (chat-models' sizes): border and padding, another machine's
        // offline line, agent tabs, search, the list (it scrolls past 8 rows), separator, Reasoning header
        // and levels, Fast, Permissions, the new conversation's two lines, Restart (two lines).
        const W = 340, H = 2 + 10 + 20 + 34 + 36 + 8 * 31 + 9 + 26 + 34 + 31 + 31 + 40 + 50;
        openOverlay({ mod: "chat-models", kind: "popup", frame: "none", width: W, height: H,
          at: at ? { x: Math.max(8, at.x - W + 90), y: Math.max(8, at.y - H - 10) } : "pointer",
          props: { pane: this.pickKey(), offline, width: W, height: H, select: name ? findModel(menus, name) : null,
            current: { agent: c.agent, model: currentRow, effort: c.effort ?? null, fast: c.fast, perm: c.perm ?? null },
            menus, icons, permDefault: { claude: dflts.claude?.mode ?? "manual", codex: "auto" } } });
      } finally {
        this.picking = false;
        cx.notify();
      }
    });
  }

  // /model typed in the box: the picker over the model button (before the first message, the
  // menu that chooses what it starts on), with the model named chosen. Without a picker (no
  // pane, no agent yet) it only says why nothing went.
  modelCommand(name, cx) {
    if(this.gatedFeature()){toast({title:'Use the verified Feature account',body:'Changing this Feature’s agent is not enabled yet.',level:'info'});return;}
    const b = this.composerAt;
    if (this.phase === "fresh") {
      if (!this.choice?.sel || !this.choice?.data) return;
      if (b) this.choice.at = { x: b.x + b.width - 120, y: b.y + b.height - 32, width: 80, height: 28 };
      choices.openMenu(this.choice, name ? findModel(this.choice.data.menus, name) : null);
      return;
    }
    if (!this.pickKey() || !this.current()) {
      this.note = { id: `note-${Date.now()}`, text: "Not sent: /model would change the model for every later agent." };
      cx.timer.after(6000, (cx) => { this.note = null; cx.notify(); });
      return;
    }
    this.openPicker(b ? { x: b.x + b.width - 90, y: b.y + b.height - 18 } : this.pickAt, cx, name);
  }

  // Who the picker's Restart is for (chat-models' props.pane, back in shared "chat.restartreq"):
  // this chat's pane, or in a task's chat (the Tasks panel; no pane of its own) its worker.
  pickKey() {
    return this.savedHistory ? null : this.thread ? (this.addr ? `thread:${this.addr}` : null) : this.myPane();
  }

  // Restarts the agent with what the picker chose; this chat follows the new one.
  applyPick(pick, cx) {
    if (this.presentationBlocked?.() || this.restarting || !pick) return;
    if (["working", "blocked"].includes(this.status?.()) || this.call || this.dict?.state && this.dict.state !== "idle") {
      toast({ title: "Finish the current turn first", body: "Apply settings when the agent is idle and voice is off." });
      return;
    }
    if (this.alternatePresentation) {
      if (this.machine || this.companion || this.gatedFeature() || !this.presentationVerified()) {
        toast({ title: "Use the agent's Terminal", body: "Change settings in the original Terminal for this view.", level: "info" });
        return;
      }
      if (pick.agent !== this.kind || !agent.sessionOf(this.kind, this.path)) {
        toast({ title: "Waiting for the current session", body: "The agent's session must be verified before applying settings.", level: "info" });
        return;
      }
      const {agent: kind, model, effort, fast, perm} = pick;
      const pane = this.myPane(), address = this.addr, terminal = this.t;
      const request = () => requestPaneSwitch(pane, "chat", address, terminal, {agent:kind,model,effort,fast,perm});
      const failed = e => toast({ title: "Couldn't apply settings", body: plainError(e), level: "info" });
      if (this.draftFile && (this.draftRevision ?? 0) > (this.draftSaved ?? 0)) {
        // The owning Chat loads the draft as soon as its replacement mounts.
        const presentation = this.presentationState().token;
        this.restarting = true;
        cx.notify();
        cx.spawn(async cx => {
          try {
            await this.saveDraft();
            if (!this.presentationCurrent(presentation) || this.historyClosed || this.addr !== address) return;
            if (this.draftRevision !== this.draftSaved) throw new Error("Wait for the draft to save, then apply settings again.");
            request();
          } catch (e) { failed(e); }
          finally { this.restarting = false; cx.notify(); }
        });
      } else {
        try { request(); } catch (e) { failed(e); }
      }
      return;
    }
    if (this.thread) return this.switchTask(pick, cx);
    const mine = this.companion ? chatPane(terminals().find(x => x.address === this.addr)) : this.myPane();
    if (this.companion && !panes().some(p => p.pane === mine && p.mod === "chat")) {
      toast({ title: "Use the original agent tab", body: "Switch its terminal to Chat to apply settings here." }); return;
    }
    if (this.restarting || !mine || !this.t) return;
    const address=this.addr,epoch=this.readEpoch,presentation=this.presentationState?.().token ?? null;
    const current=()=>this.presentationCurrent?.(presentation)!==false&&!this.historyClosed&&this.addr===address&&this.readEpoch===epoch;
    const expected = this.t;
    const before = this.current();
    const settings = Object.fromEntries(["model","effort","perm","fast"].filter(field => pick[field] != null && pick[field] !== before?.[field])
      .map(field => [field,pick[field]]));
    if (!Object.keys(settings).length && pick.agent === this.kind) {
      this.controlPick = null;
      cx.notify();
      return;
    }
    this.restarting = true;
    cx.spawn(async (cx) => {
      try {
        if(!current())return;
        const t = JSON.parse((await hc(["get", address, "--json"])).stdout);
        if(!current())return;
        if (!t.foreground?.pid || t.address !== address || t.state !== "live" || t.created_ms !== expected.created_ms ||
            t.pid !== expected.pid || expected.foreground?.pid !== t.foreground.pid)
          throw new Error("The original agent process is no longer available.");
        if (["working", "blocked"].includes(t.status?.state ?? t.status) || ["working", "blocked"].includes(this.status?.()))
          throw new Error("Finish the current turn before applying settings.");
        const account=await agent.defaults(this.kind,this.machine,{pid:t.foreground.pid});
        if(!current())return;
        const raw=t.foreground?.argv??[],at=agent.agentAt(raw);
        const argv=[...agent.launchPrefix(this.kind,t.argv??raw,account.home),...raw.slice(at+1)];
        const chosen=await agent.restartPick(pick,this.kind,argv,account.home,this.machine);
        if(!current())return;
        const session = agent.sessionOf(this.kind,this.path);
        if (pick.agent === this.kind && !session) throw new Error("The agent's current session could not be verified.");
        const built=agent.argvFor(chosen,{agent:this.kind,argv,home:account.home,session});
        if (pick.agent === this.kind && !built.resume) throw new Error("The current account could not be verified for this session.");
        this.swapping = true;
        const next = await agent.restart(t, built, mine, {current:()=>current() && !["working","blocked"].includes(this.status?.()),settings});
        if(!current())return;
        this.controlPick = null;
        this.follow_to(next);
        this.note = { id: `note-${Date.now()}`, text: built.resume ? "Restarted. The conversation continues." : `Started ${agent.NAMES[pick.agent]} with a handoff.` };
        cx.timer.after(6000, (cx) => { this.note = null; cx.notify(); });
      } catch (e) {
        if(current())toast({ title: "The agent didn't restart", body: plainError(e), level: "error",
          ...(e?.restart ? { action: { name: 'mod.open', args: { name: 'workspace-restarts' } } } : {}) });
      } finally {
        this.swapping = false;
        this.restarting = false;
        cx.notify();
      }
    });
  }

  taskActionsAmbiguous() {
    const current = this.inner && shared("tasks.thread");
    return (current && threadIdentity(current) === threadIdentity(this.taskView) ? current : this.taskView)?.folderCollision === true;
  }

  taskSelectionCurrent() {
    return !(this.taskPanelHidden || this.presentationBlocked?.()) && !this.historyClosed && (!this.inner || threadIdentity(activeTaskThread()) === threadIdentity(this.taskView));
  }

  // A task's chat: herdr-task switch starts its worker again on the pick, in the same session
  // when the CLI stays the same (else with a handover), and ends the old one. Only herdr-task
  // starts it, so it never gets a pane, a tab or herdr.chat (the parked sweep would end it);
  // the Tasks panel's view then follows the new worker, as after Resume.
  switchTask(pick, cx) {
    if (this.restarting || !this.addr || !this.taskSelectionCurrent()) return;
    if (this.taskActionsAmbiguous()) { toast({ title: "Multiple task lists", body: "Task actions are unavailable for this folder.", level: "info" }); return; }
    this.restarting = true;
    this.note = { id: `note-${Date.now()}`, text: "Restarting…" };
    cx.spawn(async (cx) => {
      try {
        const t = JSON.parse((await hc(["get", this.addr, "--json"])).stdout);
        const k = this.taskKey;
        const ref = this.taskRef ?? (k?.id != null ? String(k.id) : null);
        const folder = k?.folder;
        if (!ref || !folder || !k?.slug || !this.taskSelectionCurrent()) throw new Error("This chat's exact task wasn't found.");
        const on=k?.machine??this.machine;
        if(!t.foreground?.pid)throw new Error("This account's process is no longer running.");
        const account=await agent.defaults(this.kind,on,{pid:t.foreground.pid}),raw=t.foreground?.argv??[];
        const argv=[...agent.launchPrefix(this.kind,t.argv??raw,account.home),...raw.slice(agent.agentAt(raw)+1)];
        const chosen=await agent.restartPick(pick,this.kind,argv,account.home,on);
        if(!this.taskSelectionCurrent())throw new Error("The selected task changed before restart.");
        const built=agent.argvFor(chosen,{agent:this.kind,argv,home:account.home});
        this.swapping = true;
        const r = await scopedTaskCommand({machine:on,folder,key:k,featureOwner:this.taskView?.featureOwner},
          ["switch",ref,"--argv",JSON.stringify(built.base)]);
        let out = null;
        try { out = JSON.parse(r.stdout || "null"); } catch {}
        if (r.code !== 0 || !out?.terminal) throw new Error(out?.error || r.stderr?.trim().split("\n").pop() || "Its agent didn't start.");
        const addr = on && !String(out.terminal).includes("/") ? `${on}/${out.terminal}` : out.terminal;
        this.controlPick = null;
        updateTaskThread(this.taskView, { terminal: addr, historical: false, log: null, session: null, note: null, at: Date.now() });
      } catch (e) {
        this.note = null;
        toast({ title: "The agent didn't restart", body: plainError(e), level: "error" });
      }
      this.swapping = false;
      this.restarting = false;
      cx.notify();
    });
  }

  // Buttons as the tasks panel draws them: primary is the view's one main action.
  // A finished or stopped task's Resume: herdr-task resume starts its agent again on its session
  // (a handoff when that's gone); the Tasks panel's view then follows the new agent.
  resumeTask(cx) {
    const k = this.taskKey;
    if (!k || this.resuming || !this.taskSelectionCurrent() || this.taskActionsAmbiguous()) return;
    this.resuming = true;
    cx.spawn(async (cx) => {
      try {
        const r = await scopedTaskCommand({...k,key:k,featureOwner:this.taskView?.featureOwner},["resume",this.taskRef ?? String(k.id)]);
        let out = null;
        try { out = JSON.parse(r.stdout || "null"); } catch {}
        if (r.code !== 0 || !out?.terminal) throw new Error(out?.error || r.stderr?.trim().split("\n").pop() || "Its agent didn't start.");
        const addr = k.machine && !String(out.terminal).includes("/") ? `${k.machine}/${out.terminal}` : out.terminal;
        updateTaskThread(this.taskView, { terminal: addr, historical: false, log: null, session: null, note: null, at: Date.now() });
      } catch (e) {
        toast({ title: "Couldn't resume the task", body: plainError(e), level: "error" });
      }
      this.resuming = false;
      cx.notify();
    });
  }

  button(id, label, icon, kind, t, fn) {
    const primary = kind === "primary";
    return h_flex().id(id).h(28).flex_none().gap(6).items_center().rounded(7).cursor_pointer().text_size(12.5).font_medium()
      .pl(icon ? 7 : 10).pr(10)
      .when(primary, (el) => el.bg(t.solid).text_color(t.solid_foreground).hover((s) => s.opacity(0.88)))
      .when(kind === "secondary", (el) => el.border_1().border_color(t.input).bg(t.background).text_color(t.foreground).hover((s) => s.bg(t.hover)))
      .when(kind === "ghost", (el) => el.text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .on_click((_e, cx) => { cx.stop_propagation(); fn(cx); cx.notify(); })
      .when(Boolean(icon), (el) => el.child(svg(icon).size(14).flex_none()))
      .child(label);
  }

  // A 26 px icon button for the composer's bar (ghost, or on while `on`).
  iconButton(id, icon, t, on, fn) {
    return div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(7).cursor_pointer()
      .when(on, (el) => el.bg(t.blocked + "22").text_color(t.blocked))
      .when(!on, (el) => el.text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .on_click((_e, cx) => { cx.stop_propagation(); fn(cx); cx.notify(); })
      .child(svg(icon).size(14));
  }

  // Keeps the newest row in view, once this render's rows (and their measured heights) are in.
  follow_bottom(rows) {
    if (this.reanchor) {
      this.reanchor = false;
      const i = this.anchor && Date.now() < this.anchor.until ? (this.history?.snapshot?.positions.get(this.anchor.id)??-1) : -1;
      if (i >= 0) this.scroll.scroll_to_item(i, "top");
    }
    if (!this.stick) return;
    this.stick = false;
    if (this.pinned) this.scroll.scroll_to_bottom();
  }

  // A full-size message instead of the conversation: finding it, not found, ended.
  notice(t, title, body, actions = []) {
    return v_flex().flex_1().min_h(0).items_center().justify_center().px(24).gap(6)
      .child(svg("mods/workspace-chrome/terminal.svg").size(18).flex_none().text_color(t.dim))
      .child(div().pt(4).font_medium().text_color(t.foreground).child(title))
      .when(Boolean(body), (el) => el.child(div().max_w(360).text_center().text_size(12.5).text_color(t.muted).child(body)))
      .when(actions.length > 0, (el) => el.child(h_flex().pt(8).gap(6).children(actions)));
  }

  // ---- the conversation's rows ----------------------------------------------------------------


  rows() { return this.history?.snapshot?.rows ?? []; }

  // A layout/status refresh belongs to the same timeline. Only an actual
  // conversation/route change may replace it with the Opening notice.
  historyIdentity() {
    return [this.addr,this.timelineIdentity??this.path,this.kind,this.role,this.feature,this.pickKey()??this.areaKey(),
      this.machine,this.taskRef,this.savedHistory?.view,
      this.t?.labels?.["herdr.task"],this.t?.labels?.["herdr.role"],this.t?.labels?.["herdr.space"],this.t?.labels?.["herdr.coordinator.space"]];
  }

  historyTaskInputs() {
    const sources=[this.tasks,this.spaceTasks,this.assistant(),this.feature,this.machine];
    if(!equal(this.historyTaskMemo?.sources,sources))this.historyTaskMemo={sources, ...taskTimelineInputs(...sources)};
    return this.historyTaskMemo;
  }

  historyContext(presentation = this.presentationState?.()) {
    const screens=shared("chat.screens")??{},by=this.workerTasks(), tasks=this.historyTaskInputs();
    const screenSig=JSON.stringify([this.addr,...by.keys()].filter(addr=>screens[addr]?.length).map(addr=>[addr,screens[addr]]));
    const machineSig=JSON.stringify(Object.entries(shared("spaces-chat")?.machines??{}).map(([id,m])=>[id,m.name]));
    return [this.addr,this.path,this.kind,this.role,this.feature,this.pickKey()??this.areaKey(),
      presentation?.token ?? null,
      this.width,this.column(),zoomOf(),this.findQuery(),tasks.links,tasks.workers,this.reach,
      this.historyRevision??0,this.firstTask,this.taskRef,this.machine,this.remoteTaskError??false,this.historical,this.t?.template,this.t?.cwd,this.t?.foreground?.cwd,
      this.t?.labels?.["herdr.task"],this.t?.labels?.["herdr.role"],this.t?.labels?.["herdr.space"],this.t?.labels?.["herdr.coordinator.space"],
      screenSig,machineSig,this.askRead?.phase,this.asks,this.asyncQuestionVersion ?? 0,
      JSON.stringify((this.wasks??[]).map(a=>[a.id,a.terminal,a.ref,a.secret?.kept,a.requestHash,a.approval,a.inboxRevision,a.stale,a.inboxIdentity,a.taskBinding,
        a.words?.kind==="permission" ? permissionTaskKey(by.get(a.terminal)) : null])),
      ...(this.wasks??[]).filter(a=>a.words?.kind==="permission"),
      (this.sasks??[]).map(a=>`${a.name}:${a.kept}`).join("|"),this.measureGen??0];
  }

  historyStamp() {
    // News is first so the planner can distinguish a news-only refresh from
    // new messages, card state, activity or other source changes.
    // A tail read can advance its byte cursor through records the log reader
    // deliberately omits. The immutable Conversation, not the byte offset,
    // identifies the displayed source.
    return [this.historyTaskInputs().news,this.conv,this.start,this.pending,this.pending?.length,this.replied,this.note,
      this.status(),this.arts,this.askEnds,this.loadingEarlier,this.historySourceRevision??0,
      this.cards?.revision,this.workerCards?.revision,this.codexCards?.revision,this.asyncCards?.revision,this.secretCards?.revision,
      dayOf(Date.now())];
  }

  historyCurrent(plan,presentation = this.presentationState?.(), context) {
    return !this.replacement&&this.historyVisible(plan,presentation)&&this.history.snapshot===plan&&plan.context===this.history.context&&equal(plan.context,context??this.historyContext(presentation));
  }

  historyVisible(plan,presentation = this.presentationState?.()) {
    return !(this.taskPanelHidden || this.presentationBlocked?.(presentation))&&!!plan?.owner&&!this.historyClosed&&this.history===plan.owner&&!plan.owner.closed&&equal(plan.scope,this.historyIdentity());
  }

  historyEvent(plan,fn) {
    return (...args)=>{if(this.historyCurrent(plan))return fn(...args);};
  }

  // A permission may survive a source-only history rebuild (e.g. new log
  // lines), but never a context invalidation, even if the values later return
  // to their old values. Preparation retains its context array in that epoch.
  permissionContextCurrent(plan,presentation = this.presentationState?.(), context) {
    return this.decisionsReady(presentation) && this.historyVisible(plan,presentation) &&
      plan.context === this.history.context && this.history.snapshot?.context === plan.context &&
      equal(plan.context, context??this.historyContext(presentation));
  }

  permissionBindingCurrent(binding,presentation = this.presentationState?.()) {
    if (!binding||!this.askDecisionCurrent(binding.ask,binding.owner===this.workerCards,presentation)) return false;
    const {ask, owner, id} = binding;
    if (owner === this.cards) {
      return ask.sourceAddress === this.addr && (ask.machine ?? null) === (this.machine ?? null)
        && ask.sourceEpoch === this.readEpoch
        && this.asks.includes(ask)
        && matchesPermission(binding, ask, owner, this.addr, this.machine);
    }
    if (owner !== this.workerCards || this.answeredAsks?.has(id) || ask.answered ||
        !this.wasks?.includes(ask) || this.shownAsks?.get(id) !== ask) return false;
    const task = this.workerTasks().get(ask.terminal);
    if (!task || task.ref !== ask.ref || binding.task !== permissionTaskKey(task)) return false;
    const listed = inboxSnapshot(shared).rows.find(a => a.id === id && a.terminal === ask.terminal);
    return matchesPermission(binding, ask, owner, ask.terminal, ask.machine ?? this.machine)
      && matchesInbox(binding, listed);
  }

  // Re-resolve a still-equivalent permission row in the current snapshot.
  // Do not run a closure from a replaced snapshot. A fresh press can survive
  // an ordinary log append, but a changed request, policy, route, layout or
  // card state requires the replacement presentation.
  currentPermissionRow(plan, row, contextCurrent = this.permissionContextCurrent(plan), bindingCurrent = binding => this.permissionBindingCurrent(binding)) {
    if (!row?.permission || !contextCurrent || !this.paneMeasured || !bindingCurrent(row.permission)) return null;
    const current = this.history.snapshot.index.get(row.id);
    if (!current?.permission || current.ask !== row.ask || current.owner !== row.owner) return null;
    if (current !== row && (!bindingCurrent(current.permission) || current.s.kind !== row.s.kind ||
        JSON.stringify(current.s.ctls?.map(c => [c.id,c.label,c.width,!!c.disabled,!!c.fn])) !==
        JSON.stringify(row.s.ctls?.map(c => [c.id,c.label,c.width,!!c.disabled,!!c.fn])))) return null;
    return current;
  }

  // One paint callback can contain many strips of the same request. The
  // host pane inventory and permission journal are expensive native copies;
  // capture them once per paint, never reuse them for a press or a decision.
  permissionPaint(plan, contextCurrent, presentation) {
    const checks = new Map(), appearances = new Map();
    const bindingCurrent = binding => {
      if (!checks.has(binding)) checks.set(binding,this.permissionBindingCurrent(binding,presentation));
      return checks.get(binding);
    };
    return row => {
      if (!row.permission) return {presented:row,live:false};
      const current = this.currentPermissionRow(plan,row,contextCurrent,bindingCurrent);
      const binding = row.permission;
      if (!appearances.has(binding)) appearances.set(binding,this.permissionAppearance(row));
      return {presented:this.permissionPresentation(plan,row,contextCurrent,current,appearances.get(binding)),live:!!current};
    };
  }

  permissionAppearance(row) {
    return {entry:row.owner.host.presentation?.(row.ask),
      stale:row.owner===this.workerCards ? inboxSnapshot(shared).phase!=="ready"||row.ask.stale : this.askRead?.phase==="stale"||this.askRead?.phase==="error"};
  }

  permissionPresentation(plan, row, contextCurrent, current, appearance) {
    if (!row.permission) return row;
    if (current === undefined) current = this.currentPermissionRow(plan,row,contextCurrent);
    const {entry,stale} = appearance??this.permissionAppearance(row);
    let s = presentPermissionStrip(row.s,entry);
    if (s.kind === 'permission-controls' && this.permissionOpening?.has(row.ask))
      s = {...s, ctls:s.ctls.map(c => /^ask-rule-/.test(c.id) ? {...c,label:"Opening…",disabled:true} : c)};
    // Checking is a neutral status-only card, not a stale actionable card.
    if(!stale&&!this.machine&&approvalChecking(row.ask.approval)&&s.kind!=="permission-controls")return s===row.s?row:{...row,s};
    return !current ? {...row,s:unavailablePermissionStrip(s,stale)} : s === row.s ? row : {...row,s};
  }

  noteHistoryPress(plan, e, cx, paintedPermissions) {
    this.permissionPress = null;
    if (this.historyCurrent(plan)) this.bodyPress = unzoom(e.local_position?.y);
    const width = unzoom(e.bounds?.width), x = unzoom(e.local_position?.x);
    // A resize/zoom can land between the size callback and the input event.
    // The list fills the pane horizontally; reconcile its actual bounds, but
    // never use the press to activate an action from the old layout.
    if (this.historyVisible(plan) && Number.isFinite(width) && width > 0 && Math.abs(width - this.width) > 1) {
      this.width = width;
      if (this.rawPaneSize) this.rawPaneSize = {...this.rawPaneSize, width: e.bounds.width};
      cx?.notify(); return;
    }
    if (paintedPermissions?.get("authority")===this.decisionRevision && this.paneMeasured && this.permissionContextCurrent(plan) && Number.isFinite(width) && Number.isFinite(x) &&
        Math.abs(width - this.width) <= 1 && x >= 0 && x < width) {
      // A transition can finish between a disabled paint and the click.
      // Capture the enabled rows of the *pressed* frame, not merely the
      // request state at delivery time. Scrolling uses the same list key.
      const enabled = new Set([...(paintedPermissions??[])].filter(([,live])=>live===true).map(([key])=>key));
      const actions = new Map([...(paintedPermissions??[])].filter(([,v])=>Array.isArray(v)));
      this.permissionPress = {plan, revision:this.decisionRevision, width, x, column: this.column(), zoom: zoomOf(), position: e.position, enabled, actions, fresh: true};
    }
  }

  historyRowClick(plan, key, cx, sizes, paintedPermissions) {
    const press = this.permissionPress; this.permissionPress = null;
    const row = plan?.index.get(key);
    if (!row?.permission) {
      if((row?.kind==="queued"||row?.kind==="pending"&&row.failed)&&
          (!this.decisionsReady()||paintedPermissions?.get("authority")!==this.decisionRevision))return;
      if(row?.kind==="cardstrip"&&row.ask&&(!this.decisionsReady()||paintedPermissions?.get("authority")!==this.decisionRevision||
          (row.owner===this.cards&&!this.askDecisionCurrent(row.ask,false)||row.owner===this.workerCards&&!this.askDecisionCurrent(row.ask,true))))return;
      if (row?.kind === "cardstrip" && row.ask?.words.kind === "questions" && ["option", "input", "review", "controls"].includes(row.s.kind)) {
        this.questionRowClick(plan,row,press,cx);
        return;
      }
      // News-only refreshes leave the rest of the committed layout interactive,
      // but an old Review/Needs-you action must not act on a new task state.
      if (this.historyCurrent(plan) && (row?.kind !== "tasknews" || plan.source?.[0] === this.historyTaskInputs().news)) this.clickRow(key, plan.rows, cx, sizes);
      return;
    }
    // The native list names the row actually pressed, not a scroll estimate.
    // Coordinates come from that same list's parent, not a previous pane click.
    const pressed = press?.plan.index.get(key);
    const current = this.currentPermissionRow(plan, row);
    if (!press?.enabled.has(key) || press.revision!==this.decisionRevision || this.pressMoved || press.zoom !== zoomOf() || press.column !== this.column() ||
        Math.abs(press.width - this.width) > 1 || !current ||
        this.currentPermissionRow(press.plan, pressed) !== current) {
      cx.notify(); return;
    }
    const inner = permissionInner(columnEdges(press.width, press.column));
    if (press.x < inner.left || press.x >= inner.right) return;
    const control = permissionHit(presentPermissionStrip(current.s,current.owner.host.presentation?.(current.ask)), press.x, inner);
    const painted = press.actions?.get(`${key}:actions`);
    if (control && (painted && !painted.includes(control.id) || !exactPayload(current.permission))) { cx.notify(); return; }
    current.owner.pressed(current.ask, this.history.snapshot);
    if(control?.fn&&(/^ask-rule-/.test(control.id)||/^ask-stop-advice-/.test(control.id)&&!control.independent)){
      if(this.permissionOpening?.has(current.ask))return;
      (this.permissionOpening??=new Set()).add(current.ask);
      cx.notify();
      const rule=/^ask-rule-/.test(control.id);
      const address=this.addr,epoch=this.readEpoch;
      const ruleCurrent=()=>!this.historyClosed&&!(this.taskPanelHidden || this.presentationBlocked?.())&&this.addr===address&&this.readEpoch===epoch&&exactPayload(current.permission);
      const ask=current.ask,worker=current.owner===this.workerCards,revision=this.decisionRevision;
      const approval=JSON.stringify(ask.approval),hash=requestHash(ask.req);
      cx.spawn(async cx=>{
        try{
          if(rule){if(ruleCurrent())await control.fn(cx,ruleCurrent);return;}
          await this.verifyAskDecision(ask,worker,revision,approval,hash);
          if(revision===this.decisionRevision&&this.currentPermissionRow(plan,row)===current&&exactPayload(current.permission))control.fn(cx);
        }catch(error){toast({title:rule?"Rule editor did not open":"Request no longer verified",body:rule?plainError(error):"Refresh before deciding.",level:"info"});}
        finally { this.permissionOpening.delete(current.ask); }
        cx.notify();
      });
    }else control?.fn(cx);
    cx.notify();
  }

  questionRowClick(plan, row, press, cx) {
    if (this.savedHistory || !press || this.pressMoved || press.revision !== this.decisionRevision ||
        press.zoom !== zoomOf() || press.column !== this.column() || Math.abs(press.width - this.width) > 1 ||
        press.plan.context !== plan.context || !this.permissionContextCurrent(plan)) return;
    const current = this.history.snapshot.index.get(row.id), pressed = press.plan.index.get(row.id);
    if (!current || current.ask !== row.ask || current.owner !== row.owner ||
        pressed?.ask !== row.ask || pressed.owner !== row.owner || pressed.s.kind !== current.s.kind) return;
    if (row.owner === this.asyncCards && !this.asyncQuestionCurrent(row.ask) ||
        row.owner === this.codexCards && this.codexCard() !== row.ask) return;
    const inner = permissionInner(columnEdges(press.width, press.column));
    const control = strips.hit(current.s, press.x, inner, this.cardW);
    const pressedControl = strips.hit(pressed.s, press.x, inner, this.cardW);
    if (!control || !pressedControl || (control.id ?? control.key) !== (pressedControl.id ?? pressedControl.key)) return;
    if (control.kind === "input") control.state?.focus();
    else {
      current.owner.pressed(current.ask, this.history.snapshot);
      control.fn(cx);
    }
    cx.notify();
  }

  historyKeyCurrent(plan, ask, owner, paintedPermissions) {
    if (!this.historyCurrent(plan)||paintedPermissions?.get("authority")!==this.decisionRevision||!this.decisionsReady()) return false;
    if (owner === this.asyncCards) return this.asyncQuestionCurrent(ask);
    if (ask.words?.kind !== "permission") return owner===this.workerCards?this.askDecisionCurrent(ask,true):owner!==this.cards||this.askDecisionCurrent(ask,false);
    if (owner.keyedFrame?.owner !== plan.owner || owner.keyedFrame?.scope !== plan.scope) return false;
    const row = plan?.index.get(`cs:card:${ask.id}:head`);
    const current = this.currentPermissionRow(plan, row);
    // If this frame painted the keyed card as updating, it is not a live
    // keyboard target either. Off-screen current cards may retain focus.
    if (paintedPermissions?.get(row?.blk) === false) return false;
    return !!current && current.ask === ask && current.owner === owner && exactPayload(current.permission);
  }

  clearHistory(closed=false) {
    this.permissionPress=null;
    this.historyTask?.cancel();this.historyTask=null;
    this.measurementTask?.cancel();this.measurementTask=null;this.measurementPending?.clear();
    this.history?.close();this.history=null;this.preparingHistory=null;this.preparationError=null;
    this.messageLayouts=null;
    if(closed){this.presentationTrace=null;this.historyClosed=true;this.findProjectionCache=null;this.findSnapshot=null;}
  }

  prepareHistory(t,cx) {
    if(this.historyClosed)return null;
    // The last plan can remain readable during a same-thread physical
    // replacement, but it must not be republished for the new generation.
    if(this.replacement){this.history?.suspend();this.preparingHistory=null;return this.history?.snapshot??null;}
    const work=this.history??=new Preparation();
    const context=this.historyContext(), source=this.historyStamp(), failure=this.preparationError;
    if(failure?.work===work&&!failure.retry&&equal(context,failure.context)&&equal(source,failure.source))return work.snapshot;
    if(failure)failure.retry=false;
    work.request(context,source,()=>this.historyPlan(),this.historyIdentity());
    this.scheduleHistory(cx);
    return work.snapshot;
  }

  retryPreparation(cx) {
    if(!this.preparationError||this.historyClosed)return;
    this.preparationError.retry=true;
    inRender(()=>this.prepareHistory(null,cx));
  }

  // Only consult live host snapshots at an already scheduled presentation
  // step. Never the render cache (which may survive an interrupted JS call),
  // focus, a terminal's owner label, or another visibility timer.
  presentationAbsent() {
    if ((this.taskPanelHidden || this.presentationBlocked?.())) return true;
    const mount=this.presentationMount;
    if(!mount)return false;
    try {
      if(mount.kind==="pane"){
        const ss=currentSpaces();
        return paneMayBeAbsent(mount,ss)&&paneMount(mount,ss,currentPanes())==="absent";
      }
      return layoutMount(mount,layout())==="absent";
    } catch { return false; }
  }

  scheduleHistory(cx) {
    const work=this.history;
    if(!work?.busy||this.historyTask)return;
    this.historyTask=cx.timer.after(0,cx=>inRender(()=>{
      this.historyTask=null;
      if(this.history!==work||work.closed)return;
      if(this.replacement){work.suspend();this.preparingHistory=null;return;}
      if(this.presentationAbsent()){
        work.suspend();this.preparingHistory=null;this.permissionPress=null;
        // A retry that was already queued is still due on reveal. Do not
        // turn it back into an unchanged, non-retriable preparation error.
        if(this.preparationError?.work===work)this.preparationError.retry=true;
        // Leave a dirty description even when no other data changes while
        // absent: the first mounted draw requests the latest plan exactly once.
        cx.notify();return;
      }
      // UI inputs can change between draw and a timer. Invalidate before doing
      // even the first unit of work or exposing any row's controls.
      work.request(this.historyContext(),this.historyStamp(),()=>this.historyPlan(),this.historyIdentity());
      const attempted=work.running??work.pending;
      // Amortize host wakeups and scope marshaling for cheap generator steps.
      // Preparation still stops at its existing three-millisecond time target.
      const result=work.step(4096);
      if(!equal(work.context,this.historyContext())){work.request(this.historyContext(),this.historyStamp(),()=>this.historyPlan(),this.historyIdentity());cx.notify();}
      if(result.error){
        this.preparingHistory=null;
        const error=String(result.error.message??result.error), previous=this.preparationError;
        this.preparationError={work,context:attempted?.context,source:attempted?.source,error};
        const trace=this.presentationTrace??viewTrace("chat-description",{terminal:this.addr,created:this.t?.created_ms,pid:this.t?.pid,epoch:this.readEpoch});
        trace.mark("prepare-failed");trace.finish("error",error);this.presentationTrace=null;
        if(!previous||previous.error!==error){this.decisionRevision=(this.decisionRevision??0)+1;cx.notify();}
        return;
      }
      if(result.changed&&work.snapshot){
        if(this.preparationError){this.preparationError=null;this.decisionRevision=(this.decisionRevision??0)+1;}
        this.rowRevisions=work.snapshot.revisions;
        this.linkRowsRevision=work.snapshot.linkRevision;
        this.taskOrder=work.snapshot.taskOrder;this.needsAt=work.snapshot.needsAt;
        if(work.snapshot.seenNew)this.seenNew={...this.seenNew,...work.snapshot.seenNew};
        this.preparingHistory=null;
        if(this.rewriteAnchor){
          if(!this.pinned&&work.snapshot.positions.has(this.rewriteAnchor)){this.anchor={id:this.rewriteAnchor,until:Date.now()+3000};this.reanchor=true;}
          this.rewriteAnchor=null;
        }
        if(work.snapshot.follow!==false)this.stick=true;
        cx.notify();
      }
      if(!work.busy)this.preparingHistory=null;
      this.scheduleHistory(cx);
    }));
  }

  *historyPlan() {
    // A published Conversation is immutable. pull constructs its successor before
    // advancing offsets; streaming queues another pass and never restarts this one.
    const q=this.findQuery();
    if(q)this.findProjectionCache??={rows:new Map(),bytes:0};
    const host=Object.assign(Object.create(Object.getPrototypeOf(this)),this);
    const st=this.status(),column=this.column();
    host.status=()=>st;host.findQuery=()=>q;host.column=()=>column;
    host.pressScreen=this.pressScreen?.bind(this);host.toTerminal=this.toTerminal?.bind(this);
    host.pending=[];host.replied=[];host.rowRevisions=new Map();host.newsMemo=null;
    const previous=this.history.snapshot, source=this.history.running.source;
    // A task-news-only change does not change message text, folds, linked
    // Markdown, permission bindings or layout context. If the news stays in
    // the same slots, replace only the changed rows and their measurement keys.
    if(previous?.context===this.history.context && previous.source && !q &&
      previous.source[0]!==source[0] && equal(previous.source.slice(1),source.slice(1))) {
      const patched=yield* this.patchTaskNews(host,previous,source);
      if(patched)return patched;
    }
    // Keep immutable message layouts across tail and status updates. Live
    // actions and chronological overlays still come from this preparation.
    host.unfolded = new Set(this.unfolded);
    host.diagramSources = new Set(this.diagramSources);
    const layout = [this.width, column, this.machine, this.t?.foreground?.cwd ?? this.t?.cwd ?? null,
      this.machine ? null : home(), JSON.stringify([...host.diagramSources])];
    if (!q) {
      if (!equal(this.messageLayouts?.layout, layout)) this.messageLayouts = { layout, rows: new WeakMap() };
      host.messageLayouts = this.messageLayouts;
    }
    host.messageSources = new WeakMap();
    for(const p of this.pending??[]){yield;host.pending.push({...p});}
    for(const p of this.replied??[]){yield;host.replied.push({...p});}
    for(const [id,state] of this.rowRevisions??[]){yield;host.rowRevisions.set(id,{...state});}
    const plan=new PreparedHistory();plan.owner=this.history;plan.context=this.history.context;plan.scope=this.history.scope;
    plan.generation=this.measureGen??0;plan.findQuery=q;plan.source=source;plan.newsRows=new Map();this.preparingHistory=plan;
    const base=yield* host.rowPlan();
    let rows=base;
    if(q){rows=[];
    for(const row of base){
      yield;
      if(q&&row.kind==='agent'&&!row.clip&&row.text?.length>1100){
        const f=host.findData(row,q);
        if(f.projection&&f.hits.length&&!f.limited){
          const chunks=markdownChunks(host.mentionsIn?.(row.text)??row.text,Math.max(320,Math.min(1100,Math.floor(host.width*1.4))),q);
          if(chunks.length){
            for(const [i,c] of chunks.entries()){
              yield;
              rows.push({...row,id:i?`${row.id}:find-md:${i}`:row.id,findRoot:row.id,text:c.source,findHtml:c.projection,
                top0:i?false:row.top0,bot0:i<chunks.length-1?false:row.bot0});
            }
            continue;
          }
        }
        row.find=f;
      }
      rows.push(row);
    }}
    plan.rows=rows;plan.recent=new RecentIndex(rows.length);plan.recordVersions=host.recordVersions;
    plan.messageKeys = new WeakMap();
    const reconciling=!!host.recordVersions&&host.recordVersions!==previous?.recordVersions;
    const sameLayout = !q && previous?.generation === plan.generation && previous.recordVersions === host.recordVersions;
    for(let i=0;i<rows.length;i++){
      yield;
      let row=rows[i];
      if(q){
        const f=host.findData(row,q,Math.max(0,FIND_LIMITS.matches-plan.findTotal));
        row.find=f;plan.findLimited||=f.limited;
        if(f.hits.length){
          const match={id:row.id,index:i,n:f.hits.length,hits:f.hits,source:f.source};
          if(row.findRoot){
            let logical=plan.findLogical.get(row.findRoot);if(!logical){logical=[];plan.findLogical.set(row.findRoot,logical);}
            const last=logical.at(-1);match.logicalId=row.findRoot;match.logicalOffset=last?last.logicalOffset+last.n:0;logical.push(match);
          }
          plan.findOffsets.set(row.id,plan.findTotal);plan.findById.set(row.id,match);
          plan.found.push(match);plan.findTotal+=match.n;plan.findEnds.push(plan.findTotal);plan.lit.add(row.id);
        }
      }
      const content = host.messageSources.get(row);
      const cached = content && previous?.messageKeys?.get(content);
      const open = content && host.opened.has(row.id);
      const state = host.rowRevisions.get(row.id);
      const reuse = sameLayout && cached && !row.paths?.length && cached.open === open && cached.revision === state?.revision &&
        cached.row.top0 === row.top0 && cached.row.bot0 === row.bot0;
      // Spacing and action bands have fixed heights. Their key describes
      // geometry, while the action payload always comes from the new row.
      const fixed = row.kind === "gap" || row.kind === "band";
      const oldPosition = fixed && sameLayout ? previous.positions.get(row.id) : undefined;
      const oldFixed = oldPosition === undefined ? null : previous.rows[oldPosition];
      const fixedKey = oldFixed?.kind === row.kind && oldFixed.h === row.h && oldFixed.blk === row.blk &&
        state?.drawRevision === state?.revision && state?.key === previous.keys[oldPosition] ? state?.key : undefined;
      const key = (reuse ? cached.key : fixedKey) ?? host.key(row);
      if (reuse) row = rows[i] = cached.row;
      if(reconciling&&!q&&["agent","user"].includes(row.kind)){
        const old=previous?.index.get(row.id),pos=previous?.positions.get(row.id);
        if(old&&previous.keys[pos]===key&&JSON.stringify(old)===JSON.stringify(row))row=rows[i]=old;
      }
      plan.keys.push(key);plan.index.set(row.id,row);plan.positions.set(row.id,i);
      const measured = this.heights.get(key);
      const estimate = measured == null ? (fixed ? row.h : reuse ? cached.estimate : undefined) ?? host.guess(row) : undefined;
      const h = measured ?? estimate;
      if (content) plan.messageKeys.set(content, { row, key, open, estimate, revision: host.rowRevisions.get(row.id)?.revision });
      plan.geometry.push(Number.isFinite(h)&&h>0?Math.min(h,40000):60);
      plan.missing.push(this.heights.has(key)?0:1);
      if(this.heights.has(key)&&Date.now()-(this.measuredAt.get(key)??0)<4000)plan.recent.set(i,this.measuredAt.get(key));
      if(row.kind==="imgs")for(const path of row.paths){yield;plan.paths.push(path);}
      if(row.kind==="artifact"){
        plan.artifacts.push(row);plan.pendingArts ||= row.pending;
        if(row.peek)for(const path of row.peek.paths){yield;plan.paths.push(path);}
      }
      if(row.kind==="cardstrip"){plan.strips.push(row.s);if(row.first)plan.cards.push(i);}
      if(row.kind==="tasknews")plan.newsRows.set(row.id,row);
    }
    plan.hasArtifacts=false;
    for(const item of host.conv?.items??[]){yield;if(item.kind==="artifact")plan.hasArtifacts=true;}
    plan.revisions=host.rowRevisions;plan.linkRevision=host.linkRowsRevision;
    plan.taskOrder=host.taskOrder;plan.needsAt=host.needsAt;plan.seenNew=host.seenNew;
    return plan;
  }

  *patchTaskNews(host,previous,source) {
    const news=yield* host.newsPlan(host.conv?.items??[]), next=new Map(news.inline);
    for(const e of news.extra){yield;next.set(e.row.id,e.row);}
    // Insertions/removals or a moved event need a new ordering and day/gap
    // rows. Use the existing cooperative full planner for those cases.
    if(next.size!==previous.newsRows?.size)return null;
    const changed=new Map();
    for(const [id,row] of next){
      yield;
      const old=previous.newsRows.get(id);
      if(!old||old.at!==row.at)return null;
      const updated={...row,top0:old.top0,bot0:old.bot0};
      if(JSON.stringify(updated)!==JSON.stringify(old))changed.set(id,updated);
    }
    if(!changed.size){previous.source=source;return previous;}
    const plan=Object.assign(new PreparedHistory(),previous,{source,follow:false,seenNew:null,rows:[],keys:[],index:new Map(),newsRows:new Map(),revisions:new Map()});
    host.rowRevisions=plan.revisions;
    for(const [id,state] of previous.revisions){yield;plan.revisions.set(id,changed.has(id)?{...state}:state);}
    for(let i=0;i<previous.rows.length;i++){
      yield;
      const old=previous.rows[i], row=changed.get(old.id)??old;
      const key=row===old?previous.keys[i]:host.key(row);
      plan.rows.push(row);plan.keys.push(key);plan.index.set(row.id,row);
      if(row.kind==="tasknews")plan.newsRows.set(row.id,row);
    }
    // Copy the most recent geometry only after the bounded row/index pass;
    // measurements can have arrived in the meantime. Keep other rows' exact
    // sizes, settling timestamps and missing-height state.
    plan.geometry=previous.geometry.copy();plan.missing=previous.missing.copy();plan.recent=previous.recent.copy();
    for(const [id] of changed){
      const i=plan.positions.get(id), key=plan.keys[i];
      if(key===previous.keys[i])continue;
      if(this.heights.has(key)){
        const h=this.heights.get(key);plan.follow ||= h!==plan.sizes[i];
        plan.measure(id,key,h,this.measuredAt.get(key)??0);
      }else{
        // News is a fixed-height/truncated strip; its old reserve is a better
        // interim estimate than jumping to an unmeasured height. Remeasure it.
        plan.missing.set(i,1);plan.recent.set(i,0);
      }
    }
    plan.taskOrder=host.taskOrder;plan.needsAt=host.needsAt;
    this.preparingHistory=plan;
    return plan;
  }

  *rowPlan() {
    const out = [];
    // The rows from `from` on are one message's block (spaced()).
    // Every row here is owned by this build. Add geometry in place rather than
    // copying all message rows once for blocks and again for spacing.
    const block = function*(from,blk){for(let k=from;k<out.length;k++){yield;out[k].blk=blk;}};
    if (this.start === 0) out.push({ kind: "top", id: "top" });
    else if (this.start) out.push({ kind: "loading", id: "loading" });
    const items = this.conv?.items ?? [];
    const working = this.status() === "working";
    yield;
    const arts = yield* this.resolveArtsPlan(items);
    // The space's tasks' news lines (newsLines()): Herdr's in place, the rest each before the
    // first thing said after its moment.
    yield;
    const news = yield* this.newsPlan(items);
    this.loadAskEnds();
    // Start screens answered or gone (screens.js): this agent's, and an Assistant's workers'.
    const screenEnds=[];
    for(const [addr,x] of [[this.addr,null],...this.workerTasks()]){
      yield;
      for(const c of addr?cardsOf(addr):[]){
        yield;
        if(c.state!=="open")screenEnds.push({at:x?.ref?this.afterNews(x.ref,c.opened):c.opened,
          row:{kind:"askend",id:`se:${c.id}`,text:`${x?.ref?`${x.ref} · `:""}${c.cli}'s start screen · ${c.how}`}});
      }
    }
    // Cards waiting on the person, in the timeline at their moment (DECISIONS, Chat): this
    // agent's own question in place of its "Asked you" line, the rest by time.
    yield;
    const cards = yield* this.timelinePlan();
    const ownQ = cards.find((c) => c.question && c.owner === this.cards);
    let qAt = -1;
    if (ownQ) for (let i = items.length - 1; i >= 0; i--) { yield; if (items[i].kind === "ask" && !items[i].closed) { qAt = i; break; } }
    const unsorted=[];
    for(const e of news.extra){yield;unsorted.push(e);}
    for(const e of this.askEnds){yield;unsorted.push({at:e.at,row:{kind:"askend",id:`ae:${e.id}`,text:`${e.title} · ${e.how}`}});}
    for(const e of screenEnds){yield;unsorted.push(e);}
    for(const c of cards){yield;if(!(c===ownQ&&qAt>=0))unsorted.push({at:c.at,card:c});}
    const tasks=yield* sortPlan(unsorted,(a,b)=>a.at-b.at);
    const putCard=function*(c){for(const [j,s] of c.strips.entries()){
      yield;
      out.push({kind:"cardstrip",id:`cs:${c.id}:${s.key}`,s,blk:c.id,first:j===0,last:j===c.strips.length-1,
        sig:strips.sig(s),owner:c.owner,ask:c.ask,permission:c.permission});
    }};
    const put=function*(e){yield;if(e.card)yield* putCard(e.card);else out.push({...e.row});};
    let ti = 0;
    // A day's line where a new day starts (Today, Yesterday, a weekday, a date), the first too.
    const days = new Set();let lastDay=-1;
    let dayFrom=0,dayUntil=0;
    const dated = (at) => {
      if (!(at > 1e12)) return;
      // Most history rows share a day. Avoid doing local-calendar conversion
      // for every row, including on a cold draw. Calendar arithmetic preserves
      // the short/long days at daylight-saving changes; out-of-order times miss.
      if(at<dayFrom||at>=dayUntil){
        dayFrom=dayOf(at);
        const next=new Date(dayFrom);next.setDate(next.getDate()+1);dayUntil=next.getTime();
      }
      const d = dayFrom;
      if (!days.has(d) && d > lastDay) { lastDay=d;days.add(d); out.push({ kind: "day", id: `day:${d}`, text: dayLabel(at) }); }
    };
    // The session's first message: the first user item (news read out of it comes before it, #589).
    let first = -1;
    for (let i = 0; i < items.length; i++) { yield; if (items[i].kind === "user") { first = i; break; } }
    const discard = this.kind === "codex" && this.historyMode === "paginated" && !this.ended && discardableTurn(this.records, agent.sessionOf("codex", this.path));
    for (let i = 0; i < items.length; i++) {
      yield;
      let x = items[i];
      while (ti < tasks.length && x.at && tasks[ti].at < x.at) { dated(tasks[ti].at); yield* put(tasks[ti++]); }
      if (i === qAt) { yield* putCard(ownQ); continue; }
      if (x.kind === "news") { const r = news.inline.get(x.id); if (r) { dated(x.at); out.push({ ...r }); } continue; }
      // An Autopilot wake: one quiet line, never its words (core/chat-log.js pilotLine).
      if (x.kind === "pilot") { dated(x.at); out.push({ kind: "pilot", id: x.id, text: pilotLine(x) }); continue; }
      if (x.kind !== "mark") dated(x.at);
      // A message this agent sent another (SHEP-27): "Assistant → SHEP-4", drawn as another agent's message is.
      if (x.kind === "sent") {
        if (x.text) out.push({ kind: "brief", id: x.id, label: `Message to ${sentTo(x, (a) => this.sender(a))}`, text: unsigned(x.text), at: x.at,
          who: selfName({ assistant: this.role === "coordinator" || assistant(this.t), task: this.taskRef, kind: this.kind }), to: sentTo(x, (a) => this.sender(a)) });
        continue;
      }
      if (x.kind === "artifact") {
        // A published artifact: its card (the latest publish of it; earlier ones a line), or a
        // quiet line while the registry doesn't list it yet.
        const r = arts.get(x.id);
        // its latest card shows its key pictures and first lines (peekOf: this machine's artifacts)
        if (r) out.push({ kind: "artifact", id: x.id, art: r.id, title: r.title, text: r.title, version: r.version, v: r.v, line: !r.latest, ...(r.latest ? { peek: this.peekOf(r.id, r.version) } : {}) });
        else if (Date.now() - (x.at ?? 0) < 180000) out.push({ kind: "artifact", id: x.id, pending: true, text: "" });
        continue;
      }
      // This chat started the agent from a template with the person's words as its task: the
      // template's part is a quiet row, the person's words their own message.
      const ft = this.firstTask?.trim();
      if (i === first && this.start === 0 && x.kind === "user" && ft && this.t?.template && String(x.text ?? "").trim().endsWith(ft)) {
        const body = String(x.text).trim().slice(0, -ft.length).trim();
        if (body) out.push({ kind: "brief", id: `${x.id}:b`, label: "New session", text: body });
        x = { ...x, text: ft };
      }
      if (x.kind === "user" && !(i === first && ft && x.text === ft) && this.brief(x, i, first)) {
        // Not typed by the person: a launch brief or another agent's message, as a quiet row.
        // A fresh start's handover says it all in its label.
        const restart = /^<restart>/.test(x.text ?? "");
        // Another agent's message (who: its sender) is drawn as a message (SHEP-12).
        out.push({ kind: "brief", id: x.id, label: this.brief(x, i, first), text: restart ? x.text.replace(/<\/?restart>/g, "") : x.from ? unsigned(x.text) : x.text, bare: restart, ...(x.from ? { who: fromName(x, (f, t) => this.sender(f, t), this.names()), at: x.at } : {}) });
        continue;
      }
      if (x.kind === "user") {
        const from = out.length;
        if (x.replyTo) out.push({ kind: "replyref", id: `rr:${x.id}`, to: x.replyTo, of: x.id, side: "user" });
        yield* this.putMessageContent(out, x);
        const chips = this.mentioned(x.text);
        if (chips.length) out.push({ kind: "chips", id: `tc:${x.id}`, tasks: chips.map((t) => ({ ...taskLink(t), ref: taskRef(t) })) });
        if (x.paths?.length) out.push({ kind: "imgs", id: `i:${x.id}`, paths: x.paths });
        // Its actions belong only to the band row under the message's block.
        if (x.text) {
          const bar = { id: `b:${x.id}`, of: x.id, target: x.text, text: x.text, side: "user", at: x.at, pills: this.savedHistory?[]:this.pills(x.id),
            acts: this.savedHistory?["copy"]:bandActs("user", x.text, { from: x.from, discard: discard?.id === x.id && !(i === first && ft) }),
            ...(discard?.id === x.id && !(i === first && ft) ? { discard: discard.token } : {}) };
          out.push({ kind: "band", id: `ab:${x.id}`, bar });
        }
        yield* block(from, x.id);
        continue;
      }
      if (x.kind === "agent") {
        const first = out.length;
        yield* this.putMessageContent(out, x);
        // Every message of the agent's gets its own actions and reactions, also while it works;
        // only the one it may still be writing (the newest, while working) waits. The actions go
        // under its last row.
        if (!(working && i === items.length - 1) && out.length > first) {
          const bar = { id: `b:${x.id}`, of: x.id, target: x.text, text: x.text, side: "agent", at: x.at, pills: this.savedHistory?[]:this.pills(x.id),
            acts: this.savedHistory?["copy"]:[...bandActs("agent", x.text, { fork: Boolean(this.kind) }), ...(this.kind ? ["feature"] : [])] };
          out.push({ kind: "band", id: `ab:${x.id}`, bar });
        }
        yield* block(first, x.id);
      } else if (x.kind !== "mark") out.push({ ...x });
    }
    while (ti < tasks.length) { dated(tasks[ti].at); yield* put(tasks[ti++]); }
    // Words that answered a card, shown at once, until the log has them right after their
    // question (log.js answers()): they are the newest thing said, so they go last.
    // What was typed while it works (here, in the web app or its terminal) waits in its CLI's
    // queue until it takes it at its next step: shown at once, quietly, as Queued.
    const st = this.status();
    const queue = st === "working" || st === "blocked" ? this.conv?.queued?.() ?? [] : [];
    const inQueue = new Set(queue.map((q) => norm(q.text)));
    if (this.replied.length || this.pending.length || queue.length) dated(Date.now());
    for (const r of this.replied) {yield;out.push({ kind: "user", id: `rp:${r.id}`, text: r.text });}
    for (const p of this.pending) {
      yield;
      const from = out.length;
      if (p.replyTo) out.push({ kind: "replyref", id: `rr:${p.id}`, to: p.replyTo, of: p.id, side: "user" });
      const queued = !p.waiting && p.delivered && inQueue.has(norm(p.text));
      out.push({ kind: "pending", id: p.id, text: p.text, files: p.files, failed: p.failed, late: p.late, waiting: p.waiting, delivered: p.delivered });
      if (p.paths?.length) out.push({ kind: "imgs", id: `i:${p.id}`, paths: p.paths, faded: !p.delivered });
      if (queued) out.push(this.queuedLine(p.id));
      yield* block(from, p.id);
    }
    for (const q of queue) {
      yield;
      if (this.pending.some((p) => norm(p.text) === norm(q.text))) continue;
      const from = out.length;
      out.push({ kind: "pending", id: `q:${q.id}`, text: q.text, files: q.images ? [imagesLine(q.images)] : [], delivered: true });
      out.push(this.queuedLine(`q:${q.id}`));
      yield* block(from, `q:${q.id}`);
    }
    if (this.note) out.push({ kind: "note", id: this.note.id, text: this.note.text });
    if (out.length) out.push({ kind: "end", id: "end" });
    return yield* this.spacedPlan(out);
  }

  *putMessageContent(out, item) {
    const query = this.findQuery();
    const cache = !query && this.messageSources ? this.messageLayouts?.rows : null;
    const unfolded = this.unfolded.has(item.id);
    let entry = cache?.get(item);
    if (!entry || entry.unfolded !== unfolded) {
      const rows = yield* this.layoutMessageContent(item, query);
      entry = { rows, unfolded };
      cache?.set(item, entry);
    }
    for (const content of entry.rows) {
      yield;
      // Spacing and grouping are applied to this pass's rows.
      const row = { ...content };
      if (cache) this.messageSources.set(row, content);
      out.push(row);
    }
  }

  *layoutMessageContent(x, query) {
    const out = [];
    if (x.kind === "user") {
      // Rewind goes to a prompt; a /command isn't one.
      const fences=query?[...fencedParts(x.text)]:[];
      const ps = fences.some(p=>p.type==='code'&&!isMermaid(p)&&containsFind(p.code,query))?fences:[...mermaidParts(x.text)];
      if (ps.some(p=>p.type==='code')) {
        yield* prepareDiagrams(ps,x.id,this.diagramSources??new Set(),this.history?.snapshot?.index,query);
        const fold=this.foldOf(x,ps);
        for (const [n,p] of ps.entries()) {
          yield;
          if (fold && !fold.open && n>fold.last) continue;
          const clip=fold&&!fold.open?fold.clips.get(n):undefined;
          if (p.type==='md') {
            if (!p.text.trim()) continue;
            const chunks=clip?[p.text]:messageChunks(p.text,4000,query?literalRanges(p.text,query).ranges:[]);
            for (const [j,text] of chunks.entries()) { yield; out.push({...x,id:n||j?`${x.id}:u${n}-${j}`:x.id,text,from:n||j?undefined:x.from,images:0,clip}); }
          } else out.push(...codeRows(p,x.id,n,clip,'user',query,this.width));
        }
        if(fold)out.push({kind:'fold',id:`fold:${x.id}`,of:x.id,open:fold.open});
        if(x.images>(x.paths?.length??0))out.push({...x,id:`${x.id}:images`,text:'',from:undefined});
      } else {
        const fold=this.foldOf(x,[{type:'md',text:x.text??''}]);
        if(fold&&!fold.open)out.push({...x,clip:fold.clips.get(0)});
        else for(const [n,text] of messageChunks(x.text,4000,query?literalRanges(x.text,query).ranges:[]).entries()){yield;out.push({...x,id:n?`${x.id}:u${n}`:x.id,text});}
        if(fold)out.push({kind:'fold',id:`fold:${x.id}`,of:x.id,open:fold.open});
      }
    } else {
      // The pictures and videos it named in its words (core/chat-view.js mediaIn, as the web app's chat): the
      // pictures under its words as the person's are, each video a line that opens it (the window can't play one).
      const md = mediaIn(x.text, { cwd: this.t?.foreground?.cwd ?? this.t?.cwd ?? null, home: this.machine ? null : home() });
      const ps = md.text || !md.media.length ? parts(md.text || x.text) : [];
      yield* prepareDiagrams(ps,x.id,this.diagramSources??new Set(),this.history?.snapshot?.index,query);
      // A long reply: its first lines (the part where they end cut off there), then Show more.
      const fold = ps.length ? this.foldOf(x, ps) : null;
      const clip = (n) => (fold && !fold.open ? fold.clips.get(n) : undefined);
      if (ps.length === 1 && ps[0].type === "md") out.push({ ...x, ...(clip(0) ? { clip: clip(0) } : {}) });
      else for(const [n,p] of ps.entries()){
        yield;
        if (fold && !fold.open && n > fold.last) continue;
        if (p.type === "md") out.push({ kind: "agent", id: `${x.id}:${n}`, text: p.text, clip: clip(n) });
        else out.push(...codeRows(p,x.id,n,clip(n),'agent',query,this.width));
      }
      if (fold) out.push({ kind: "fold", id: `fold:${x.id}`, of: x.id, open: fold.open });
      const pics = md.media.filter((m) => m.kind === "image").map((m) => m.path);
      // (another machine's pictures aren't here to draw: a line saying how many, as a person's the chat can't show)
      if (pics.length && !this.machine) out.push({ kind: "imgs", id: `i:${x.id}`, paths: pics, left: true });
      else if (pics.length) out.push({ kind: "video", id: `i:${x.id}`, path: null, text: imagesLine(pics.length), pics: true });
      md.media.filter((m) => m.kind === "video").forEach((m, n) => out.push({ kind: "video", id: `v:${x.id}:${n}`, path: m.path, text: m.alt || m.name.replace(/\.[^.]+$/, "") }));
    }
    return out;
  }

  // How a long reply folds, or null when it's short (or holds what Find looks for): { open,
  // clips: part → px its words show, last: the last part shown }. Its parts' heights are
  // estimated from their words.
  foldOf(x, ps) {
    const q = this.findQuery();
    const w = Math.max(240, Math.floor(Math.min(this.width, this.column()) * 0.8)) - 24;
    const est = ps.map((p) => (p.type === "md" ? wrapLines(p.text, w) * LINE_H : p.preview ? 52 + chartHeight(p.drawing,diagramAvailable(this.width,this.column(),x.kind)) : 34 + 16 + (p.error?44:0) + (p.display??p.code).split("\n").length * 19));
    if (est.reduce((a, b) => a + b, 0) <= FOLD_TALL * LINE_H) return null;
    if(q&&(containsFind(x.text,q)||ps.some(p=>p.type==='md'&&markdownRanges(this.projectFind(p.text),q,1).hits.length||p.drawing&&diagramLabelTexts(p.drawing).some(label=>containsFind(label,q)))))return null;
    if (this.unfolded.has(x.id)) return { open: true, clips: new Map(), last: ps.length - 1 };
    const clips = new Map();
    let left = FOLD * LINE_H, last = ps.length - 1;
    for (let n = 0; n < ps.length; n++) {
      if (est[n] < left && n < ps.length - 1) { left -= est[n]; continue; }
      clips.set(n, Math.max(3 * LINE_H, ps[n].type === "md" ? left : left - 34));
      last = n;
      break;
    }
    return { open: false, clips, last };
  }

  // Show more / Show less. Opening grows the reply downward from where it is, and the list
  // stops following the newest, so what is being read stays put; closing one read from far
  // down brings its start back into view.
  toggleFold(row, rows) {
    // Reopening must not reuse an unfinished measurement from before a resize/collapse.
    // Revise only this message: the native Markdown views and hidden measuring boxes
    // get fresh identities without resetting the rest of a long conversation.
    this.historyRevision=(this.historyRevision??0)+1;
    const ids = new Set(rows.filter(r => r.blk === row.of || r.of === row.of || r.bar?.of === row.of || r.id === row.of).map(r => r.id));
    for (const id of ids) {
      const previous = this.rowRevisions?.get(id);
      if (previous) this.rowRevisions.set(id, { ...previous, revision: previous.revision + 1 });
    }
    for (const key of this.heights.keys()) if (ids.has(key.split('|')[0])) { this.heights.delete(key); this.measuredAt.delete(key); }
    this.pinned = false;
    if (!this.unfolded.has(row.of)) { this.unfolded.add(row.of); return; }
    this.unfolded.delete(row.of);
    const i = rows.findIndex((r) => r.blk === row.of && r.kind !== "replyref");
    if (i >= 0 && i <= (this.range?.start ?? 0)) this.scroll.scroll_to_item(i, "top");
  }

  // One even rhythm (DECISIONS, Chat > Spacing). Rows of one block sit as they are; at a
  // block's edges a row drops its outer room (top0 / bot0), and between blocks goes one gap
  // row, so every block is GAP from the next: a message with its band, a run of quiet lines
  // (tools, "Message from …", artifact lines) sitting tight together, a card. A band is always
  // ACT_ROW: BAND_IN of air, then the actions' row at its foot, shown or not.
  *spacedPlan(rows) {
    const quiet = (r) => r.kind === "tools" || r.kind === "brief" || r.kind === "askend" || r.kind === "pilot" || r.kind === "tasknews" || (r.kind === "artifact" && (r.line || r.pending));
    const of = (r) => r.blk ?? (quiet(r) ? "quiet" : r.id);
    // How far a row's words sit inside its edge once its outer room is gone (a reply line's
    // small text sits in an 18 px line; it only ever starts a block).
    const inset = (r, edge) => (quiet(r) ? QUIET_IN[edge] : r.kind === "replyref" ? 5 : 0);
    const out = [];
    for (let i = 0; i < rows.length; i++) {
      yield;
      let r = rows[i];
      const prev = rows[i - 1], next = rows[i + 1];
      const top0 = !prev || of(prev) !== of(r), last = !next || of(next) !== of(r);
      // A message's last row sits flush on its band.
      const bot0 = last || next?.kind === "band";
      if (r.kind === "band") {
        r.bar.box = { top: BAND_IN, h: ACT };
        r.h = ACT_ROW;
      } else if (top0 || bot0) { r.top0 = top0; r.bot0 = bot0; }
      out.push(r);
      if (last && next) {
        const h = Math.max(0, GAP - (r.kind === "band" ? 0 : inset(r, "bottom")) - inset(next, "top"));
        out.push({ kind: "gap", id: `g:${r.id}`, h });
      }
    }
    return out;
  }

  // Who sent a message with hc (<hc from="t7 herd-12-fix-login">): its role or task as people
  // know it ("Reviewer", "HERD-12", "Assistant on vm-ssa"), never its terminal address. An
  // artifact's form says its title; the person's own lines (a kept secret) are "You". A sender
  // outside any terminal (from="<machine>/ppid:123") or one gone goes by the name it signed
  // the message with (text: "From HERD-76: …"), else "Another agent".
  sender(from, text = null) {
    // core/chat-view.js: the web app's chat names senders the same way.
    return senderName(from, text, { find: (a) => this.savedHistory?null:terminals().find((x) => x.address === a), machine:this.machine, taskOf: (a) => this.workerTasks().get(a)?.ref ?? null, here: this.savedHistory?null:coreName(), machineName: this.names().machineName });
  }

  // How another Assistant's machine is named (core/chat-view.js fromName): the person's name for it, as the sidebar's.
  names() {
    if(this.savedHistory)return {machineName:()=>null,here:null};
    return { machineName: (m) => shared("spaces-chat")?.machines?.[m]?.name || null, here: this.machine ?? coreName() };
  }

  // Whose ask a card shows: the CLI's short name ("Claude asks").
  cli() {
    return this.kind === "codex" ? "Codex" : "Claude";
  }

  // The empty box's words: whom it writes to.
  placeholder() {
    if (this.role === "coordinator" || this.role === "feature") return "Message the Assistant";
    if (this.thread && this.taskRef) return `Message ${this.taskRef}`;
    return "Type a message";
  }

  // A user message the person didn't type, in words for its quiet row, else null: the session's
  // first message when the agent was started from a template (a coordinator), as a handoff, or
  // for a task (herdr-task); and any message another agent sent with hc.
  brief(x, i, first = 0) {
    // core/chat-view.js: the web app's chat labels them the same way. first: where the session's
    // first message is (firstUser()).
    return briefLabel(x, i, { first, start: this.start, template: this.t?.template ?? null, task: Boolean(this.t?.labels?.["herdr.task"]), sender: (f, t) => this.sender(f, t), ...this.names() });
  }

  // What a row's height depends on: measured once per key and width.
  key(x) {
    this.rowRevisions ??= new Map();
    const content=x.planning ? JSON.stringify([x.title, x.planning]) : x.findHtml?.html??x.text??x.code??'';
    const previous=this.rowRevisions.get(x.id);
    const offset=/^(?:u[a]?|a|e|q|t|s|art)(\d+)(?:$|:)/.exec(x.blk??x.id);
    const recorded=offset?this.recordVersions?.get(Number(offset[1]))??0:0;
    if(!previous||previous.content!==content||(previous.recorded??0)!==recorded)this.rowRevisions.set(x.id,{content,...(recorded?{recorded}:{}),revision:(previous?.revision??-1)+1,contentRevision:(previous?.contentRevision??-1)+1});
    const revision=this.rowRevisions.get(x.id).revision;
    const q = this.findQuery();
    const found = q && x.find?.hits.length ? `|f:${q}` : "";
    const open = (x.kind === "tools" || x.kind === "brief") && (this.opened.has(x.id)||x.kind==="brief"&&!!x.find?.hits.length);
    const shown = open && x.steps ? x.steps.filter((s) => this.results.get(s.id) != null).length : 0;
    const key = `${x.id}|r${revision}|${x.kind}${x.closed ? `.${x.closed}` : ""}|${open ? `o${x.steps?.length ?? 1}.${shown}` : ""}|${x.text?.length ?? x.code?.length ?? 0}|${x.from ? 1 : 0}${x.failed ? 1 : 0}${x.late ? 1 : 0}${x.waiting ? 1 : 0}${x.images ? 1 : 0}${x.files?.length ?? 0}|${x.paths?.length ?? 0}${x.paths?.every((p) => this.views[p]) ? "v" : ""}|${(x.pills ?? []).map((p) => p.emoji + (p.you ? 1 : 0) + (p.agent ? 1 : 0)).join("")}|${x.bar ? "b" : ""}${x.kind === "artifact" ? `|a${x.version ?? ""}${x.line ? "l" : ""}${x.pending ? "p" : ""}${x.peek ? `k${x.peek.paths.filter((p) => this.views[p]).length}.${x.peek.text.length}` : ""}` : ""}${x.kind === "tasknews" ? `|${x.accept ? "a" : ""}:${x.at ?? 0}` : ""}${x.kind === "cardstrip" ? `|cs${x.sig}${x.first ? "F" : ""}${x.last ? "L" : ""}` : ""}|${x.clip ? `c${x.clip}` : ""}${x.open ? "o" : ""}${x.kind === "day" ? x.text : ""}|${x.top0 ? "T" : ""}${x.bot0 ? "B" : ""}${x.h ?? ""}${found}${x.error?`|err:${x.error}`:""}`;
    const state = this.rowRevisions.get(x.id);
    // The existing keys pass supplies a cheap change counter. Fresh rows/spaced
    // arrays and Conversation rebuilds alone must not restart deferred progress.
    const openNow = this.opened.has(x.id), unfoldNow = this.unfolded.has(x.blk ?? x.id);
    if (!this.linkMarkdownWork?.index?.has(x.id) || state.key !== key || state.who !== !!x.who || state.open !== openNow || state.unfold !== unfoldNow) this.linkRowsRevision = (this.linkRowsRevision ?? 0) + 1;
    state.key = key; state.who = !!x.who; state.open = openNow; state.unfold = unfoldNow; state.drawRevision = revision;
    return key;
  }

  // A row's height before it is measured: bands and gaps are as tall as spaced() made them.
  guess(x) {
    return x.kind === "band" || x.kind === "gap" ? x.h : this.guessBare(x);
  }

  guessBare(x) {
    const w = Math.min(this.width, this.column()) - 36;
    const lines = (text, width) => String(text ?? "").split("\n").reduce((n, l) => n + Math.max(1, Math.ceil((l.length * 7) / Math.max(120, width))), 0);
    switch (x.kind) {
      case "end": return 10;
      case "top": case "loading": case "note": return 36;
      case "brief": return (this.opened.has(x.id)||!!x.find?.hits.length) ? (x.who ? 46 + lines(x.text, w - 50) * 20 : 32 + lines(x.text, w) * 19) : 20;
      case "replyref": return 22;
      case "chips": return 30;
      case "imgs": return this.fitThumbs(x.paths).h + 8;
      case "video": return 24;
      case "codehead": return 34;
      case "code": return 16 + (x.error?44:0) + (x.clip ?? lines(x.display??x.code,w-24) * 19);
      case "diagram": return 18 + (x.bot0?0:6) + chartHeight(x.drawing,diagramAvailable(this.width,this.column(),x.side));
      case "fold": case "queued": return 26;
      case "day": return 18;
      case "user": case "pending": return 30 + (x.clip??lines(x.text, w * 0.8 - 24) * 20) + (x.from ? 17 : 0) + ((x.images || x.files?.length) ? 20 : 0);
      case "agent": return 30 + (x.clip ?? lines(x.text, w * 0.8 - 24) * 21);
      case "tools": return this.opened.has(x.id) ? 26 + x.steps.length * 19 : 20;
      case "artifact": return x.pending || x.line ? 20 : 62 + (x.peek?.paths?.some((p) => this.views[p]) ? fitThumbs(x.peek.paths.filter((p) => this.views[p]).map((p) => this.views[p]), PEEK_W - 22).h + 8 : 0) + (x.peek?.text ? 8 + Math.ceil((x.peek.text.length * 7) / (PEEK_W - 22)) * 18 : 0);
      case "tasknews": return x.planning ? 42 : 34;
      case "cardstrip": {
        const s = x.s, edge = (x.first ? 10 : s.gap ?? 8) + (x.last ? 10 : 0);
        const fixed = permissionHeight(s);
        if (fixed !== null) return edge + fixed + (x.first ? 1 : 0) + (x.last ? 1 : 0);
        const h = s.kind === "title" || s.kind === "text" ? 18 * lines(s.text, w)
          : s.kind === "detail" ? 12 + 16 * Math.min(s.clip ? 11 : Infinity, s.lines?.length ?? 1)
          : { head: 18, controls: s.ctls?.some(c => c.size === "lg") ? 32 : 24, option: (s.tall ? 34 : 32) + (s.desc ? 16 : 0), review: 31, input: 32 }[s.kind] ?? 24;
        return edge + h;
      }
      default: return 60;
    }
  }

  // One row of the conversation. Rows are drawn inside the list's layout: no handlers here,
  // Clicks come through the list's on_item_click. Only the band row paints
  // message actions, at the same position the list uses for their hit targets.
  // Never paint a second copy below the content's intrinsic height: that height
  // can differ from the virtual row's reserved height while Markdown settles.
  // The list tracks the hovered message by block id, including its content rows.
  row(x, t, pre = "") {
    if (x.kind !== "band") return this.rowBare(x, t, pre);
    const keep = this.keepIcons === x.bar?.of || this.hoverBand === x.bar?.of;
    // The band row: its pills always; the rest while the pointer is on it.
    const box = x.bar?.box ?? { top: 0, h: ACT_ROW };
    return div().relative().w_full().h(x.h)
      .child(this.bar(x.bar, t, x.h - box.top - box.h, false))
      .child(div().absolute().inset_0().opacity(keep ? 1 : 0).hover((s) => s.opacity(1)).child(this.bar(x.bar, t, x.h - box.top - box.h, true)));
  }

  // A band's parts at barLayout()'s places: the hover ones (time, icons, the smiley) or the
  // pills, each drawn in its own layer, so the pills stay while the rest fades in and out.
  bar(bar, t, bottom, hover) {
    const done = this.copied === bar.id;
    const icon = (a) => div().id(`${bar.id}:${a}`).size(ACT).flex().items_center().justify_center().rounded(5).cursor_pointer()
      .accessibility_label(a === "feature" ? "Create feature from this reply" : a === "discard" ? "Discard mistaken turn…" : a)
      .text_color(done && a === "copy" ? t.foreground : t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .focus((s) => s.bg(t.hover).text_color(t.foreground))
      .active((s) => s.bg(t.hover).text_color(t.foreground).opacity(0.8))
      .child(svg(`mods/chat/${done && a === "copy" ? "check" : ICONS[a]}.svg`).size(14));
    const pill = (p) => h_flex().w(PILL).h(PILL_H).gap(4).items_center().justify_center().rounded(PILL_H / 2).border_1().cursor_pointer()
      .when(p.you, (el) => el.bg(t.accent + "26").border_color(t.accent))
      .when(!p.you, (el) => el.border_color(t.border).hover((s) => s.bg(t.hover)))
      .child(div().text_size(13).child(p.emoji))
      .child(div().text_size(11.5).font_medium().text_color(p.you ? t.foreground : t.muted).child(String((p.you ? 1 : 0) + (p.agent ? 1 : 0))));
    const { parts } = this.barLayout(bar);
    return div().absolute().left(0).right(0).bottom(bottom).h(bar.box?.h ?? ACT_ROW)
      .children(parts.filter((p) => Boolean(p.hover) === hover).map((p) => div().absolute().top(0).bottom(0).left(p.x).w(p.w).flex().items_center()
        .when(bar.side === "user" && p.what === "time", (el) => el.justify_end())
        .child(p.what === "time" ? div().pr(bar.side === "user" ? 4 : 0).pl(bar.side === "user" ? 0 : 4).text_size(11.5).text_color(t.dim).child(p.text)
          : p.pill ? pill(p.pill) : icon(p.what))));
  }

  // Presentation inputs can change before the next draw. Conversation objects are
  // only a callback validity guard: rebuild() replaces them during ordinary loads.
  linkedMarkdownStamp() {
    // Progress/status changes update cards/news, not the text of task links.
    // These signatures are calculated by the loaders, never by a paint pass.
    return [this.measureGen,this.width,this.column(),zoomOf(),this.findQuery(),this.pickKey()??this.areaKey(),this.reach,
      this.taskMentionStamp??this.tasks,this.spaceTaskMentionStamp??this.spaceTasks];
  }

  linkedMarkdownInputs() {
    return [this.conv,this.pending,this.pending?.length,this.replied];
  }

  linkedMarkdownCurrent(work,entry=null,token=entry?.token) {
    const same=(a,b)=>a?.length===b.length&&b.every((v,i)=>v===a[i]);
    const row=entry&&work.index?.get(entry.id);
    return !work.closed&&same(work.stamp,this.linkedMarkdownStamp())&&same(work.inputs,this.linkedMarkdownInputs())&&(!entry||
      row&&work.rows.get(entry.id)===entry&&entry.epoch===work.epoch&&entry.token===token&&entry.presentation===work.presentation&&
      entry.revision===(this.rowRevisions?.get(entry.id)?.revision??0)&&entry.kind===row.kind&&entry.clip===row.clip&&entry.who===!!row.who&&
      entry.open===this.opened.has(entry.id)&&entry.unfold===this.unfolded.has(row.blk??entry.id));
  }

  retireLinkedMarkdown(work,entry) {
    // Detach in constant work, including rows with many children. Empty/quiet
    // rows allocate nothing; individual handles are released by the drain.
    if(!entry.views?.size)return;
    work.retired.add(entry.views);entry.views=null;
  }

  drainLinkedMarkdown(work,limit) {
    let visits=0;
    while(visits<limit&&(work.retired.size||work.discarded.size)){
      visits++;
      if(work.retired.size){
        const views=work.retired.values().next().value;
        const next=views.entries().next();
        if(next.done){work.retired.delete(views);continue;}
        views.delete(next.value[0]);next.value[1].view.release();
        if(!views.size)work.retired.delete(views);
      }else{
        const rows=work.discarded.values().next().value;
        const next=rows.entries().next();
        if(next.done){work.discarded.delete(rows);continue;}
        rows.delete(next.value[0]);this.retireLinkedMarkdown(work,next.value[1]);
        if(!rows.size)work.discarded.delete(rows);
      }
    }
    return visits;
  }

  clearLinkedMarkdown(closed=false,cx=null) {
    const work=this.linkMarkdownWork;
    if(!work)return;
    work.epoch++;
    if(work.rows.size)work.discarded.add(work.rows);
    work.rows=new Map();work.pending=new Set();work.cursor=null;work.index=null;
    work.stamp=null;work.inputs=null;work.request++;work.pass=work.request;
    if(closed){
      work.closed=true;work.task?.cancel();work.task=null;work.scheduled=false;
      work.theme=null;
      // close gets an AsyncContext and awaits this drain within the host's close
      // lifetime. Never leave cleanup on a timer owned by an already closed view.
      return this.disposeLinkedMarkdown(work,cx??work.cx);
    }
    if(work.cx)this.scheduleLinkedMarkdown(work.cx);
  }

  async disposeLinkedMarkdown(work,cx) {
    while(work.retired.size||work.discarded.size){
      this.drainLinkedMarkdown(work,32);
      if(work.retired.size||work.discarded.size)await cx.sleep(0);
    }
    work.cx=null;
  }

  prepareLinkedMarkdown(rows,t,cx,index) {
    // draw supplies its index in the existing keys pass. No row reconciliation,
    // retained-record sweep or child retirement belongs to the render call.
    const work=this.linkMarkdownWork??= {epoch:0,rows:new Map(),pending:new Set(),retired:new Set(),discarded:new Set(),request:0,pass:0,presentation:0};
    if(work.closed)return;
    // On the first revealed draw history still shows its retained snapshot.
    // Resume expensive linked-child work only after the latest history commits.
    if(work.paused&&this.history?.busy){
      if(work.retired.size||work.discarded.size)this.scheduleLinkedMarkdown(cx);
      return;
    }
    const stamp=this.linkedMarkdownStamp(),changed=!work.stamp||stamp.some((v,i)=>v!==work.stamp[i]);
    const revision=this.linkRowsRevision??0;
    if(changed||revision!==work.revision||index.size!==work.index?.size)work.request++;
    if(changed)work.presentation++;
    work.revision=revision;work.stamp=stamp;work.inputs=this.linkedMarkdownInputs();work.theme=t;work.index=index;
    this.scheduleLinkedMarkdown(cx);
  }

  reconcileLinkedMarkdown(work,limit) {
    let visits=0;
    if(!work.cursor&&work.pass!==work.request)work.cursor={rows:work.index.values(),request:work.request};
    const cursor=work.cursor;
    if(!cursor)return visits;
    // Finish the current cursor even if streaming supplied another snapshot.
    // Resolve each ID against the latest index; paint-only redraws queue nothing.
    while(visits<limit){
      visits++;
      if(!cursor.sweep){
        const next=cursor.rows.next();
        if(next.done){cursor.sweep=work.rows.entries();cursor.left=work.rows.size;continue;}
        const row=work.index.get(next.value.id);
        if(!row)continue;
        const state=this.rowRevisions?.get(row.id);
        if(!state||state.drawRevision!==state.revision)continue;
        const {revision,contentRevision,open,unfold,who}=state;
        let entry=work.rows.get(row.id);
        if(!entry){entry={id:row.id,epoch:work.epoch,token:0,views:null,linked:null};work.rows.set(row.id,entry);}
        const textChanged=entry.contentRevision!==contentRevision;
        const dirty=entry.presentation!==work.presentation||textChanged||entry.revision!==revision||entry.kind!==row.kind||entry.clip!==row.clip||entry.open!==open||entry.unfold!==unfold||entry.who!==who;
        entry.row=row;
        if(!dirty)continue;
        Object.assign(entry,{revision,contentRevision,kind:row.kind,clip:row.clip,open,unfold,who,presentation:work.presentation,ready:false,token:entry.token+1});
        if(textChanged){entry.scan=null;entry.linked=null;}
        if(['user','pending','agent','brief','ask'].includes(row.kind)&&(row.kind!=='brief'||open||!!row.find?.hits.length))work.pending.add(entry);
        else {work.pending.delete(entry);this.retireLinkedMarkdown(work,entry);}
      }else{
        const next=cursor.sweep.next();
        if(next.done||cursor.left--<=0){work.pass=cursor.request;work.cursor=null;break;}
        const [id,entry]=next.value;
        if(!work.index.has(id)){this.retireLinkedMarkdown(work,entry);work.pending.delete(entry);work.rows.delete(id);}
      }
    }
    return visits;
  }

  scheduleLinkedMarkdown(cx) {
    const work=this.linkMarkdownWork;
    if(work.closed||work.scheduled||!work.pending.size&&!work.retired.size&&!work.discarded.size&&!work.cursor&&work.pass===work.request)return;
    work.scheduled=true;
    work.task=cx.timer.after(0,cx=>{
      work.scheduled=false;work.task=null;
      if(work.closed)return;
      work.cx=cx;
      inRender(()=>this.stepLinkedMarkdown(cx));
    });
  }

  stepLinkedMarkdown(cx) {
    const work=this.linkMarkdownWork;
    // Each callback shares one metadata/cleanup budget and one detector budget.
    // Reserve time for each queue so streaming and mass removal cannot starve it.
    let visits=this.drainLinkedMarkdown(work,8),chars=0,collectedRows=0,changed=false,paused=false;
    const absent=this.presentationAbsent();
    if(absent||this.history?.busy){
      // Only cleanup continues while absent or while a successor prepares.
      // Keep handles; the commit redraw resumes against the latest index.
      if(absent&&!work.paused){work.paused=true;work.cursor=null;cx.notify();}
      if(work.retired.size||work.discarded.size)this.scheduleLinkedMarkdown(cx);
      return;
    }
    work.paused=false;
    if(!this.linkedMarkdownCurrent(work)){
      if(!work.closed)cx.notify();
      if(work.retired.size||work.discarded.size)this.scheduleLinkedMarkdown(cx);
      return;
    }
    visits+=this.reconcileLinkedMarkdown(work,8);
    while(work.pending.size&&visits<32&&chars<4096&&collectedRows<1){
      const entry=work.pending.values().next().value;work.pending.delete(entry);visits++;
      const token=entry.token;
      if(!this.linkedMarkdownCurrent(work,entry,token)){
        // A changed/removed row is handled by the reconciliation cursor. Do not
        // let an obsolete head entry block stable rows behind it.
        continue;
      }
      if(entry.linked===null){
        if((entry.row.findHtml?.html??entry.row.find?.projection?.html)?.includes("<a href="))entry.linked=true;
        entry.scan??=chatLinkScan(entry.row.text);
        if(entry.linked===null){chars+=scanChatLink(entry.scan,4096-chars);entry.linked=entry.scan.result;}
      }
      if(entry.linked===null){work.pending.add(entry);continue;}
      if(!entry.linked){
        changed ||= !!entry.views?.size;
        this.retireLinkedMarkdown(work,entry);entry.ready=true;entry.scan=null;
        continue;
      }
      const collected=new Map();
      if(entry.linked){
        collectedRows++;
        this.collectMarkdown=collected;
        try{this.rowBare(entry.row,work.theme,`v${this.measureGen}-${entry.revision}-`);}finally{this.collectMarkdown=null;}
      }
      if(!this.linkedMarkdownCurrent(work,entry,token)){
        if(work.rows.get(entry.id)===entry)work.pending.add(entry);
        if(!work.closed)cx.notify();
        paused=true;break;
      }
      const views=new Map(),previous=entry.views,created=new Map();
      for(const [id,p] of collected){
        const old=previous?.get(id);
        const view=old&&old.epoch===work.epoch&&old.text===p.text&&old.format===p.format&&old.key===p.key?old.view:cx.new(LinkedMarkdown,p);
        if(view!==old?.view)created.set(id,{view});
        views.set(id,{...p,view,epoch:work.epoch,token});
      }
      if(!this.linkedMarkdownCurrent(work,entry,token)){
        if(work.closed)for(const p of created.values())p.view.release();else if(created.size)work.retired.add(created);
        if(work.rows.get(entry.id)===entry)work.pending.add(entry);
        if(!work.closed)cx.notify();
        paused=true;break;
      }
      // rowBare emits at most one Markdown child per row. Remove reused handles
      // from the old map, then retire the rest without walking it here.
      for(const [id,p] of views)if(p.view===previous?.get(id)?.view)previous.delete(id);
      changed ||= !!entry.views?.size||views.size>0;
      this.retireLinkedMarkdown(work,entry);
      entry.views=views.size?views:null;entry.ready=true;entry.scan=null;
    }
    if(changed&&!work.closed)cx.notify();
    if(!paused||work.retired.size||work.discarded.size)this.scheduleLinkedMarkdown(cx);
  }

  linkedMarkdownView(row,id,text,format="markdown") {
    const work=this.linkMarkdownWork,entry=work?.rows.get(row.id),kept=entry?.views?.get(id);
    if(work?.paused&&this.history?.busy)return null;
    return entry?.ready&&kept?.epoch===work.epoch&&kept.token===entry.token&&kept.id===id&&
      kept.text===text&&kept.format===format&&kept.key===(this.pickKey()??this.areaKey())&&this.linkedMarkdownCurrent(work,entry)?kept.view:null;
  }

  rowBare(x, t, pre = "") {
    const f=this.findFor(x);
    const colors=this.findColors(t),active=f&&this.findActive(x,f);
    const plainHtml=(text,hits)=>findSpans(text,hits).map(sp=>sp.match?`<mark color="${sp.match===active?colors.active:colors.match}">${escapeHtml(sp.text)}</mark>`:escapeHtml(sp.text)).join('');
    const plainChild=(text,id)=>f&&!f.projection&&!f.source&&f.hits[0]?.text&&String(text).startsWith(f.hits[0].text)
      ?TextView.html(`${pre}find-plain-${id}`,`<span>${plainHtml(String(text),f.hits)}</span>`).scrollable(false).selectable(true):text;
    const sourceContext=()=>{
      const hit=active??f.hits[0], context=findContext(hit.text,hit,32);
      return div().mt(4).p(4).h(52).overflow_hidden().rounded(5).border_1().border_color(t.border).text_size(11.5).text_color(t.foreground)
        .child(div().text_color(t.dim).child(f.source?"Source match":"Match in formatted text"))
        .child(TextView.html(`${pre}source-match-${x.id}`,`<span>${escapeHtml(context.before)}<mark color="${hit===active?colors.active:colors.match}">${escapeHtml(context.match.slice(0,160))}</mark>${escapeHtml(context.after)}</span>`).scrollable(false).selectable(true));
    };
    const markdown=(id,text)=>{
      const html=f?.projection&&!f.projection.limited?markedHtml(f.projection,f.hits,this.findColors(t),this.findActive(x,f)):x.findHtml?.html??null;
      const format=html?'html':'markdown', content=html??text;
      if(this.collectMarkdown){this.collectMarkdown.set(id,{id,text:content,format,key:this.pickKey()??this.areaKey()});return div();}
      const kept=this.linkedMarkdownView(x,id,content,format);
      const view=kept?div().flex_none().child(kept):TextView[format](id,content).scrollable(false).selectable(true).flex_none();
      return (f?.source||f?.contextOnly)&&!this.collectMarkdown?v_flex().child(view).child(sourceContext()):view;
    };
    // A readable column, centered when the pane is wide.
    // At a block's edge a row drops its outer room there: spaced() puts the gap between blocks.
    const col = (el, px = 18, py = 6) => h_flex().w_full().justify_center()
      .child(div().w_full().max_w(this.column() + 2 * px).px(px).pt(x.top0 ? 0 : py).pb(x.bot0 ? 0 : py).child(el));
    const pad = (el) => col(el, 18, 7);
    // The person's words on the right in an accent tint; the agent's on the left, quieter.
    const most = Math.max(240, Math.floor(Math.min(this.width, this.column()) * 0.8));
    const bubble = (text, faded) => h_flex().w_full().justify_end().child(
      // An accent tint under the normal text color: readable in light and dark themes (the
      // accent's own text color on the full accent was too faint on light accents).
      div().max_w(most).flex_none().px(12).py(8).rounded(12).bg(t.accent + "33").border_1().border_color(t.accent + "4d")
        .text_color(t.foreground).when(faded, (el) => el.opacity(0.55))
        .child(x.clip?this.clipped(t.accent+"33",x.clip,markdown(`${pre}chat-md-${x.id}`,typed(this.mentionsIn(shownLines(text,x.clip,most-24)))||" ").flex_none())
          :markdown(`${pre}chat-md-${x.id}`, typed(this.mentionsIn(text)) || " ").flex_none()));
    const theirs = (text) => h_flex().w_full().justify_start().child(
      div().max_w(most).flex_none().px(12).py(8).rounded(12).bg(t.raised).text_color(t.foreground)
        // Folded: only the lines that show (shownLines()), as their own view
        .child(x.clip ? this.clipped(t.raised, x.clip, markdown(`${pre}chat-md-fold-${x.id}`, this.mentionsIn(shownLines(text, x.clip, most - 24)) || " ").flex_none())
          : markdown(`${pre}chat-md-${x.id}`, this.mentionsIn(text) || " ").flex_none()));
    const fileLine = (label) => h_flex().gap(5).items_center().text_size(12).text_color(t.dim)
      .child(svg("mods/chat/paperclip.svg").size(12).flex_none()).child(div().truncate().child(label));
    switch (x.kind) {
      case "end":
        return div().w_full().h(10);
      case "gap":
        return div().w_full().h(x.h);
      case "top":
        return pad(div().w_full().text_center().text_size(12).text_color(t.dim).child(WORDS.top));
      case "loading":
        return pad(div().w_full().text_center().text_size(12).text_color(t.dim).child(WORDS.loading));
      case "note":
        return pad(div().w_full().text_center().text_size(12).text_color(t.muted).child(x.text));
      case "user":
        return pad(v_flex().w_full().items_end().gap(3)
          .when(Boolean(x.from), (el) => el.child(div().text_size(12).text_color(t.dim).child(`From ${this.sender(x.from, x.text)}`)))
          .when(Boolean(x.text), (el) => el.child(bubble(x.text, false)))
          .when(x.images > (x.paths?.length ?? 0), (el) => el.child(fileLine(imagesLine(x.images)))));
      case "pending":
        return pad(v_flex().w_full().items_end().gap(3)
          .when(Boolean(x.text), (el) => el.child(bubble(x.text, !x.delivered || Boolean(x.failed))))
          .when(x.files?.length > 0, (el) => el.child(fileLine(x.files.join(", "))))
          .when(Boolean(x.failed), (el) => el.child(div().text_size(12).text_color(t.blocked).cursor_pointer().child(notSent(x.failed))))
          .when(!x.failed && x.late, (el) => el.child(div().text_size(12).text_color(t.dim).child(WORDS.late)))
          .when(!x.failed && Boolean(x.waiting), (el) => el.child(div().text_size(12).text_color(t.dim).child(x.waiting))));
      case "replyref":
        // The message this one answers, in one dim line above it.
        return col(h_flex().w_full().h(18).justify_end().child(h_flex().max_w(Math.floor(Math.min(this.width, this.column()) * 0.6)).gap(5).items_center()
          .cursor_pointer().text_size(11.5).text_color(t.dim).hover((s) => s.text_color(t.muted))
          .child(svg("mods/chat/reply.svg").size(12).flex_none())
          .child(div().min_w(0).truncate().child(x.to))), 18, 2);
      case "chips":
        return col(h_flex().w_full().h(24).gap(TASK_GAP).justify_end().children(x.tasks.map((k) => h_flex().w(TASK).h(22).flex_none().px(8).gap(6)
          .items_center().rounded(11).cursor_pointer().bg(t.accent + "26").border_1().border_color(t.accent + "4d").text_size(11.5)
          .hover((s) => s.bg(t.accent + "40"))
          .child(div().flex_none().font_medium().text_color(t.foreground).child(k.ref ?? `#${k.id}`))
          .child(div().min_w(0).truncate().text_color(t.muted).child(k.title)))), 18, 3);
      case "brief": {
        const open = this.opened.has(x.id)||!!f;
        // Agent to agent, as a group chat (SHEP-12, SHEP-27): a message another agent sent ("Assistant on Mac mini ·
        // Home") or this one sent another ("Assistant → SHEP-4"). One quiet row like a news line: a speech bubble in the
        // accent, who (→ whom) a step stronger, its first words, its time; open, the sender's initial in place of the
        // icon and the whole message as a speech bubble from it, closed again from the same line.
        if (x.who) {
          const avatar = div().size(20).flex_none().rounded(10).flex().items_center().justify_center().text_size(10).font_semibold()
            .bg(x.to ? t.foreground + "1a" : t.accent + "2e").text_color(x.to ? t.muted : t.accent).child(initialOf(x.who));
          return col(v_flex().w_full().px(6).py(QUIET_PY).rounded(7).cursor_pointer().hover((s) => s.bg(t.hover))
            .child(h_flex().h(20).gap(6).items_center().text_size(12).text_color(t.muted)
              .child(open ? avatar : svg("mods/chat/message.svg").size(14).flex_none().text_color(t.accent))
              .child(div().flex_none().font_medium().text_color(t.foreground).child(x.who))
              .when(Boolean(x.to), (el) => el.child(svg("mods/chat/arrow-right.svg").size(12).flex_none().text_color(t.dim))
                .child(div().flex_none().font_medium().text_color(t.foreground).child(x.to)))
              .child(div().flex_1().min_w(0).truncate().child(open ? "" : String(x.text ?? "").split("\n").find((l) => l.trim()) ?? ""))
              .when(x.at > 1e12, (el) => el.child(div().flex_none().text_color(t.dim).child(clock(x.at)))))
            .when(open, (el) => el.child(h_flex().w_full().pl(26).pt(6).pb(2).child(div().max_w(most).px(12).py(8).rounded(12).bg(t.raised)
              .text_size(13).text_color(t.foreground).child(markdown(`${pre}chat-brief-${x.id}`, x.text || " "))))), 12, 0);
        }
        return col(v_flex().w_full().px(6).py(QUIET_PY).rounded(7).cursor_pointer().hover((s) => s.bg(t.hover))
          .child(h_flex().gap(6).items_center().text_size(12).text_color(t.dim)
            .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none())
            .child(div().flex_none().text_color(t.muted).child(x.label))
            .when(!open && !x.bare, (el) => el.child(div().flex_1().min_w(0).truncate().child(String(x.text ?? "").split("\n").find((l) => l.trim()) ?? ""))))
          .when(open, (el) => el.child(div().pl(18).pt(6).text_size(12.5).text_color(t.muted)
            .child(markdown(`${pre}chat-brief-${x.id}`, literal(x.text) || " ")))), 12, 0);
      }
      case "video":
        // A video the agent showed: the window can't play one, so a line that opens it in the system's player (clickRow)
        return col(h_flex().w_full().py(QUIET_PY).gap(6).items_center().text_size(12.5).text_color(t.muted).rounded(8).cursor_pointer()
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .child(svg(x.pics ? "mods/chat/paperclip.svg" : "mods/chat/play.svg").size(12).flex_none())
          .child(div().min_w(0).truncate().child(plainChild(x.pics ? x.text : videoLine(x.text),x.id))), 18, 2);
      case "imgs":
        return col(v_flex().w_full().gap(3)
          .child(h_flex().w_full().gap(THUMB_GAP).items_start().when(!x.left, (el) => el.justify_end()).when(Boolean(x.left), (el) => el.justify_start()).when(Boolean(x.faded), (el) => el.opacity(0.55))
            .children(this.fitThumbs(x.paths).boxes.map((b) => this.shot(t, b).cursor_pointer())))
          .when(!!f?.imageNames,el=>el.children(x.paths.flatMap((path,part)=>{
            const hits=f.hits.filter(h=>h.part===part);return hits.length?[TextView.html(`${pre}find-file-${x.id}-${part}`,`<span>${plainHtml(String(path).split('/').pop(),hits)}</span>`).scrollable(false).selectable(true)]:[];
          }))),18,4);
      case "agent":
        return pad(theirs(x.text));
      case "codehead": {
        const done = this.copied === x.id;
        const color = x.side==='user'?t.accent+'4d':t.border;
        const bar = h_flex().w_full().h(28).pl(12).pr(4).items_center().rounded_t(8).bg(t.surface).border_1().border_b(0).border_color(color)
          .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(x.lang || "code"));
        if(x.diagram) bar.child(div().w(DIAGRAM_SOURCE_W).h(22).flex_none().flex().items_center().justify_center()
          .rounded(6).cursor_pointer().text_size(12).text_color(t.muted).hover(st=>st.bg(t.hover).text_color(t.foreground))
          .child(x.findSource?"Search source":x.source?FLOW_WORDS.preview:FLOW_WORDS.source));
        bar.child(h_flex().when(x.diagram,el=>el.w(DIAGRAM_COPY_W).justify_center()).h(22).px(6).gap(5).items_center().rounded(6).cursor_pointer().text_size(12).text_color(done ? t.foreground : t.dim)
            .hover((st) => st.bg(t.hover).text_color(t.foreground))
            .child(svg(`mods/chat/${done ? "check" : "copy"}.svg`).size(12).flex_none()).child(done ? "Copied" : "Copy"));
        return col(x.side==='user'?h_flex().w_full().justify_end().child(div().w_full().max_w(most).child(bar)):bar,18,0).pt(x.top0?0:6);
      }
      case "diagram": {
        const view=div().w_full().px(12).py(8).rounded_b(8).bg(t.surface).border_1().border_color(x.side==='user'?t.accent+'4d':t.border)
           .child(nativeFlowchart(x.drawing,diagramAvailable(this.width,this.column(),x.side),t,`${pre}flow-${x.id}`,pre.startsWith('m')||!!this.collectMarkdown))
          .when(!!f?.labels,el=>el.child(v_flex().pt(4).gap(3).text_size(12).text_color(t.foreground)
            .child(div().text_size(11).text_color(t.dim).child("Matching diagram labels"))
            .children(diagramLabelTexts(x.drawing).flatMap((label,part)=>{const hits=f.hits.filter(h=>h.part===part);return hits.length?[TextView.html(`${pre}label-${x.id}-${part}`,`<span>${plainHtml(label,hits)}</span>`).scrollable(false).selectable(true)]:[];}))));
        return col(x.side==='user'?h_flex().w_full().justify_end().child(div().w_full().max_w(most).child(view)):view,18,0).pb(x.bot0?0:6);
      }
      case "code": {
        // folded, only the lines that show and one under the fade (as shownLines())
        const all = (x.display??x.code).split("\n");
        if(x.findChunk&&all.at(-1)==="")all.pop();
        let offset=0;
        const colors=this.findColors(t),active=f&&this.findActive(x,f);
        const lines = v_flex().w_full().flex_none().children((x.clip ? all.slice(0, Math.ceil(x.clip / 19) + 1) : all).map(l=>{
          const start=offset;offset+=l.length+1;
          if(!f||!l)return div().min_h(19).child(l||" ");
          const spans=findSpans(l,f.hits,start);
          return h_flex().flex_wrap().min_h(19).children(spans.map(sp=>div().when(!!sp.match,el=>el.text_bg(sp.match===active?colors.active:colors.match)).child(sp.text)));
        }));
        const view=div().w_full().px(12).py(8).rounded_b(8).bg(t.surface).border_1().border_color(x.side==='user'?t.accent+'4d':t.border).overflow_hidden()
          .when(Boolean(x.error),el=>el.child(div().pb(8).text_size(12).text_color(t.muted).child(x.error)))
          .child(div().w_full().font_family(settings().font_family ?? "JetBrains Mono").text_size(12.5).text_color(t.foreground)
            .child(x.clip ? this.clipped(t.surface, x.clip, lines) : lines));
        return col(x.side==='user'?h_flex().w_full().justify_end().child(div().w_full().max_w(most).child(view)):view,18,0).pb(x.bot0?0:6);
      }
      case "queued":
        // In Claude Code's own queue (#662): "Queued · it reads it at its next step", and Send now (clickRow()):
        // its Ctrl+Enter takes it at once, mid-turn. Sending… while it presses; why not, if it couldn't.
        return col(h_flex().w_full().h(22).justify_end().gap(4).items_center().text_size(12).text_color(t.dim)
          .child(div().min_w(0).truncate().child(WORDS.inQueue))
          .when(this.kind === "claude", (el) => el.child("·").child(this.steering
            ? div().flex_none().child(this.steering === true ? "Sending…" : this.steering)
            : div().flex_none().cursor_pointer().font_medium().text_color(t.muted).hover((st) => st.text_color(t.foreground)).child(WORDS.sendNow))), 18, 2);
      case "fold":
        // Show more / Show less, under the reply's bubble, in line with its words (clickRow()).
        return col(h_flex().w_full().h(22).pl(12).child(h_flex().h(22).gap(4).items_center().cursor_pointer()
          .text_size(12.5).font_medium().text_color(t.muted).hover((s) => s.text_color(t.foreground))
          .child(x.open ? WORDS.showLess : WORDS.showMore)
          .child(svg(`mods/chat/chevron-${x.open ? "up" : "down"}.svg`).size(14).flex_none())), 18, 2);
      case "day":
        return col(div().w_full().text_center().text_size(12).font_medium().text_color(t.dim).child(x.text), 18, 0);
      case "cardstrip":
        // One strip of a card waiting on the person (strips.js): its presses come through
        // clickRow(), by where they were.
        return col(strips.strip(t, x.s, x.first, x.last, pre), COLUMN_PAD, 0);
      case "pilot":
        // An Autopilot wake: why it woke and, once it shows, how it went; quiet, as a closed ask.
        return col(h_flex().w_full().py(QUIET_PY).gap(6).items_center().text_size(12).text_color(t.dim)
          .child(svg("mods/chat/rocket.svg").size(12).flex_none())
          .child(div().min_w(0).truncate().child(plainChild(x.text,x.id))), 18, 0);
      case "askend":
        // A closed ask: what it asked and how it went, quiet (the card itself is gone).
        return col(h_flex().w_full().py(QUIET_PY).gap(6).items_center().text_size(12).text_color(t.dim)
          .child(svg("mods/chat/check.svg").size(12).flex_none())
          .child(div().min_w(0).truncate().child(plainChild(x.text,x.id))), 18, 0);
      case "artifact": {
        const icon = (n) => svg("mods/artifacts/artifacts.svg").size(n).flex_none();
        const document = this.role === "feature" ? this.historyTaskInputs().planProofs.get(x.art) : null;
        // A "Published" line opens its artifact (clickRow): the pointer and a hover say so.
        if (x.pending || x.line) return col(h_flex().w_full().py(QUIET_PY).gap(6).items_center().text_size(12).text_color(t.dim).child(icon(12))
          .when(Boolean(x.art) && !x.pending, (el) => el.rounded(8).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.muted)))
          .child(div().min_w(0).truncate().child(x.pending ? WORDS.publishing : published(x.title, x.v))), 18, 0);
        // The whole card opens it over this chat (rows take no handlers; clickRow): its title, "Artifact · v3" and Open,
        // then its key pictures and first lines (core/recipe.js preview, as the web app's card).
        const peek = x.peek;
        const head = h_flex().w_full().gap(10).items_center()
          .child(div().size(32).flex_none().flex().items_center().justify_center().rounded(8).bg(t.raised).text_color(t.muted).child(icon(16)))
          .child(v_flex().flex_1().min_w(0).gap(1)
            .child(div().font_medium().text_color(t.foreground).truncate().child(document ? `${document} · Supporting evidence` : plainChild(x.title,x.id)))
            .child(div().text_size(12).text_color(t.dim).child(artifactLine(x.version))))
          .child(h_flex().h(28).px(10).flex_none().items_center().rounded(7).border_1().border_color(t.input).bg(t.background)
            .text_size(12.5).font_medium().text_color(t.foreground).child("Open"));
        const shots = peek?.paths?.filter((p) => this.views[p]) ?? [];
        return pad(v_flex().w_full().max_w(PEEK_W).gap(8).px(10).py(8).rounded(10).cursor_pointer()
          .bg(t.surface).border_1().border_color(t.border).hover((s) => s.bg(t.hover))
          .child(head)
          .when(shots.length > 0, (el) => el.child(h_flex().w_full().gap(THUMB_GAP).items_start()
            .children(fitThumbs(shots.map((p) => this.views[p]), PEEK_W - 22).boxes.map((b, i) => this.shot(t, { ...b, path: shots[i] })))))
          .when(Boolean(peek?.text), (el) => el.child(div().w_full().text_size(12.5).text_color(t.muted).child(peek.text))));
      }
      case "tasknews": {
        if (x.planning) {
          return col(h_flex().w_full().max_w(PEEK_W).px(8).py(QUIET_PY).gap(8).items_center().rounded(RADIUS.card)
            .border_1().border_color(t.border).bg(t.surface).cursor_pointer().hover(s => s.bg(t.hover))
            .child(v_flex().flex_1().min_w(0)
              .child(div().truncate().font_medium().child(`${x.ref} · ${x.title}`))
              .child(div().text_size(11).text_color(t.dim).child(documentBadge(x.planning))))
            .child(button("open-planning-news", planningActionLabel(x.planning, x.accept && Boolean(x.task.featureOwner)), { size: "xs" })), 12, 0);
        }
        // A task's news line (newsLines()): its mark, the id, what happened, then its words, dim;
        // a needs-you line still waiting in red. The whole line opens the task (clickRow()); a
        // Ready one's Accept sits at its right end, found by where the press was (rows take no
        // handlers).
        const tick = (c) => div().size(12).flex_none().rounded(6).bg(c).child(svg("mods/tasks/tick.svg").size(12).flex_none().text_color("#ffffff"));
        const dot = (c) => div().size(8).flex_none().rounded(4).bg(c);
        const mark = x.mark === "ready" ? tick(green()) : x.mark === "done" ? tick(t.dim)
          : dot(x.mark === "started" ? amber() : x.mark === "needs" ? (x.live ? red() : t.dim) : t.dim);
        // The timestamp has its own line; the task's words keep their width.
        // Review stays at the right edge, outside the details, with the same list hit target.
        return col(h_flex().w_full().px(6).py(QUIET_PY).gap(6).items_center().rounded(RADIUS.card).cursor_pointer()
          .text_size(TEXT.label).text_color(t.dim).hover((s) => s.bg(t.hover))
          .child(h_flex().w(14).h(14).flex_none().items_center().justify_center().child(mark))
          .child(v_flex().flex_1().min_w(0).gap(0)
            .child(h_flex().w_full().gap(6).items_center()
              .child(div().flex_none().font_medium().text_color(t.muted).child(x.ref))
              .child(div().flex_none().text_color(x.live ? red() : t.muted).child(x.what))
              .when(Boolean(x.text), (el) => el.child(div().flex_none().child("·")).child(div().flex_1().min_w(0).truncate().child(plainChild(x.text,x.id))))
              .when(!x.text, (el) => el.child(div().flex_1())))
            .child(div().w_full().text_size(11).text_color(t.dim).child(newsDateTime(x.at).label)))
          .when(Boolean(x.accept), (el) => el.child(this.acceptButton(x.busy)
            .when(!x.busy, (el) => el.cursor_pointer().hover((s) => s.opacity(0.88))))), 12, 0);
      }
      case "ask":
        // Red while its dialog is open; once it's gone (answered, or closed without an answer), calm.
        return pad(v_flex().w_full().gap(4).px(12).py(10).rounded(10).border_1().border_color(t.border)
          .child(div().text_size(12).font_medium().text_color(x.closed ? t.dim : t.blocked)
            .child(x.closed === "answered" ? WORDS.askedAnswered : x.closed ? WORDS.askedClosed : WORDS.asked))
          .child(div().text_color(x.closed ? t.muted : t.foreground).child(markdown(`${pre}chat-md-${x.id}`, x.text))));
      case "error":
        return pad(div().w_full().text_size(12.5).text_color(t.blocked).child(f?TextView.html(`${pre}error-${x.id}`,`<span>${plainHtml(x.text,f.hits)}</span>`).scrollable(false).selectable(true):x.text));
      case "tools": {
        const open = this.opened.has(x.id);
        return col(v_flex().w_full().px(6).py(QUIET_PY).rounded(7).cursor_pointer()
          .hover((s) => s.bg(t.hover))
          .child(h_flex().gap(6).items_center().text_size(12).text_color(t.dim)
            .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none())
            .child(div().flex_1().min_w(0).truncate().child(summary(x.steps))))
          .when(open, (el) => el.child(v_flex().pl(18).pt(4).pb(2).gap(3).text_size(12).text_color(t.muted)
            .children(x.steps.flatMap((s) => {
              const out = this.results.get(s.id);
              return [...s.line.split("\n").map((line) => div().truncate().child(line)),
                ...(out ? [v_flex().ml(2).mb(3).pl(8).border_l(1).border_color(t.border).text_size(11.5).text_color(t.dim)
                  .children(out.split("\n").map((l) => div().truncate().child(l || " ")))] : [])];
            })))), 12, 0);
      }
    }
    return div();
  }

  // A folded reply's first `h` px of `el`, fading out into `bg` (its bubble's color).
  clipped(bg, h, el) {
    const fade = [0.3, 0.55, 0.8, 0.95];
    return div().relative().w_full().max_h(h).overflow_hidden().child(el)
      .child(v_flex().absolute().left(0).right(0).bottom(0).children(fade.map((o) => div().w_full().h(8).bg(bg).opacity(o))));
  }

  // A press on a row: open a tools row, copy a code block, or a message action.
  clickRow(key, rows, cx, sizes) {
    const row = rows.find((r) => r.id === key);
    if (!row||this.savedHistory&&!["band","tools","codehead","diagram","brief","fold","replyref","imgs","video"].includes(row.kind)) return;
    const bar = this.hitBar(row);
    if (bar) { this.act(row.bar, bar, cx); cx.notify(); return; }
    if (row.kind === "tools") {
      this.historyRevision=(this.historyRevision??0)+1;
      if (this.opened.has(key)) this.opened.delete(key);
      else { this.opened.add(key); this.loadResults(row, cx); }
    } else if (row.kind === "codehead") {
      const off=this.edges().right-4-(this.press?.x??-1);
      if(row.diagram&&off>=DIAGRAM_COPY_W&&off<=DIAGRAM_COPY_W+DIAGRAM_SOURCE_W){
        if(row.findSource)return;
        this.historyRevision=(this.historyRevision??0)+1;
        const sources=this.diagramSources??=new Set();
        if(sources.has(key))sources.delete(key);
        else { sources.add(key); if(sources.size>96)sources.delete(sources.values().next().value); }
        this.pinned=false;
      }else this.copy(row.code,row.id,cx);
    }
    else if (row.kind === "diagram") {
      // The preview and its Expand action are one list-routed target, not a
      // nested scrolling/focus surface. Ignore the blank beside a user card.
      const right=this.edges().right, left=right-diagramCardWidth(this.width,this.column(),row.side);
      if(!this.pressMoved&&this.press?.x>=left&&this.press.x<=right)this.openDiagram(row);
    }
    else if (row.kind === "queued" && this.kind === "claude" && !this.steering) this.sendQueuedNow(cx);
    else if (row.kind === "pending" && row.failed) { const p = this.pending.find((x) => x.id === row.id); if (p?.msg) this.retry(p, cx); }
    else if (row.kind === "artifact" && row.art) this.openArtifact(row);
    else if (row.kind === "tasknews") {
      if (row.planning) {
        openOverlay({ mod: "accept-card", kind: "dialog", modal: true, width: 700, height: 670,
          props: { ...row.task, machine: row.task.machine ?? this.machine ?? null, created: row.created, planning: row.planning,
            expectDocument: true, readDocument: !row.accept || !row.task.featureOwner } });
        cx.notify();
        return;
      }
      // Accept's place on a Ready line: the line's right end, its padding in (as row() draws it:
      // col(…, 12, 0), then px 6).
      const inner = Math.min(this.width, this.column() + 24) - 24;
      const off = (this.width + inner) / 2 - 6 - (this.press?.x ?? -1);
      if (row.accept && off >= -2 && off <= (this.cardW.get("accept") ?? ACCEPT) + 2) this.acceptTask(row, cx);
      // Needs you with its card open just under it: the card takes the keys.
      else if (row.asks) { const a = (this.wasks ?? []).find((w) => w.ref === row.ref && !w.secret && permissionTaskKey(this.workerTasks().get(w.terminal)) === permissionTaskKey(row.task)); if (a) this.workerCards.pressed(a,this.history?.snapshot); }
      else if (row.task) this.openTask(row.taskId, row.task);
      else toast({ title: "Task did not open", body: "This older news line cannot identify the exact task. Open it from the task list.", level: "error" });
    }
    else if (row.kind === "cardstrip") {
      if (row.permission) return; // Permission rows require a fresh frame-bound press.
      // Which of the strip's controls the press was on (rows take no handlers: strips.js hit()).
      const c = strips.hit(row.s, this.press?.x, strips.innerOf(this.edges()), this.cardW);
      if (row.ask) row.owner?.pressed(row.ask);
      if (c?.kind === "input") (c.state ?? null)?.focus();
      else c?.fn?.(cx);
    }
    else if (row.kind === "brief") { if(this.findFor(row))return; this.historyRevision=(this.historyRevision??0)+1; if (this.opened.has(key)) this.opened.delete(key); else this.opened.add(key); }
    else if (row.kind === "fold") {
      // Only on its words (as rowBare() draws them: the column's edge, the bubble's padding in).
      const off = (this.press?.x ?? -1) - this.edges().left - 12;
      if (off >= -4 && off <= 100) this.toggleFold(row, rows);
    }
    else if (row.kind === "replyref") {
      this.goTo(row.to, row.of, rows);
      // The light goes out natively: its target flips once, the transition does the rest.
      cx.timer.after(80, (cx) => { if (this.flash) { this.flash.on = false; cx.notify(); } });
      cx.timer.after(1400, (cx) => { this.flash = null; cx.notify(); });
    } else if (row.kind === "chips") {
      const off = this.edges().right - (this.press?.x ?? -1);
      const j = Math.floor(off / (TASK + TASK_GAP));
      const k = row.tasks[row.tasks.length - 1 - j];
      if (off >= 0 && off % (TASK + TASK_GAP) <= TASK && k) this.openTask(k.id, k);
    }
    else if (row.kind === "imgs") {
      // Thumbnails, right-aligned (the person's) or left (the agent's): which one the press was on (rows take no
      // handlers of their own).
      const x = this.press?.x;
      const boxes = this.fitThumbs(row.paths).boxes;
      if (row.left) {
        const off = x === undefined ? -1 : x - this.edges().left;
        for (let i = 0, edge = 0; i < boxes.length && off >= 0; edge += boxes[i].w + THUMB_GAP, i++)
          if (off >= edge && off <= edge + boxes[i].w) { this.openImages(row.paths, i); break; }
      } else {
        const off = x === undefined ? -1 : this.edges().right - x;
        for (let i = boxes.length - 1, edge = 0; i >= 0 && off >= 0; edge += boxes[i].w + THUMB_GAP, i--)
          if (off >= edge && off <= edge + boxes[i].w) { this.openImages(row.paths, i); break; }
      }
    }
    else if (row.kind === "video") this.openVideo(row.path);
    cx.notify();
  }

  // What the agent says it waits for (its status report), e.g. "Do you prefer tea or coffee? (Tea · Coffee)".
  asking() {
    const msg = reportMsg(terminals().find((x) => x.address === this.addr));
    return msg ? msg.replace(/^answer:\s*/i, "").trim() : null;
  }

  // ---- what sits under the conversation -----------------------------------------------------

  // The Tasks panel's Accept (ui.js), drawn here without a handler: a news line is a list row.
  acceptButton(busy) {
    return button("accept-news", busy ? "Accepting…" : "Review", { kind: "primary", size: "xs", disabled: Boolean(busy) });
  }

  statusLine(t, st) {
    // A card asks (in the timeline, where it appeared): nothing under the conversation repeats it.
    if (this.asks.length || this.sasks?.some((a) => !a.kept) || (this.addr && openCard(this.addr))) return null;
    // The agent this chat is starting, before it says anything.
    if ((this.phase === "starting" || this.phase === "finding") && this.role && this.pending.length) {
      return h_flex().id("chat-status").flex_none().w_full().max_w(this.column() + 36).mx_auto().h(30).px(18).gap(8).items_center().text_size(12).text_color(t.muted)
        .child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900))
        .child(div().flex_1().min_w(0).truncate().child(`Starting the ${this.role === "coordinator" ? "Assistant" : this.role}…`));
    }
    if (st === "working") {
      // What it is doing, in plain words, for how long, and Stop. The line has the composer box's
      // edges (same width and padding), so Stop's right edge is the box's.
      const secs = Math.max(0, Math.floor((Date.now() - (this.workingSince ?? Date.now())) / 1000));
      // (core/chat-view.js: the web app's working line says the same)
      const report = reportMsg(terminals().find((x) => x.address === this.addr));
      const doing = this.stopping ? WORDS.stopping : doingWords(this.conv, report) ?? WORDS.working;
      // Only waiting (hc wait, a sleep, a monitor, a helper it waits on): calm, no spinner; a
      // message wakes it (or comes in at once).
      const waiting = this.waitingNow() && !this.stopping;
      return h_flex().id("chat-status").flex_none().w_full().max_w(this.column() + 28).mx_auto().h(30).px(14).gap(8).items_center().text_size(12).text_color(t.muted)
        .when(waiting, (el) => el.child(svg("mods/chat/clock.svg").size(12).flex_none().text_color(t.dim)))
        .when(!waiting, (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .child(div().flex_1().min_w(0).truncate().child(doing))
        .child(div().flex_none().font_family(settings().font_family ?? "JetBrains Mono").text_size(11.5).text_color(t.dim)
          .child(elapsed(secs)))
        .child(h_flex().id("chat-stop").h(22).px(8).gap(6).flex_none().items_center().rounded(6).border_1().border_color(t.input)
          .text_size(12).text_color(t.muted)
          .when(this.stopping, (el) => el.opacity(0.45))
          .when(!this.stopping, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
            .on_click((_e, cx) => { cx.stop_propagation(); this.stop(cx); }))
          .child(svg("mods/chat/stop-chip.svg").size(8).flex_none())
          .child(div().child("Stop"))
          .child(div().text_size(11).text_color(t.dim).child("Esc")));
    }
    if (st === "blocked") {
      return div().flex_none().w_full().max_w(this.column() + 28).mx_auto().px(14).pt(6).child(h_flex().px(12).py(10).gap(10).items_center().rounded(10)
        .bg(t.surface).border_1().border_color(t.border)
        .child(div().size(8).flex_none().rounded(4).bg(t.blocked))
        .child(v_flex().flex_1().min_w(0).gap(2)
          .child(div().font_medium().text_color(t.foreground).child(WORDS.needsYou))
          .child(div().text_size(12).text_color(t.muted).child(this.asking() ?? WORDS.askingInTerminal)))
        .child(this.button("chat-open-terminal", WORDS.openTerminal,"mods/workspace-chrome/terminal.svg", "primary", t, () => this.toTerminal())));
    }
    return null;
  }

  // Why a call can't start (no key yet).
  callBar(t) {
    const wrap = (el) => div().flex_none().w_full().max_w(this.column() + 28).mx_auto().px(14).pt(6).child(el);
    if (this.callHelp) {
      return wrap(v_flex().px(12).py(10).gap(8).rounded(8).bg(t.surface).border_1().border_color(t.border)
        .child(h_flex().gap(8).items_center()
          .child(div().flex_1().text_size(TEXT.body).font_medium().text_color(t.foreground).child("Voice calls need an ElevenLabs key"))
          .child(this.iconButton("call-help-close", "mods/chat/x.svg", t, false, () => { this.callHelp = false; })))
        .child(div().text_size(TEXT.label).text_color(t.muted).child("Add your key in Settings › Secrets as ELEVENLABS_API_KEY, then press the call button again."))
        .child(h_flex().child(this.button("call-help-secrets", "Open Secrets", null, "secondary", t, () => {
          this.callHelp = false;
          openOverlay({ mod: "shepherdr-settings", kind: "dialog", width: 820, height: 620, props: { section: "secrets" } });
        }))));
    }
    return null;
  }

  // The agent's helpers that are busy: its CLI's own (Claude Code's helpers launched and not
  // finished, Codex's spawned agents) count as working; Herdr's (terminals it started with hc:
  // their parent is this agent) count when they report working or blocked. Idle or finished
  // helpers, and programs that report nothing, don't count.
  helpers() {
    // Only the CLI's own subagents (Claude Code's Agent/Task runs, Codex's spawned agents), from
    // its log. Agents it started with hc are terminals Herdr already lists under it in the
    // Agents sidebar, so they aren't repeated here.
    return (this.conv?.running?.() ?? []).map((h) => ({ label: h.desc, at: h.at }));
  }

  // Only waiting: its current call is itself a wait (hc wait, a sleep, a monitor, wait_agent, a
  // helper it waits on). Helpers merely existing don't make it wait.
  waitingNow() {
    return Boolean(this.conv?.waiting);
  }

  // What the agent left running in the background (its shells and watchers, core/bg-jobs.js):
  // live while its agent is, none once it ended or this chat only shows its log.
  jobs() {
    if (!this.conv || this.phase !== "ready" || this.ended || !KINDS[this.kind]) return [];
    return this.bgJobs.list(this.kind, this.conv);
  }

  // Runs a shell script on the agent's machine (core/bg-jobs.js: its first argument is $0).
  runThere(script, args) {
    return exec("sh", ["-c", script, ...args], { on: this.machine });
  }

  jobIdentity() {
    return JSON.stringify([this.addr, this.machine, this.kind, this.readEpoch,
      this.t?.created_ms, this.t?.pid, this.t?.foreground?.pid]);
  }

  observeJobs(cx) {
    const key = this.jobIdentity();
    cx.spawn(async cx => {
      try { await this.lookJobs(cx); }
      catch (e) {
        if (!this.historyClosed && !(this.taskPanelHidden || this.presentationBlocked?.()) && this.jobIdentity() === key) {
          this.error = String(e?.message ?? e); cx.notify();
        }
      }
    });
  }

  // The observer owns process and output reads together. Row-open requests
  // join the same flight and request one trailing look using the latest row.
  lookJobs(cx) {
    const pid = this.t?.foreground?.pid;
    if (!pid || !this.conv || this.phase !== "ready" || this.historyClosed || (this.taskPanelHidden || this.presentationBlocked?.())) return Promise.resolve();
    const observer = this.jobObservation ??= new BackgroundObservation(), key = this.jobIdentity(), presentation=this.presentationState?.().token ?? null;
    return observer.request(key, async active => {
      const jobs = this.bgJobs, kind = this.kind, conv = this.conv, machine = this.machine;
      const current = () => this.presentationCurrent?.(presentation)!==false && active() && !this.historyClosed && !(this.taskPanelHidden || this.presentationBlocked?.()) && !this.historical &&
        this.phase === "ready" && this.bgJobs === jobs && this.jobIdentity() === key;
      if (!current()) return;
      const run = (script, args) => exec("sh", ["-c", script, ...args], { on: machine });
      if (jobs.due(kind, conv) && await jobs.look(run, kind, pid, conv, { current }) && current()) cx.notify();
      if (!current()) return;
      const open = jobs.list(kind, this.conv).find(j => j.id === this.jobOpen);
      if (this.jobOpen && !open) { this.jobOpen = null; cx.notify(); }
      if (open?.path) {
        const text = await jobs.output(run, open);
        if (!current() || this.jobOpen !== open.id) return;
        if (text !== null && text !== this.jobOut.get(open.id)) { this.jobOut.set(open.id, text); cx.notify(); }
      }
    });
  }

  // Stop on an open row: its processes end; its CLI then tells the agent, as when it stops one.
  stopJob(job, cx) {
    if(this.presentationBlocked?.())return;
    const pid = this.t?.foreground?.pid;
    if (!pid || this.jobStopping.has(job.id)) return;
    this.jobStopping.add(job.id);
    const jobs = this.bgJobs,kind=this.kind,presentation=this.presentationState?.().token ?? null;
    const identity=()=>JSON.stringify([this.addr,this.machine,this.kind,this.readEpoch,this.t?.created_ms,this.t?.pid,this.t?.foreground?.pid]);
    const owner=identity(),current=()=>this.presentationCurrent?.(presentation)!==false&&!this.historyClosed&&this.bgJobs===jobs&&identity()===owner;
    cx.spawn(async (cx) => {
      try {
        if(!current())return;
        await jobs.stop((s,a)=>current()?this.runThere(s,a):Promise.resolve({code:1,stdout:"",stderr:"Chat view changed."}),kind,pid,job).catch(()=>{});
      } finally {
        this.jobStopping.delete(job.id);
        if (current() && this.jobOpen === job.id) this.jobOpen = null;
        cx.notify();
      }
    });
  }

  // Above the box: the CLI's subagents at work, then its background shells and watchers, at most one
  // row of each kind (SHEP-92, as the web's): one shows as its own row (an icon, its name, how long),
  // two or more as one row ("3 background processes", their shared state, the newest's name) that
  // opens in place to the list of them. A shell's or watcher's row opens to its command, what it
  // printed last (Claude Code's), and Stop.
  // Shepherdr settings' "Helpers above the chat box" off (shared "chat.helpers" false): no subagents.
  background(t, st, rcx) {
    const now = Date.now();
    // its own helper agents in herdr first (SHEP-54: a reviewer it started as its hc child), then the CLI's
    const terms = terminals(), saved = inner.task, key = this.taskKey;
    let states = null;
    if (this.thread && !this.historical && saved?.terminal === this.addr && key &&
        saved.key?.machine === key.machine && saved.key?.folder === key.folder && saved.key?.slug === key.slug && saved.key?.id === key.id) {
      const parent = terms.find(k => k.address === this.addr);
      const layout = machines().find(x => (x.name ?? null) === (key.machine ?? null))?.layout;
      const available = key.machine == null || (layout != null && !["loading", "unavailable"].includes(layout));
      const live = parent && liveTaskTerminal(parent, key, saved.record) ? [{ address: this.addr, role: parent.labels?.["herdr.role"] }] : [];
      states = new Map(taskHelpers(terms, key, saved.record, live, { available, now }).map(h => [h.address, h.status]));
    }
    const kids = shared("chat.helpers") === false || this.phase === "ended" ? [] : subagentsOf(terms, this.addr, now, states).map((k) => ({ ...k, kind: "child", id: `c:${k.address}`, label: k.title }));
    const shown = [...kids, ...(shared("chat.helpers") === false ? [] : this.helpers().map((h) => ({ ...h, kind: "agent" }))), ...this.jobs()];
    if (!shown.length) return null;
    const ago = (at) => {
      if (!at) return "";
      const s = Math.max(0, Math.floor((now - at) / 1000));
      return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h`;
    };
    const mono = settings().font_family ?? "JetBrains Mono";
    const age = (h) => div().flex_none().font_family(mono).text_size(11.5).text_color(t.dim).child(ago(h.at));
    const row = (h, i) => {
      if (h.kind === "child") return this.subagentRow(h, t, age, rcx);
      if (h.kind === "agent") return h_flex().id(`helper-${i}`).w_full().h(24).px(6).gap(8).items_center().text_size(12)
        .child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900))
        .child(div().flex_1().min_w(0).truncate().font_medium().text_color(t.foreground).child(h.label))
        .child(age(h));
      const on = this.jobOpen === h.id;
      const head = h_flex().id(`job-${h.id}`).w_full().h(24).px(6).gap(8).items_center().rounded(6).cursor_pointer().text_size(12)
        .when(on, (el) => el.bg(t.hover))
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          this.jobOpen = on ? null : h.id;
          cx.notify();
          if (!on) this.observeJobs(cx);
        })
        .child(svg(h.kind === "monitor" ? "mods/chat/eye.svg" : "mods/workspace-chrome/terminal.svg").size(12).flex_none().text_color(t.working))
        .child(div().flex_1().min_w(0).truncate().font_medium().text_color(t.foreground).child(h.label))
        .child(age(h))
        .child(svg(on ? "mods/chat/chevron-up.svg" : "mods/chat/chevron-down.svg").size(12).flex_none().text_color(t.dim));
      if (!on) return head;
      const out = this.jobOut.get(h.id);
      const lines = out === undefined ? null : out.split("\n").slice(-8).map((l) => (l.length > 200 ? l.slice(0, 199) + "…" : l));
      const stopping = this.jobStopping.has(h.id);
      return v_flex().w_full().child(head)
        .child(v_flex().w_full().pl(26).pr(6).pt(4).pb(6).gap(6)
          .child(div().w_full().font_family(mono).text_size(11.5).text_color(t.muted).child(h.cmd.length > 300 ? h.cmd.slice(0, 299) + "…" : h.cmd))
          .when(Boolean(h.path), (el) => el.child(v_flex().w_full().px(8).py(6).rounded(6).bg(t.surface).border_1().border_color(t.border)
            .font_family(mono).text_size(11.5).text_color(t.dim)
            .children(lines === null ? [div().child("Loading…")] : lines.length && lines.some(Boolean) ? lines.map((l) => div().w_full().truncate().child(l || " ")) : [div().child("(no output)")])))
          .child(h_flex().child(stopping
            ? h_flex().h(28).px(10).items_center().text_size(12.5).text_color(t.dim).child(WORDS.stopping)
            : this.button(`job-stop-${h.id}`, "Stop", "mods/chat/stop.svg", "secondary", t, (cx) => this.stopJob(h, cx)))));
    };
    // two or more of a kind: one row, opening in place to each of them
    this.groupOpen ??= {};
    const group = (g) => {
      const on = Boolean(this.groupOpen[g.kind]);
      const icon = g.kind === "proc" ? svg("mods/workspace-chrome/terminal.svg").size(12).flex_none().text_color(t.working)
        : g.status === "working" ? svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)
        : g.status === "needs" ? div().size(6).mx(3).flex_none().rounded(3).bg(red(t))
        : g.status === "unknown" ? div().size(6).mx(3).flex_none().rounded(3).bg(t.dim)
        : svg("mods/chat/check.svg").size(12).flex_none().text_color(t.dim);
      const head = h_flex().id(`bg-group-${g.kind}`).w_full().h(24).px(6).gap(8).items_center().rounded(6).cursor_pointer().text_size(12)
        .when(on, (el) => el.bg(t.hover))
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { cx.stop_propagation(); this.groupOpen[g.kind] = !on; cx.notify(); })
        .child(icon)
        .child(div().flex_none().font_medium().text_color(t.foreground).child(g.words))
        .when(g.kind === "sub", (el) => el.child(div().flex_none().text_color(g.status === "needs" ? red(t) : t.dim).child(subagentWord(g.status))))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(g.newest.label ?? ""))
        .child(age(g.newest.ended ? { at: Date.now() - (g.newest.ended - g.newest.at) } : g.newest))
        .child(svg(on ? "mods/chat/chevron-up.svg" : "mods/chat/chevron-down.svg").size(12).flex_none().text_color(t.dim));
      if (!on) return head;
      return v_flex().w_full().child(head).child(v_flex().w_full().pl(20).pt(2).children(g.items.map((h) => row(h, shown.indexOf(h)))));
    };
    return v_flex().flex_none().w_full().max_w(this.column() + 28).mx_auto().px(14).pt(4)
      .children(bgGroups(shown).map((g) => (g.words ? group(g) : row(g.items[0], shown.indexOf(g.items[0])))));
  }

  // One subagent over the box (SHEP-54), as the web's: its status (a spinner at work, red asking, a check once done),
  // "Reviewer · Codex", its state in words and how long. It opens to what it does now and "Open its chat": its own
  // conversation in a dialog (a view only, as a task's thread), where the person can watch or talk to it.
  subagentRow(h, t, age, rcx) {
    // one that ended keeps its row a while, done, but no longer opens: its log is found by its running process
    const on = this.jobOpen === h.id && !h.ended;
    const word = subagentWord(h.status);
    const icon = h.status === "working" ? svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)
      : h.status === "needs" ? div().size(6).mx(3).flex_none().rounded(3).bg(red(t))
      : h.status === "unknown" ? div().size(6).mx(3).flex_none().rounded(3).bg(t.dim)
      : svg("mods/chat/check.svg").size(12).flex_none().text_color(t.dim);
    const head = h_flex().id(`sub-${h.address}`).w_full().h(24).px(6).gap(8).items_center().rounded(6).cursor_pointer().text_size(12)
      .when(on, (el) => el.bg(t.hover))
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => { cx.stop_propagation(); if (h.ended) return; this.jobOpen = on ? null : h.id; if (!on) this.subagentWords(h.address, cx); cx.notify(); })
      .child(icon)
      .child(div().min_w(0).truncate().font_medium().text_color(t.foreground).child(h.label))
      .child(div().flex_none().text_color(h.status === "needs" ? red(t) : t.dim).child(word))
      .child(div().flex_1())
      .child(age(h.ended ? { at: Date.now() - (h.ended - h.at) } : h))
      .child(h.ended ? div().size(12).flex_none() : svg(on ? "mods/chat/chevron-up.svg" : "mods/chat/chevron-down.svg").size(12).flex_none().text_color(t.dim));
    if (!on) return head;
    const k = terminals().find((x) => x.address === h.address);
    const now = typeof k?.status === "object" ? k.status?.msg : null;
    // its last words, from its own log (read when opened, again every few seconds while open: subagentWords)
    const said = this.subSaid?.get(h.address);
    if (rcx && !this.subPulling?.has(h.address) && Date.now() - (this.subAt?.get(h.address) ?? 0) > 4000) this.subagentWords(h.address, rcx);
    return v_flex().w_full().child(head)
      .child(v_flex().w_full().pl(26).pr(6).pt(4).pb(6).gap(6)
        .children(said === undefined ? [div().text_size(12).text_color(t.dim).child("Loading…")]
          : said.map((w) => div().w_full().pl(8).border_l(2).border_color(t.border).text_size(12).text_color(t.muted).child(w.length > 400 ? w.slice(0, 399) + "…" : w)))
        .when(Boolean(now) || (said !== undefined && !said.length), (el) => el.child(div().w_full().truncate().text_size(11.5).text_color(t.dim).child(now || "Nothing said yet.")))
        .child(h_flex().child(this.button(`sub-open-${h.address}`, WORDS.subOpen, "mods/chat/arrow-right.svg", "secondary", t, () =>
          openOverlay({ mod: "chat", kind: "dialog", width: 760, height: 0.85, props: { terminal: h.address, thread: true, title: h.label } })))));
  }

  // A subagent's last two messages, from its own session log (core/chat-reader.js, as the web's service reads it).
  subagentWords(addr, cx) {
    this.subSaid ??= new Map(); this.subPulling ??= new Set(); this.subAt ??= new Map(); this.subReaders ??= new Map();
    this.subPulling.add(addr);
    this.subAt.set(addr, Date.now());
    const machine = addr.includes("/") ? addr.split("/")[0] : null;
    let r = this.subReaders.get(addr);
    if (!r) this.subReaders.set(addr, (r = new ChatReader({ sh: (script, args, on) => exec("sh", ["-c", script, ...args], { on: on ?? machine }) }, addr)));
    cx.spawn(async (cx) => {
      try {
        const got = await hc(["get", addr, "--json"]).then((x) => JSON.parse(x.stdout || "{}")).catch(() => null);
        if (got) await r.locate(got);
        await r.pull();
        const items = r.conv?.items ?? [];
        this.subSaid.set(addr, items.filter((x) => x.kind === "agent" && x.text).slice(-2).map((x) => norm(x.text)));
      } catch { this.subSaid.set(addr, []); }
      this.subPulling.delete(addr);
      cx.notify();
    });
  }

  // Held messages, each with Edit and Cancel; they go once the agent is free.
  queued(t) {
    if (!this.queue.length) return null;
    const ghost = (id, label, fn) => h_flex().id(id).h(22).px(8).flex_none().items_center().rounded(6).cursor_pointer().text_size(12).font_medium()
      .text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => { cx.stop_propagation(); fn(cx); cx.notify(); })
      .child(label);
    return v_flex().flex_none().w_full().max_w(this.column() + 28).mx_auto().px(14).pt(6).gap(4).children(this.queue.map((m) =>
      h_flex().id(`queued-${m.id}`).w_full().h(40).pl(10).pr(4).gap(8).items_center().rounded(8).border_1().border_color(t.border).bg(t.background)
        .child(svg("mods/chat/clock.svg").size(14).flex_none().text_color(t.dim))
        .child(v_flex().flex_1().min_w(0)
          .child(div().truncate().text_size(12.5).text_color(t.foreground).child(m.label ?? (m.text || m.files.map((f) => f.name).join(", "))))
          .child(div().truncate().text_size(12).text_color(t.dim).child(WORDS.queued)))
        .child(ghost(`queued-now-${m.id}`, WORDS.sendNow,(cx) => this.sendQueued(m, cx)))
        .child(ghost(`queued-edit-${m.id}`, "Edit", (cx) => this.editQueued(m, cx)))
        .child(div().id(`queued-x-${m.id}`).size(22).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer().text_color(t.dim)
          .accessibility_label("Withdraw unsent message")
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { cx.stop_propagation(); if (this.takeQueued(m)) this.saveSoon(cx); cx.notify(); })
          .child(svg("mods/chat/x.svg").size(12)))));
  }

  // The "/" list: the agent's commands that match what is typed.
  slashList(t, list) {
    if (!list.length) return null;
    const sel = Math.min(this.slashSel, list.length - 1);
    return v_flex().w_full().p(4).gap(1).border_b(1).border_color(t.border).children(list.map((c, i) =>
      h_flex().id(`slash-${c.key ?? c.name}`).h(28).px(8).gap(10).items_center().rounded(6).cursor_pointer()
        .when(i === sel, (el) => el.bg(t.selected))
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { cx.stop_propagation(); this.pick(c, cx); })
        .child(div().flex_none().text_size(12.5).font_medium().text_color(t.foreground).child(c.skill ? `$${c.name}` : c.task || c.space ? c.name : `/${c.name}`))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(c.task ? t.muted : t.dim).child(c.about))
        .when(Boolean(c.state), (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(c.state)))));
  }

  // Files waiting to go: small tiles above the box, each removable.
  tiles(t) {
    if (!this.files.length && !this.quote) return null;
    return v_flex().w_full().px(10).pt(8).gap(6)
      .when(Boolean(this.quote), (el) => el.child(h_flex().w_full().h(24).pl(4).gap(6).items_center()
        .child(svg("mods/chat/reply.svg").size(12).flex_none().text_color(t.dim))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(norm(this.quote.text)))
        .child(div().id("quote-x").size(22).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer().text_color(t.dim)
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { cx.stop_propagation(); this.quote = null; this.saveSoon(cx); cx.notify(); })
          .child(svg("mods/chat/x.svg").size(12)))))
      .when(this.files.length > 0, (el) => el.child(div().flex().flex_wrap().gap(8).pt(2).children(this.files.map((f, i) => {
        const imgs = this.files.filter((x) => x.image).map((x) => x.path);
        const tile = f.image
          ? this.thumb(t, f.path).id(`file-${i}`).cursor_pointer()
            .on_click((_e, cx) => { cx.stop_propagation(); this.openImages(imgs, imgs.indexOf(f.path)); })
          // Not an image: a tile of the same size with its icon and a short name.
          : v_flex().id(`file-${i}`).size(THUMB).flex_none().px(4).gap(3).items_center().justify_center().rounded(8)
            .border_1().border_color(t.border).bg(t.surface)
            // A pasted text opens to read.
            .when(Boolean(f.text), (el) => el.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => { cx.stop_propagation(); this.openText(f); }))
            .child(svg("mods/chat/file.svg").size(16).flex_none().text_color(t.dim))
            .child(div().w_full().text_center().truncate().text_size(10.5).text_color(t.muted).child(f.name));
        return div().relative().flex_none().child(tile)
          .child(div().id(`file-x-${i}`).absolute().top(-6).right(-6).size(18).flex().items_center().justify_center().rounded(9).cursor_pointer()
            .bg(t.popover).border_1().border_color(t.border).text_color(t.muted).hover((s) => s.text_color(t.foreground))
            .on_click((_e, cx) => { cx.stop_propagation(); attach.drop(f); this.files = this.files.filter((x) => x !== f); this.saveSoon(cx); cx.notify(); })
            .child(svg("mods/chat/x.svg").size(10)));
      }))));
  }

  // An image as a THUMB-sized square, cropped to fill it (attach.cover); a quiet square until its
  // size is known (needViews).
  thumb(t, path) {
    const v = this.views[path];
    const box = div().relative().size(THUMB).flex_none().rounded(8).overflow_hidden().bg(t.raised);
    const edge = div().absolute().inset_0().rounded(8).border_1().border_color(t.foreground + "1a");
    if (!v) return box.child(edge);
    const c = attach.cover(v.w, v.h, THUMB);
    return box.child(image(v.rel).absolute().left(c.left).top(c.top).w(c.w).h(c.h)).child(edge);
  }

  // Thumbnails under a message: each image whole, its shape kept, fitted in THUMB_ONE or
  // THUMB_MANY, never above its own size, all shrunk together when the row would pass the
  // column. A quiet box until its size is known. { boxes: [{ path, w, h }], h: the row's height }.
  fitThumbs(paths) {
    // core/chat-view.js: the web app's chat sizes them the same way.
    const { left, right } = this.edges();
    const fit = fitThumbs(paths.map((p) => this.views[p] ?? null), right - left);
    return { boxes: fit.boxes.map((b, i) => ({ ...b, path: paths[i] })), h: fit.h };
  }

  // One of those: the whole image, rounded, a faint edge drawn over it.
  shot(t, b) {
    const v = this.views[b.path];
    return div().relative().w(b.w).h(b.h).flex_none().rounded(8).overflow_hidden().bg(t.raised)
      .when(Boolean(v), (el) => el.child(image(v.rel).size_full()))
      .child(div().absolute().inset_0().rounded(8).border_1().border_color(t.foreground + "1a"));
  }

  // The images the chat shows, linked where image() can load them, with their sizes. Asked once each.
  needViews(paths, cx) {
    const want = [...new Set(paths)].filter((p) => p && !this.views[p] && !this.viewAsked.has(p));
    if (!want.length) return;
    for (const p of want) this.viewAsked.add(p);
    // Asked from render: start it right after.
    cx.timer.after(0, (cx) => cx.spawn(async (cx) => {
      const views=await attach.viewable(want);
      if(this.historyClosed)return;
      Object.assign(this.views,views);
      this.historySourceRevision=(this.historySourceRevision??0)+1;
      cx.notify();
    }));
  }

  // The pane's size as the window reports it, kept at zoom 1 (the column's width, the rows' wrap).
  paneSize(size) {
    this.paneMeasured = Number.isFinite(size.width) && size.width > 0;
    this.rawPaneSize = {width: size.width, height: size.height};
    this.paneZoom = zoomOf();
    const w = unzoom(size.width);
    if (Math.abs(w - this.width) > 1) this.width = w;
    this.height = unzoom(size.height);
  }

  syncPaneZoom() {
    // The physical pane can keep its size when zoom changes, with no size
    // event. Normalize the last reported bounds before laying out controls.
    if (this.rawPaneSize && this.paneZoom !== zoomOf()) this.paneSize(this.rawPaneSize);
  }

  // A press on the chat: where in the pane at zoom 1 (x, y: what the hit tests compare with the layout), and as the
  // window said it (rx, ry: with pressWin, where the pane sits in the window, for what opens over it).
  notePress(e) {
    // The body's press bubbles here too. A press elsewhere must not leave an
    // earlier list coordinate armed for a later item callback.
    const p = this.permissionPress;
    if (p?.fresh && p.position && p.position.x === e.position?.x && p.position.y === e.position?.y) p.fresh = false;
    else this.permissionPress = null;
    const x = e.local_position?.x, y = e.local_position?.y;
    this.press = { x: unzoom(x), y: unzoom(y), rx: x, ry: y, at: Date.now() };
  }

  // SHEP-192 (GitHub #916): a press in the chat that moves is a drag, which selects the text under it. The selection stays
  // until the next press in the chat, so refocus() leaves the keyboard where it is meanwhile (Ctrl+C copies it).
  noteDrag(at) {
    if (!this.pressing || this.pressMoved || !at || !this.pressWin) return;
    if (Math.hypot(at.x - this.pressWin.x, at.y - this.pressWin.y) > 3) this.pressMoved = true;
  }

  // This chat pane in the window ({ x, y, width, height }), from the press that opens something
  // over it (the viewers: images, text, artifacts); null before any press.
  paneArea() {
    const p = this.pressWin, local = this.press;
    if (!p || local?.rx === undefined) return null;
    const z = zoomOf();
    return { x: p.x - local.rx, y: p.y - (local.ry ?? 0), width: Math.round(this.width * z), height: Math.round((this.height ?? 700) * z) };
  }

  // Where this chat is and whether its box has the keyboard, for Ctrl+K's artifacts (artview.js
  // chatArea()): its pane's, or "thread" for a task's chat in the Tasks panel. The area is noted
  // when the pointer's event bounds say it moved or resized (b), forgotten on a resize (null).
  areaKey() { return this.savedHistory ? this.savedHistory.view : this.inner || this.thread ? "thread" : this.myPane(); }

  noteArea(b) {
    if(this.savedHistory)return;
    if (b && this.area && ["x", "y", "width", "height"].every((k) => Math.abs(this.area[k] - b[k]) < 1)) return;
    if (!b && !this.area) return;
    this.area = b ? { x: b.x, y: b.y, width: b.width, height: b.height } : null;
    noteChatArea(this.areaKey(), { area: this.area });
  }

  // A pasted text file in the viewer (mods/chat-image), over this chat pane.
  openText(f) {
    const a = this.paneArea();
    const at = a ? { x: a.x, y: a.y } : "pointer";
    const width = Math.round(this.width * zoomOf()), height = Math.round((this.height ?? 700) * zoomOf());
    openOverlay({ mod: "chat-image", kind: "popup", frame: "none", width, height, at, props: { textPath: f.path, title: f.name, width, height } });
  }

  // A video the agent showed, in the system's player: the window can't play one. Another machine's is there, not
  // here: the web app plays it.
  openVideo(path) {
    if (this.machine || !path) { toast({ title: "It's on another machine", body: "Open this chat in the web app to see it.", level: "info" }); return; }
    const os = appWindow()?.platform;
    (os === "macos" ? exec("open", [path]) : os === "windows" ? exec("cmd", ["/c", "start", "", path]) : exec("xdg-open", [path])).catch(() => {});
  }

  // What an artifact's card shows of it: its key pictures (linked for image(): needViews) and its first lines, from its
  // recipe on this machine (core/recipe.js preview, as the web app's card). Read once per version; null until then,
  // and for another machine's (its card stays the title and Open).
  peekOf(id, version) {
    return this.machine || !id || !version ? null : this.peeks?.get(`${id}:${version}`) ?? null;
  }

  // Read for the latest cards in these rows that have no preview yet (asked once each; from render, so right after).
  needPeeks(rows, cx) {
    if (this.machine) return;
    this.peeks ??= new Map();
    const want = rows.filter((r) => r.kind === "artifact" && r.art && !r.line && !r.pending && !this.peeks.has(`${r.art}:${r.version}`));
    if (!want.length) return;
    for (const r of want) this.peeks.set(`${r.art}:${r.version}`, null);
    cx.timer.after(0, (cx) => cx.spawn(async (cx) => {
      for (const r of want) {
        const dir = `${(await dirsReady()).artifacts}/files/${r.art}/v${r.version}`;
        try {
          const p = preview(JSON.parse(await readTextFile(`${dir}/recipe.json`)));
          const text = p.lines.join(" · ").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`#>]+/g, "").trim();
      this.historySourceRevision=(this.historySourceRevision??0)+1;
          this.peeks.set(`${r.art}:${r.version}`, { paths: p.images.map((src) => `${dir}/${src}`), text: text.length > 200 ? `${text.slice(0, 199)}…` : text });
        } catch {}
      }
      cx.notify();
    }));
  }

  findDiagram(rows,matches=this.findMatches(rows)) {
    const match=this.findRow(matches),row=match&&rows[match.index];
    return row?.result?.drawing?row:null;
  }

  expandFindDiagram(rows) {
    if(this.history?.snapshot&&(!this.historyCurrent(this.history.snapshot)||this.history.snapshot.rows!==rows))return;
    const row=this.findDiagram(rows);
    if(row)this.openDiagram(row);
  }

  openDiagram(row) {
    const drawing=row.drawing??row.result?.drawing;
    if(!drawing)return;
    // The modal owns its input and camera; the conversation/list remains where
    // it is. Pass prepared plain geometry, not a second parsing/layout job.
    openOverlay({mod:"chat-flowchart",kind:"dialog",modal:true,frame:"none",width:0.92,height:0.9,
      props:{drawing,code:row.code}});
  }

  // The viewer (mods/chat-image) on these images, from the i-th.
  openImages(paths, i) {
    const all = paths.map((p) => this.views[p] ? { ...this.views[p], name: p.split("/").pop(), path: p } : null);
    const images = all.filter(Boolean);
    if (!images.length) return;
    i = images.indexOf(all[i] ?? images[0]);
    // Over this chat pane, at its size (a popup's root needs its size spelled out).
    const a = this.paneArea();
    const at = a ? { x: a.x, y: a.y } : "pointer";
    const width = Math.round(this.width * zoomOf()), height = Math.round((this.height ?? 700) * zoomOf());
    openOverlay({ mod: "chat-image", kind: "popup", frame: "none", width, height, at,
      props: { images, index: Math.max(0, Math.min(images.length - 1, i)), width, height } });
  }

  // The native textarea already repaints and sizes itself as its retained
  // state changes. Only invalidate Chat's script description if the change
  // affects the controls outside that editor (Send, key scopes,
  // suggestions, recall or files). Ordinary typing/backspace stays in GPUI.
  composerMaySuggest(text) {
    const v = text.replace(/\n+$/, "");
    return mentions.typing(v) !== null || mentions.typingTask(v) !== null ||
      slash.typing(v) !== null || slash.skillSuggestions(v, []) !== null;
  }

  composerChanged(cx) {
    const was = this.lastValue ?? "", now = this.box.value();
    this.lastValue = now;
    if (!this.filePickerOpening) {
      const end = this.box.selected_range()?.end ?? now.length;
      if (now[end - 1] === '@' && (end === 1 || /\s/.test(now[end - 2])))
        this.openProjectFile(cx, { text: now, start: end - 1, end });
    }
    // A big paste (over 8 KB or 200 additional lines) becomes a text file.
    if (now.length - was.length > 8192 || now.length > 200 && now.split("\n").length - was.split("\n").length > 200) {
      let a = 0;
      while (a < was.length && was[a] === now[a]) a++;
      let b = 0;
      while (b < was.length - a && was[was.length - 1 - b] === now[now.length - 1 - b]) b++;
      const pasted = now.slice(a, now.length - b);
      const rest = was.slice(0, a) + was.slice(was.length - b);
      this.box.set_value(rest);
      this.lastValue = rest;
      cx.spawn(async (cx) => { const f = await attach.textFile(pasted); if (f) { this.addFiles([f]); this.saveSoon(cx); cx.notify(); } });
      return;
    }
    let redraw = !was !== !now || !was.trim() !== !now.trim() || this.recall >= 0 ||
      this.slashSel !== 0 || this.composerMaySuggest(was) || this.composerMaySuggest(now);
    // Copied files pasted as text (file:// lines) become attachments.
    if (/^file:\/\/\S/m.test(now)) {
      const found = attach.filePaths(now);
      if (found.length) {
        this.addFiles(attach.paths(found));
        this.box.set_value(now.split("\n").filter((l) => !attach.filePaths(l).length).join("\n"));
        redraw = true;
      }
    }
    this.slashSel = 0;
    // Editing a recalled message makes it a new one: arrows move in it again.
    if (this.recall >= 0 && this.box.value() !== this.recalled) this.recall = -1;
    this.saveSoon(cx);
    if (redraw) cx.notify();
  }

  // The desktop's own file picker (attach.pick(): xdg-desktop-portal's, or macOS's own): the chosen files join
  // the message as tiles, as a drop or a paste makes them.
  openProjectFile(cx, token=null) {
    const space=spaces().find(s=>s.active),pane=this.myPane();
    if(!space||!pane)return;
    const root=shared('workspace.roots')?.[space.id]??space.folder;
    if(!root)return;
    this.filePickerOpening=true;
    openOverlay({mod:'workspace-file-search',kind:'dialog',frame:'none',width:680,height:0.7,props:{pane,space:space.id,root,on:space.machine??null,token}});
    cx.timer.after(500,()=>{this.filePickerOpening=false;});
  }

  pickFiles(cx) {
    cx.spawn(async (cx) => {
      const { code, paths: list } = await attach.pick();
      if (code !== 0) this.error = "Couldn't open the file picker.";
      if (!list.length) { cx.notify(); return; }
      this.addFiles(attach.paths(list));
      this.saveSoon(cx);
      this.box.focus();
      cx.notify();
    });
  }

  // The composer's round buttons: one size and shape, so Send, Call, End call, the mic and Mute
  // never change size or move; only the icon and fill change.
  //   fill: "solid" (Send), "call" (Call), "danger" (End call), "on" (muted), "quiet" (Mute), "ghost", "off"
  round(id, icon, t, fill, fn) {
    const el = div().id(id).size(ROUND).flex_none().flex().items_center().justify_center().rounded(ROUND / 2)
      .when(fill === "solid", (el) => el.bg(t.solid).text_color(t.solid_foreground))
      .when(fill === "call" || fill === "on", (el) => el.bg(t.foreground).text_color(t.background))
      .when(fill === "danger", (el) => el.bg(t.blocked).text_color("#ffffff"))
      .when(fill === "quiet", (el) => el.bg(t.raised).text_color(t.foreground))
      .when(fill === "rec", (el) => el.bg(t.blocked + "22").text_color(t.blocked))
      .when(fill === "off", (el) => el.bg(t.raised).text_color(t.dim))
      .when(fill === "ghost", (el) => el.text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)))
      .child(icon === "spinner" ? svg("mods/workspace-chrome/spinner.svg").size(14).spin(900) : svg(icon).size(14));
    if (!fn) return el;
    return el.cursor_pointer().when(fill !== "ghost", (el) => el.hover((s) => s.opacity(0.85)))
      .on_click((_e, cx) => { cx.stop_propagation(); fn(cx); cx.notify(); });
  }

  // The bottom row's left part, the same in a call and out of it: what the agent runs on (opens the picker; not during a call).
  pickParts(t, open) { return this.accountControls(t, open, false); }

  readControlChoice(control, cx) {
    const menu = this.controlMenu;
    if (!menu || control?.key !== menu.key || control.field !== menu.field || !menu.options.includes(control.value)) return;
    this.controlMenu = null;
    cx.timer.after(0, cx => {
      if (this.historyClosed || this.addr !== menu.address || this.readEpoch !== menu.epoch ||
          this.presentationCurrent(menu.presentation) === false || (this.phase === "fresh") !== menu.fresh) return;
      this.chooseControl(control, menu.fresh, cx);
    });
  }

  chooseControl(control, fresh, cx) {
    const base = fresh ? this.choice?.sel : this.controlPick ?? this.current();
    if (!base) return;
    if(control.field==="profile"){
      if(!fresh||!this.choice?.data)return; // no account switch of a running conversation
      const next=choices.chooseProfile(this.choice.data,base,control.value);
      if(next===base)return;
      this.choice.sel=next;this.skills=[];this.cmds=[];
      if(next.agent==="codex"){
        const machine=spaces().find(s=>s.id===(props()?.space??this.slotRec()?.space))?.machine??null;
        const current=()=>this.phase==="fresh"&&this.choice?.sel===next;
        cx.spawn(async cx=>{
          try{const bound=await agent.profilePick(next,machine);if(!current())return;
            const skills=await slash.skills(machine,props()?.folder??this.slotRec()?.folder,bound.home);
            const cmds=await slash.commands("codex",machine,props()?.folder??this.slotRec()?.folder);
            if(current()){this.skills=skills;this.cmds=cmds;cx.notify();}
          }catch{}
        });
      }
      cx.notify();return;
    }
    const next = { ...base, [control.field]: control.value };
    if (control.field === "model") {
      const defaults = fresh ? this.choice?.data?.profiles?.find(x => x.id === next.profile)?.defaults ?? this.choice?.data?.codexDefaults : this.dflt;
      next.effort = next.agent === "codex" ? agent.effortForModel(defaults, next.model, base.effort) : base.effort;
    }
    if (fresh) this.choice.sel = next; else this.controlPick = next;
    cx.notify();
  }

  readSettingsRestart(request, cx) {
    const pane = this.pickKey();
    if (!request?.owner || request.pane !== pane || this.settingsRestart === request.nonce ||
        this.alternatePresentation || Date.now() - request.at > 15000 || this.phase !== "ready" || !this.t) return;
    const presentation = this.presentationState();
    if (!this.presentationVerified(presentation) || chatPane(this.t) !== pane) return;
    this.settingsRestart = request.nonce;
    const current = () => {
      const selected = focused();
      return selected?.pane === pane && this.presentationCurrent(presentation.token) && this.t &&
        this.addr === request.owner.address && switchState.ownerMatches(request.owner, switchState.stamp(this.t), selected.space, true);
    };
    cx.timer.after(0, cx => {
      if (!current()) return;
      this.controlPick = request.pick;
      this.applyPick(request.pick, cx);
      cx.notify();
    });
  }

  accountControls(t, enabled, fresh) {
    const current = fresh ? this.choice?.sel : this.current();
    if (!current) return [];
    const sel = !fresh && this.controlPick ? this.controlPick : current;
    const kind = current.agent ?? this.kind;
    const profile=fresh?this.choice?.data?.profiles?.find(x=>x.id===current.profile&&x.agent===kind):null;
    const menu = profile?.menu ?? (fresh ? this.choice?.data?.menus?.[kind] : agent.menuFor(kind, this.dflt, agent.rowFor(kind, current)));
    const model = menu?.models?.find(x => x.id === sel.model);
    const allowed = Boolean(enabled && (fresh || this.dflt) && !this.restarting);
    const control = (field, label, options) => {
      const interactive = allowed && options.length > 0;
      return h_flex().id(`chat-control-${field}`).h(ROUND).px(6).gap(4).flex_none().items_center().rounded(6)
        .text_size(11.5).text_color(interactive ? t.muted : t.dim)
        .child(div().max_w(150).truncate().child(label))
        .when(interactive, el => el.child("⌄").cursor_pointer().hover(x => x.bg(t.hover))
          .on_mouse_down("left", e => { this.controlBounds = popupBounds(e); }).on_click((_e, cx) => {
            cx.stop_propagation();
            const key = `chat-settings:${randomUUID()}`, height = Math.min(420, 10 + options.length * 31);
            this.controlMenu = {key, field, options: options.map(o => o.id), fresh, address:this.addr, epoch:this.readEpoch,
              presentation:this.presentationState().token};
            openOverlay({ mod: "chat-models", kind: "popup", width: 310, height,
              at: popupAt(this.controlBounds, 310, height, true),
              props: { pick: field, key, options, current: sel[field], width: 310, height } });
          }));
    };
    const accountName=fresh&&!current.profile&&!current.installation?"Template/default (legacy)":profile?.name??this.profileName??agent.NAMES[kind]??kind;
    const out = [fresh?control("profile",accountName,choices.accountOptions(this.choice?.data)):div().text_size(11).text_color(t.dim).child(accountName),
      control("model", model?.name ?? sel.model ?? "Model", (menu?.models ?? []).map(x => ({ id: x.id, label: x.name }))),
      control("effort", `Thinking: ${agent.levelName(sel.effort ?? model?.defaultEffort) ?? "Default"}`, (kind === "codex" ? ((fresh ? profile?.defaults ?? this.choice?.data?.codexDefaults : this.dflt)?.models?.find(x => x.id === sel.model)?.efforts ?? []) : model?.efforts ?? []).map(x => ({ id: x, label: agent.levelName(x) }))),
      control("perm", menu?.perms?.find(x => x.id === sel.perm)?.label ?? "Permissions", menu?.perms ?? [])];
    if (!fresh && this.controlPick) {
      const applying = this.restarting || switchPending(this.pickKey());
      out.push(h_flex().id("apply-chat-controls").h(ROUND).px(8).rounded(6).bg(t.selected).text_size(11.5)
        .when(!applying, el => el.cursor_pointer().on_click((_e, cx) => {
          cx.stop_propagation(); this.applyPick(this.controlPick, cx);
        })).child(applying ? "Applying…" : "Apply & restart"));
    }
    return out;
  }

  // The live row a call and dictation share, 44 px, all on its midline: a round button on each
  // end, the wave across all the room there is, a word and the time.
  liveRow(t, id, left, word, dot, since, right) {
    const secs = Math.max(0, Math.floor((Date.now() - since) / 1000));
    return h_flex().id(id).w_full().h(44).flex_none().px(8).gap(12).items_center()
      .child(left)
      .child(this.wave(t, id))
      .child(h_flex().flex_none().gap(6).items_center()
        .when(dot, (el) => el.child(div().size(8).flex_none().rounded(4).bg(t.blocked)))
        .child(div().text_size(12.5).font_medium().text_color(t.foreground).child(word))
        // Digits of one width, so the time doesn't jiggle.
        .child(div().font_family(settings().font_family ?? "JetBrains Mono").text_size(12).text_color(t.dim)
          .child(elapsed(secs))))
      .child(right);
  }

  // The level wave: bars across the whole width (as many as fit, measured), the newest level
  // coming in on the right and moving left; a calm flat line while it's quiet.
  wave(t, id) {
    const n = Math.max(8, Math.floor(((this.waveW ?? 300) + WAVE_GAP) / (WAVE_BAR + WAVE_GAP)));
    const lv = (this.levels ?? []).slice(-n);
    const bars = [...Array(n - lv.length).fill(0), ...lv];
    // Quiet is one thin faint line across, behind the bars.
    return h_flex().id(`${id}-wave`).relative().flex_1().min_w(0).h(28).gap(WAVE_GAP).items_center().overflow_hidden()
      .on_size_change((size, cx) => { const w = unzoom(size.width); if (Math.abs((this.waveW ?? 0) - w) > 2) { this.waveW = w; cx.notify(); } })
      .child(div().absolute().left(0).right(0).top(13.5).h(1).bg(t.dim).opacity(0.3))
      .children(bars.map((v) => v < 0.04
        ? div().w(WAVE_BAR).h(1).flex_none()
        : div().w(WAVE_BAR).h(2 + Math.round(Math.min(1, v) * 26)).flex_none().rounded(2).bg(t.foreground)));
  }

  // The level loop for the wave, ten times a second while `on()` holds.
  async followLevels(cx, read, on) {
    this.levels = [];
    while (on()) {
      this.levels = [...this.levels, await read()].slice(-400);
      cx.notify();
      await cx.sleep(100);
    }
    this.levels = [];
  }

  // In a call the box is the call: Mute, the wave, what the call is doing and for how long, the
  // red X hangs up. M mutes while it has the keyboard.
  callComposer(t) {
    const c = this.call;
    const word = c.muted && c.phase !== "speaking" ? "Muted"
      : { connecting: "Connecting", listening: "Listening", thinking: "Thinking", speaking: "Speaking" }[c.phase] ?? "Connecting";
    return div().flex_none().w_full().max_w(this.column() + 28).mx_auto().px(14).pt(8).child(div().id("chat-call-box").w_full()
      .rounded(10).border_1().border_color(t.input).bg(t.background)
      .track_focus(this.callFocus)
      .on_key_down((e, cx) => {
        const m = e.modifiers ?? {};
        if (e.key === "m" && !m.control && !m.alt && !m.platform) { cx.stop_propagation(); this.callMute(cx); }
      })
      .child(this.liveRow(t, "chat-call",
        this.round("call-mute", `mods/chat/${c.muted ? "mic-off" : "mic"}.svg`, t, c.muted ? "on" : "quiet", (cx) => this.callMute(cx)),
        word, false, c.started,
        this.round("call-x", "mods/chat/phone-x.svg", t, "danger", (cx) => cx.spawn(async (cx) => { await this.hangup(); cx.notify(); })))));
  }

  // The model button before the first message (loadChoice): the same menu, choosing what it starts on.
  freshPick(t, cx) {
    // A pick lands in this.choice.sel just after a render (settings.js applyReply), which then
    // redraws: a changed one is kept per slot here.
    const now = JSON.stringify(this.choice.sel);
    if (this.choice.saved !== undefined && now !== this.choice.saved && this.slot) try { localStorage.setItem(`choice:${this.slot}`, now); } catch {}
    this.choice.saved = now;
    const issue = choices.choiceIssue(this.choice.data, this.choice.sel);
    if (issue) return choices.modelButton(t, this.choice, {}, cx);
    return h_flex().gap(3).items_center().flex_wrap().children(this.accountControls(t, true, true));
  }

  composer(t, st, cx = null) {
    if(this.savedHistory)return div();
    if (this.call) return this.callComposer(t);
    // A thread whose worker ended: read-only now.
    if (this.thread && this.ended) return div().flex_none().w_full().max_w(this.column() + 28).mx_auto().px(14).pt(8)
      .child(h_flex().w_full().h(36).px(12).gap(8).items_center().rounded(10).border_1().border_color(t.border)
        .text_size(12.5).text_color(t.dim).child(div().size(6).flex_none().rounded(3).bg(t.dim)).child(div().flex_1().child(WORDS.ended))
        .when(Boolean(this.taskKey && !this.taskActionsAmbiguous()), (el) => el.child(this.button("chat-resume", this.resuming ? WORDS.resuming : "Resume",null, "primary", t, (cx) => this.resumeTask(cx)))));
    // An open card, or the agent's own dialog in its terminal, doesn't lock the box: words
    // written there answer it ("Reply instead…").
    const ready = this.phase === "ready" || this.phase === "fresh";
    const empty = !this.box.value().trim() && !this.files.length;
    const can = ready && !empty && !this.clipboardPaste;
    const replyHint = this.asks.length && this.asks.every(a => this.cards.compactPermission?.(a))
      ? "Approval in progress" : this.asks.length || st === "blocked" ? WORDS.replyInstead : null;
    const list = this.focused || this.paneFocused ? this.suggestions() : [];
    const rec = this.dict.state;
    const recallable = !list.length && (!this.box.value() || this.recall >= 0);
    const take = (fn) => (_e, cx) => { fn(cx); cx.stop_propagation(); cx.notify(); };
    const sel = Math.min(this.slashSel, Math.max(0, list.length - 1));
    return div().flex_none().w_full().max_w(this.column() + 28).mx_auto().px(14).pt(8).child(v_flex().id("chat-composer").w_full().rounded(10).border_1()
      // Esc stops a working agent while the box is empty and nothing is open over it.
      .key_context([list.length ? "chat_slash" : recallable ? "chat_recall" : "chat_composer",
        st === "working" && !list.length && !this.box.value().trim() && !this.quote ? "chat_stop" : null].filter(Boolean).join(" "))
      .on_action("chat_paste", take((cx) => this.pasteClipboard(cx)))
      .on_action("chat_stop", take((cx) => this.stop(cx)))
      .on_action("chat_slash_up", take(() => { this.slashSel = (sel + list.length - 1) % list.length; }))
      .on_action("chat_slash_down", take(() => { this.slashSel = (sel + 1) % list.length; }))
      .on_action("chat_slash_take", take((cx) => this.pick(list[sel], cx)))
      .on_action("chat_slash_close", take(() => { this.slashOff = this.box.value().replace(/\n+$/, ""); }))
      .on_action("chat_recall_up", take(() => this.recallStep(1)))
      .on_action("chat_recall_down", take(() => this.recallStep(-1)))
      .on_key_down((e, cx) => {
        const k = e.key, m = e.modifiers ?? {};
        // The "/" list: Up and Down choose, Tab or Enter takes one, Escape closes it.
        if (list.length) {
          const sel = Math.min(this.slashSel, list.length - 1);
          if (k === "down" || k === "up") { this.slashSel = (sel + (k === "down" ? 1 : list.length - 1)) % list.length; cx.stop_propagation(); cx.notify(); return; }
          if (k === "tab") { cx.stop_propagation(); this.pick(list[sel], cx); return; }
          if (k === "escape") { this.slashOff = this.box.value().replace(/\n+$/, ""); cx.stop_propagation(); cx.notify(); return; }
        }
        // Up in an empty box: earlier messages; Down: back again.
        if ((k === "up" && (!this.box.value() || this.recall >= 0)) || (k === "down" && this.recall >= 0)) {
          if (this.recallStep(k === "up" ? 1 : -1)) { cx.stop_propagation(); cx.notify(); }
          return;
        }
        if (k === "escape" && this.quote) { this.quote = null; cx.stop_propagation(); cx.notify(); return; }
        // Enter sends, before the textarea makes it a new line; Shift+Enter stays a new line.
        if (k !== "enter" || m.shift) return;
        cx.stop_propagation();
        this.enter(cx, Boolean(m.control || m.platform));
      })
      .on_drop((e, cx) => { this.addFiles(attach.paths(e.paths ?? [])); this.saveSoon(cx); this.box.focus(); cx.notify(); })
      // Where the box is in the window, for a typed /model's picker (modelCommand()).
      .on_mouse_move((e) => { if (e.bounds) this.composerAt = e.bounds; })
      .border_color(this.focused ? t.accent : t.input).bg(t.background)
      .child(this.slashList(t, list) ?? div())
      .child(this.tiles(t) ?? div())
      .when(Boolean(replyHint), el => el.child(div().id("chat-reply-hint").px(12).pt(6).text_size(13).text_color(t.dim).child(replyHint)))
      // The retained editor paints its own placeholder and clears it with
      // its text, even while the outer Chat view is waiting for a redraw.
      .child(div().id("chat-entry").w_full().min_h(TEXT_ROW).px(12).pt(9).pb(4)
        .on_mouse_down("right",(e,cx)=>this.clipboardMenu("input",e,cx))
        .child(Textarea.new(this.box).w_full().text_size(13).text_color(t.foreground)))
      // While recording: the recording row. Else one row, on the right: what the agent runs on
      // (opens the picker), dictation, Send (or Call). Send never turns into Stop: while the
      // agent works it still sends (or queues) and calls; Stop is on the working line above.
      .when(rec !== "idle", (el) => el.child(this.recordingRow(t)))
      .when(rec === "idle", (el) => el.child(h_flex().min_h(36).pl(6).pr(6).gap(4).items_center().flex_wrap()
        // Attach on the left, as ChatGPT and Claude have it: the desktop's file picker.
        .child(this.round("chat-attach", "mods/chat/plus.svg", t, "ghost", (cx) => this.pickFiles(cx)))
        .child(this.button('chat-project-file', '@ File', null, 'ghost', t, cx => this.openProjectFile(cx)))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.blocked).child(rec === "idle" ? this.dict.error ?? "" : ""))
        .when(Boolean(this.addr), (el) => el.children(this.pickParts(t, true)))
        .when(!this.addr && this.phase === "fresh" && Boolean(this.choice?.data) && Boolean(cx), (el) => el.child(this.freshPick(t, cx)))
        .when(addonOn("voice"), (el) => el.child(this.round("chat-mic", "mods/chat/mic.svg", t, "ghost", (cx) => this.toggleDictation(cx))))
        // Always Send (SHEP-108): quiet with nothing to send, filled once there is. A call is with
        // Shepherdr itself, from the top of the sidebar (SHEP-105), never from a chat's box.
        .child(this.round("chat-send", "mods/chat/send.svg", t, can ? "solid" : "off", can ? (cx) => this.send(cx) : null)))));
  }

  // ---- alerts ---------------------------------------------------------------------------------

  // While its terminal is parked behind this chat, Herdr doesn't see the agent: no sound, no
  // toast. So this does what Herdr does: a sound when it needs the person, or finished while
  // they weren't looking, and a toast unless they're looking; and looking marks done as seen.
  alerts(cx) {
    if (this.companion) return; // the owning tab handles notifications once
    const k = terminals().find((x) => x.address === this.addr);
    // An Assistant's chat on screen is read (unread.js): its space's row in the sidebar goes back to normal.
    if (!this.thread && unread(k) && onScreen(k)) markRead(k);
    const st = k?.status ?? null;
    const mine = this.myPane();
    const parked = Boolean(k) && !panes().some((p) => p.terminal === this.addr);
    const looking = Boolean(mine) && focused()?.pane === mine && appWindow()?.active;
    if (parked && looking && st === "done") {
      const seen = shared("chat.seen") ?? {};
      if (seen[this.addr] !== k.turn) setShared("chat.seen", { ...seen, [this.addr]: k.turn });
    }
    const before = this.lastStatus;
    this.lastStatus = st;
    if (!parked || before === undefined || before === st || !mine) return;
    if (st !== "blocked" && !(st === "done" && !looking)) return;
    if(st==="blocked"&&this.askRead?.phase==="ready"&&this.asks.length&&this.asks.every(a=>permissionActivity(a.approval,a.stale,this.machine))&&!openCard(this.addr))return;
    // An Assistant follows its space's Notify (notify.js): a new reply only on All, nothing on Off.
    if (assistant(k) && !notifies(k, st === "done" ? "message" : "need")) return;
    if (settings()?.sounds?.enabled !== false) playSound(st);
    if (looking) return;
    const tab = panes().find((p) => p.pane === mine)?.tab;
    toast({
      title: `${toastWho(k)} · ${st === "blocked" ? "Needs you" : "Finished"}`,
      body: (st === "blocked" ? this.asking() : null) ?? k.title ?? "",
      level: st === "blocked" ? "alert" : "success",
      action: tab ? { name: "tab.select", args: { id: tab } } : undefined,
    });
  }

  // This chat's own pane: the agent's core label herdr.chat (set by the pane-chat switch).
  // ---- artifacts (mods/artifacts) -----------------------------------------------------------

  // Which artifact each publish in the conversation made: the first version this agent
  // published from a few seconds before the call to five minutes after, not already taken.
  // Map item id -> { id, title, version (its latest), v (this publish's), latest }.
  *resolveArtsPlan(items) {
    return yield* resolveArtifactPlan(items,this.arts,String(this.addr??"").split("/").pop());
  }

  // Every artifact on the agent's machine (~/.herdr/artifacts, one registry per folder): read
  // when the conversation has a publish, again every few seconds while one isn't listed yet.
  // A folder under a hidden one has a dot slug (~/.config/x: .config-x.json), so dot files
  // count too; locks end in .lock, temp files have no .json.
  loadArts(cx) {
    if (this.artsLoading || Date.now() - (this.artsAt ?? 0) < 3000) return;
    this.artsLoading = true;
    cx.spawn(async (cx) => {
      try {
        const r = await exec("sh", ["-c", SH + 'cd "$SHEP_ARTIFACTS" 2>/dev/null || exit 0; for f in *.json .*.json; do [ -f "$f" ] && cat "$f" && printf "\\n\\036\\n"; done; true'], this.machine ? { on: this.machine } : {});
        const arts = [];
        for (const part of r.stdout.split("\x1e")) { try { arts.push(...(JSON.parse(part).artifacts ?? [])); } catch {} }
        this.arts = arts;
      } catch {}
      this.artsAt = Date.now();
      this.artsLoading = false;
      cx.notify();
    });
  }

  // An artifact over this chat pane, exactly like an opened image: the image viewer's shell (the
  // person's decision; Ctrl+K opens the same, artview.js). A "Published X v2" line opens v2; the
  // card, the latest.
  openArtifact(row) {
    openViewer({ id: row.art, title: row.title, version: row.line && row.v ? row.v : row.version, latest: row.version, machine: this.machine ?? null }, this.paneArea());
  }

  column() { return shared("chat.width") === "comfortable" ? COMFORTABLE_COLUMN : Math.max(240, this.width - 36); }

  myPane() {
    if(this.savedHistory)return historicalPane(this.savedHistory.view,this.savedHistory);
    if(this.alternatePresentation)return this.presentationMount?.pane ?? null;
    if (this.companion) {
      const pane = companionPane(this.companion);
      if (pane && panes().some(p => p.pane === pane && p.mod === "chat")) this.lastPane = pane;
      return pane;
    }
    if (!this.addr && this.role) return this.slotPane();
    // A thread's pane is the one its opener recorded for this worker (openThread()).
    if (this.thread) return threadOf(this.addr);
    const c = chatPane(terminals().find((x) => x.address === this.addr));
    if (c && panes().some((p) => p.pane === c && p.mod === "chat")) { this.lastPane = c; return c; }
    return (this.role==='feature' ? this.slotPane() : c) || (this.swapping ? this.lastPane : null);
  }

  // One copy of Herdr's live lists for the whole render (live.js): a render past Herdr's 50 ms
  // is stopped, and the chat then shows "This view could not be re-rendered".
  // The message box gets the keyboard back when its pane does (opened, clicked, gone to), or after a notice; from
  // render, the focus itself from a timer right after.
  refocus(paneFocused, showsBox, cx) {
    if(this.presentationBlocked?.())return;
    const presentation=this.presentationState?.().token ?? null;
    // Focus moves only outside render: from a timer callback right after it.
    // Never while a dialog over it holds the keyboard (New space's field, #752): Herdr counts this pane focused under it.
    // Never over a text selection (GitHub #916, SHEP-192): a drag over the messages selects them, and the box taking the
    // keyboard then made Ctrl+C copy nothing. The timers check again when they fire: a drag can start after they're set.
    const dialog = dialogHolds(shared(KEY_HOLDER));
    // A click in a card intentionally gives its keyboard sink the keys. A
    // delayed composer refocus (including on the first focus of the pane)
    // must not steal focus from a still-open permission or question card.
    const cardFocused = () => [this.cards,this.workerCards,this.codexCards,this.asyncCards].some(c => c?.hasFocus?.(ask => {
        if (ask.words?.kind !== "questions") return false;
        return c === this.cards ? this.asks?.some(a=>a.id===ask.id)
          : c === this.workerCards ? this.wasks?.some(a=>a.id===ask.id) && !this.answeredAsks?.has(ask.id)
          : c === this.codexCards ? this.codexCard()?.id===ask.id : this.asyncAsks?.includes(ask) && this.asyncQuestionCurrent(ask);
      })) || [this.cards, this.workerCards, this.codexCards].some(c => {
      const ask = c?.keyed;
      if (ask?.words?.kind !== "permission" || !c.focus?.is_focused?.()) return false;
      if (c.keyedFrame && (c.keyedFrame.owner !== this.history || c.keyedFrame.scope !== this.history?.scope ||
          !equal(c.keyedFrame.scope,this.historyIdentity()))) return false;
      return c === this.cards ? this.asks?.includes(ask)
        : c === this.workerCards && this.wasks?.includes(ask) && !this.answeredAsks?.has(ask.id);
    });
    if(this.finding){
      if(paneFocused&&!dialog&&!this.pressMoved&&!this.wasFocused)cx.timer.after(0,()=>{
        if(this.finding&&this.presentationCurrent?.(presentation)!==false&&!this.historyClosed&&!this.pressMoved&&!cardFocused()&&!dialogHolds(shared(KEY_HOLDER)))this.findBox.focus();
      });
      return;
    }
    if (paneFocused && showsBox && !dialog && !this.pressMoved && (!this.wasFocused || !this.hadBox)) {
      cx.timer.after(0, () => { if (this.presentationCurrent?.(presentation)!==false&&!this.historyClosed && !this.finding && !this.pressMoved && !cardFocused() && !dialogHolds(shared(KEY_HOLDER))) this.box.focus(); });
      cx.timer.after(600, () => { if (this.presentationCurrent?.(presentation)!==false&&!this.historyClosed && !this.finding && !this.pressMoved && !cardFocused() && !dialogHolds(shared(KEY_HOLDER))) this.box.focus(); });
    }
    // The pane focused again (a command, a click on its header) can leave the box without the
    // keyboard: give it back, unless the person just pressed something inside the chat.
    // Not while the keyboard is somewhere else in the window that isn't a pane (#633): a task's chat, the list or its
    // search in the Tasks panel (shared "keyboard.holder", keyHolder()); Herdr still counts this pane as focused then.
    else if (paneFocused && showsBox && !this.call && !this.pressMoved && !cardFocused() && this.focused === false && Date.now() - (this.press?.at ?? 0) > 1500
      && !keysElsewhere(liveHolder(shared(KEY_HOLDER)), this.areaKey())
      && Date.now() - (this.refocusAt ?? 0) > 1000) {
      this.refocusAt = Date.now();
      cx.timer.after(0, () => { if (this.presentationCurrent?.(presentation)!==false&&!this.historyClosed && !this.finding && !this.pressMoved && !cardFocused() && !dialogHolds(shared(KEY_HOLDER))) this.box.focus(); });
    }
  }

  // A copy in a tab the window doesn't show (another space or tab) isn't drawn, so the wasFocused of its last draw
  // stayed true and coming back to it never counted as the pane newly focused: its box stayed without the keyboard
  // whenever another area held it (#1059). Forgotten while hidden (the 1 s timer runs for hidden copies too), so the
  // first draw back puts the keyboard in the box. A task's chat in the Tasks panel has no tab of its own: left alone.
  forgetHidden(ps = panes(), tab = focused()?.tab) {
    if (!this.wasFocused || this.thread || this.inner || !tab) return;
    const mine = this.myPane();
    const p = mine && ps.find((x) => x.pane === mine);
    if (p?.tab && p.tab !== tab) this.wasFocused = false;
  }

  render(cx) {
    // No slot id in ordinary props. The top-level draw establishes identity
    // only when the shown host tree has a unique possible Chat root. Once
    // ambiguous, stay conservative for this copy; never bind to a later pane.
    if(this.presentationMount===undefined){
      this.presentationMount=null;
      if(!this.inner&&!this.host?.head)try{
        this.presentationMount=bindChatMount(props(),layout(),currentSpaces(),currentPanes(),!!this.host);
      }catch{}
      if(this.host)this.host.presentationMount=this.presentationMount;
    }
    if (!this.inner || !this.thread) return inRender(() => this.draw(cx));
    try {
      const view = inRender(() => this.draw(cx));
      const error = this.preparationError?.error ? "Chat messages could not be prepared." :
        this.chatRead?.error && !this.logPending && !this.chatRead.good ? `Recorded messages could not be read: ${diagnosticError(this.chatRead.error)}` : null;
      if (error) this.reportTaskChatFailure(error, cx);
      else this.reportedTaskFailure = null;
      return view;
    } catch {
      this.reportTaskChatFailure("Chat could not be displayed.", cx);
      const t = theme();
      return v_flex().size_full().items_center().justify_center().px(18).gap(8).text_color(t.foreground)
        .child("Chat could not be displayed. Retry Chat or use Terminal.")
        .child(button("task-chat-retry-render", "Retry Chat", { onClick: (_e, cx) => { this.refreshChat(cx); cx.notify(); } }));
    }
  }

  reportTaskChatFailure(reason, cx) {
    const want = activeTaskThread();
    if (threadIdentity(want) !== threadIdentity(this.taskView) || want?.at !== this.taskView?.at ||
        want?.mode !== "chat" || want.chatError || this.reportedTaskFailure === reason) return;
    // Returning to Chat shows the failure/Refresh instead of immediately
    // bouncing back to Terminal on the same cached error.
    this.reportedTaskFailure = reason;
    cx.timer.after(0, () => taskChatFailed(want, reason));
  }

  draw(cx) {
    if ((this.taskPanelHidden || this.presentationBlocked?.())) return div();
    if (this.host) return this.host.render(cx);
    const mine=this.myPane();
    if(!this.savedHistory){
    const resume=shared('workspace.feature.resume');
    if(!this.alternatePresentation&&this.role==='feature'&&!this.gatedFeature()&&!this.companion&&!this.thread&&resume?.record?.id&&resume.address&&resume.record.id===this.feature&&resume.nonce!==this.featureResumeNonce&&Date.now()-resume.at<15000){
      this.featureResumeNonce=resume.nonce;
      cx.timer.after(0,cx=>this.rebindFeature(resume,cx));
    }
    const link=shared('workspace.chat-link');
    if(link?.key===(this.pickKey()??this.areaKey())&&link.nonce!==this.chatLinkNonce&&Date.now()-link.at<5000){this.chatLinkNonce=link.nonce;cx.timer.after(0,cx=>this.openChatLink(link.href,cx));}
    const clip=shared("workspace.clipboard.request");
    if(clip?.target===(this.pickKey()??this.areaKey())&&clip.nonce!==this.clipboardNonce&&Date.now()-clip.at<5000){this.clipboardNonce=clip.nonce;cx.timer.after(30,cx=>this.takeClipboardRequest(clip,cx));}
    // The pane getting focus (opened, clicked, gone to) puts the keyboard in the message box.
    const paneFocused = Boolean(mine && focused()?.pane === mine);
    // Herdr settles pane focus a moment later, so ask again after it (as the help mod does).
    // The box also comes back after a notice (opening, restarting): it gets the keyboard then too.
    const showsBox = Boolean(this.addr) && this.phase === "ready";
    this.refocus(paneFocused, showsBox, cx);
    this.wasFocused = paneFocused;
    this.hadBox = showsBox;
    this.paneFocused = paneFocused;
    // The sidebar's Shepherdr row (mods/spaces-chat voiceRow, SHEP-105) starts, mutes and ends the call it runs here
    // through shared "chat.callreq" = { pane, at, action: "start" | "mute" | "end" } (none: start or end).
    const req = shared("chat.callreq");
    if (req && req.pane === mine && req.at !== this.callReqAt && Date.now() - req.at < 5000) {
      this.callReqAt = req.at;
      if (req.action === "mute") { if (this.call) cx.timer.after(0, (cx) => { this.callMute(cx); }); }
      else if (req.action === "end" ? this.call : req.action === "start" ? !this.call : true) cx.timer.after(0, (cx) => { this.toggleCall(cx); cx.notify(); });
    }
    // The model picker's Restart (mods/chat-models): shared "chat.restartreq" = { pane, at, pick }.
    this.readControlChoice(shared("newspace.pick"), cx);
    this.readSettingsRestart(shared("chat.settings-restart"), cx);
    const rr = shared("chat.restartreq"), pk = this.pickKey();
    if (rr && pk && rr.pane === pk && rr.at !== this.restartReqAt && Date.now() - rr.at < 5000) {
      this.restartReqAt = rr.at;
      cx.timer.after(0, (cx) => { this.applyPick(rr.pick, cx); cx.notify(); });
    }
    const dr = shared("chat.discardreq");
    if (dr && pk && dr.pane === pk && dr.at !== this.discardReqAt && Date.now() - dr.at < 10000) {
      this.discardReqAt = dr.at;
      cx.timer.after(0, (cx) => this.openDiscard(dr, cx));
    }
    // The header's Terminal on a chat with no agent yet (pane-chat): start it, then show its
    // terminal. Shared "chat.startreq" = { pane, at }.
    const stq = shared("chat.startreq");
    if (stq && stq.pane === mine && stq.at !== this.startReqAt && Date.now() - stq.at < 5000 && this.phase === "fresh") {
      this.startReqAt = stq.at;
      cx.timer.after(0, (cx) => { this.startAgent(null, cx, true); });
    }
    // A file pane hands references to this draft. This never sends, replaces text or changes accounts.
    if (mine) {
      const spaceId = spaces().find(s => s.active)?.id;
      const targets = shared('workspace.chat-targets') ?? {};
      const account = this.profileName ?? agent.NAMES[this.kind] ?? 'Assigned agent';
      if (targets[mine]?.account !== account || targets[mine]?.space !== spaceId)
        setShared('workspace.chat-targets', { ...targets, [mine]: { space: spaceId, account, on: this.machine ?? null } });
      if (paneFocused && shared('workspace.chat-last')?.[spaceId] !== mine)
        setShared('workspace.chat-last', { ...(shared('workspace.chat-last') ?? {}), [spaceId]: mine });
      const queued = shared('workspace.file-references')?.[mine] ?? [];
      if (queued.length && !this.referencePending) {
        this.referencePending = true;
        cx.timer.after(0, cx => {
          const all=shared('workspace.file-references')??{}, current=all[mine]??[];
          const files=current.filter(r=>r.space===spaceId && Date.now()-r.at<60000).map(r=>({path:r.file,name:r.root&&r.file.startsWith(r.root+'/')?r.file.slice(r.root.length+1):r.file,image:attach.isImage(r.file),temp:false,reference:true,on:r.on??null}));
          const token=current.find(r=>r.token)?.token;
          if(token && this.box.value()===token.text) this.box.set_value(token.text.slice(0,token.start)+token.text.slice(token.end));
          this.addFiles(files); setShared('workspace.file-references',{...all,[mine]:[]}); this.referencePending=false;
          this.saveSoon(cx); holdKeys(this.areaKey()); this.box.focus(); cx.notify();
        });
      }
    }
    // Another mod sending a message as if typed here: shared "chat.sendreq" = { pane, at, text }.
    const sq = shared("chat.sendreq");
    if (sq && sq.pane === mine && sq.at !== this.sendReqAt && Date.now() - sq.at < 5000 && String(sq.text ?? "").trim()) {
      this.sendReqAt = sq.at;
      cx.timer.after(0, (cx) => { this.deliver({ id: `m${Date.now()}`, text: String(sq.text).trim(), files: [], quote: null }, cx); this.pinned = true; this.stick = true; cx.notify(); });
    }
    // Words put in the box for the person to send (the Inbox's "Merge HAT-1"): shared
    // "chat.prefillreq" = { pane, at, text }. What they had typed stays, below.
    const pq = shared("chat.prefillreq");
    if (pq && pq.pane === mine && pq.at !== this.prefillReqAt && Date.now() - pq.at < 10000 && String(pq.text ?? "").trim()) {
      this.prefillReqAt = pq.at;
      cx.timer.after(0, () => {
        const had = this.box.value().trim();
        this.box.set_value(had && !had.startsWith(pq.text) ? `${pq.text}\n\n${had}` : had || String(pq.text));
        this.box.focus();
      });
    }
    // The emoji row's pick (mods/chat-react): shared "chat.reactreq" = { pane, at, target, text, emoji }.
    // A thread asked for (the Tasks panel, the Inbox): shared "chat.threadreq" = { terminal,
    // task, title, space, at }; the coordinator chat in that space opens it.
    const tq = shared("chat.threadreq");
    if (tq && tq.at !== this.threadReqAt && Date.now() - tq.at < 5000 && (this.role === "coordinator" || this.role === "feature") && mine) {
      const tab = panes().find((p) => p.pane === mine)?.tab;
      const space = spaces().find((x) => x.tabs.some((t) => t.id === tab))?.id;
      // A worker runs as its coordinator's hc child, with no space of its own: its parent's chat
      // takes it; one whose parent shows no chat goes to the coordinator of the space asked.
      const parent = terminals().find((k) => k.address === tq.terminal)?.parent ?? null;
      const pc = parent && chatPane(terminals().find((k) => k.address === parent));
      const parentChat = Boolean(pc) && panes().some((p) => p.pane === pc && p.mod === "chat");
      if (parent === this.addr || (!parentChat && (!tq.space || tq.space === space))) {
        this.threadReqAt = tq.at;
        setShared("chat.threadack", tq.at);
        cx.timer.after(0, () => this.openThread(tq));
      }
    }
    const rq = shared("chat.reactreq");
    if (rq && rq.pane === mine && rq.at !== this.reactReqAt && Date.now() - rq.at < 5000) {
      this.reactReqAt = rq.at;
      cx.timer.after(0, (cx) => { this.toggleReaction(rq.target, rq.text, rq.emoji, cx); });
    }
    // In a call, the call takes the keyboard when the pane does.
    if (this.call && paneFocused && !this.callHadFocus) cx.timer.after(0, () => { if (this.call) this.callFocus.focus(); });
    this.callHadFocus = Boolean(this.call && paneFocused);
    this.alerts(cx);
    }
    const t = theme();
    const st = this.status() ?? null;
    if (st === "working" && this.lastWorking !== "working") this.workingSince = Date.now();
    if (st !== "working") this.stopping = false;
    this.lastWorking = st;
    const root = v_flex().id("chat").size_full().bg(t.background).text_color(t.foreground).text_size(13)
      .on_size_change((size, cx) => {
        const before = `${this.width}|${this.height}`;
        const measured = this.paneMeasured;
        this.paneSize(size);
        if (measured && before === `${this.width}|${this.height}`) return;
        if (this.pinned) this.stick = true;
        this.noteArea(null);
        cx.notify();
      })
      .on_mouse_move((e) => { if (e.bounds) this.noteArea(e.bounds); this.noteDrag(e.position); })
      // Where a press was, for the action buttons under messages (rows can't take handlers). A new press ends any selection.
      .on_mouse_down("left", (e) => { this.notePress(e); holdKeys(this.savedHistory?mine:this.areaKey()); this.pressWin = e.position; this.keepIcons = null; this.pressing = true; this.pressMoved = false; if (e.bounds) this.noteArea(e.bounds); })
      .on_mouse_up("left", () => { this.pressing = false; })
      // Files dropped anywhere on the chat go with the next message.
      .when(!this.savedHistory,el=>el.on_drop((e, cx) => { this.addFiles(attach.paths(e.paths ?? [])); this.saveSoon(cx); this.box.focus(); cx.notify(); }));

    if(this.savedHistory){
      root.child(h_flex().flex_none().h(38).px(12).gap(8).items_center().border_b(1).border_color(t.border)
        .child(div().text_color(t.dim).text_size(12).child("View only · Saved conversation"))
        .child(div().flex_1())
        .child(this.button("history-find","Find",null,"secondary",t,cx=>this.openFind(cx))));
      if(this.chatRead?.error&&!this.conv)return root.child(this.notice(t,"Saved conversation unavailable",this.chatRead.error,[this.button("history-refresh","Retry",null,"secondary",t,cx=>this.refreshChat(cx))]));
      if(this.chatRead?.error||this.earlierError)root.child(h_flex().flex_none().px(12).py(6).gap(8).items_center().text_size(12).text_color(t.blocked)
        .child(div().flex_1().child(this.chatRead?.error?"The recording changed or could not be read. Showing the last verified messages.":"Earlier history could not be verified. Search results are partial."))
        .child(this.button("history-refresh","Retry",null,"secondary",t,cx=>this.refreshChat(cx))));
    }
    const review = this.savedHistory ? null : this.reviewReady(t);
    if (this.addr && !this.endedAssistant && this.phase !== "ended") root.child(this.refreshBar(t, review));
    else if (review) root.child(h_flex().h(34).flex_none().px(10).items_center().child(div().flex_1()).child(review));

    // Starting (or the new agent's log not there yet): the person's message shows at once.
    const starting = (this.phase === "starting" || (this.phase === "finding" && this.role && !this.path)) && this.pending.length > 0;
    if (this.phase === "fresh") {
      return root.child(this.fresh(t)).child(this.composer(t, null, cx)).child(div().flex_none().h(12));
    }
    if (!this.addr && !starting && !this.savedHistory) return root.child(this.notice(t, WORDS.noAgent, WORDS.noAgentBody, [
      this.button("chat-close", "Close", null, "secondary", t, () => this.closeSelf())]));
    // A thread whose worker ended before its conversation was read: the same quiet words.
    if (this.phase === "ended" && this.companion) return root.child(this.notice(t, WORDS.agentEnded, null, [
      this.button("chat-close-view", "Close view", null, "secondary", t, () => this.closeSelf())]));
    if (this.phase === "ended" && this.thread) return root.child(this.notice(t, WORDS.taskEnded, "No saved conversation is available.", [
      ...(this.taskKey && !this.taskActionsAmbiguous() ? [this.button("chat-resume", this.resuming ? WORDS.resuming : "Resume",null, "primary", t, (cx) => this.resumeTask(cx))] : []),
      this.button("chat-close", this.inner ? "Back to tasks" : "Close", null, "secondary", t, () => this.closeSelf())]));
    if (this.phase === "ended" && !this.swapping && this.endedAssistant) return root.child(this.notice(t, WORDS.assistantEnded, WORDS.assistantEndedBody, [
      this.button("chat-restart-assistant", this.restarting ? WORDS.restarting : "Restart Assistant", null, "primary", t, (cx) => this.restartAssistant(cx)),
      this.role && this.role!=='feature'
        ? this.button("chat-new-assistant", "Start a new one", null, "secondary", t, (cx) => { this.startFresh(); cx.notify(); })
        : this.button("chat-close", "Close chat", null, "secondary", t, () => this.closeSelf())]));
    if (this.phase === "ended" && !this.swapping) return root.child(this.notice(t, WORDS.agentEnded, null, [
      this.button("chat-close", "Close chat", null, "secondary", t, () => this.closeSelf())]));
    const open = this.button("chat-open-terminal", WORDS.openTerminal,"mods/workspace-chrome/terminal.svg", "primary", t, () => this.toTerminal());
    if(this.machine&&this.phase==="unsupported"&&!this.historical&&this.conv)root.child(h_flex().px(10).child(this.button("chat-reopen-remote",this.remoteReopening?"Reopening…":"Reopen conversation",null,"primary",t,cx=>this.reopenRemoteChat(cx))));
    if(this.machine&&this.phase==="unsupported"&&!this.historical&&!this.conv)return root.child(this.notice(t,"Remote conversation is not ready",this.remoteError??"The agent is not verified. Your draft is kept; reopening never sends it.",[
      this.button("chat-reopen-remote",this.remoteReopening?"Reopening…":"Reopen conversation",null,"primary",t,cx=>this.reopenRemoteChat(cx)),open])).child(this.composer(t,this.status(),cx));
    if (this.phase === "unsupported"&&this.role==='feature'&&!this.conv) return root.child(this.notice(t,this.resumeMissing?'Couldn’t resume this conversation':'Feature Assistant is stopped',this.resumeMissing?'The saved session was not found. No new conversation was started.':'Resume its saved conversation with its original account.',[
      this.button('chat-resume-feature','Resume Feature Assistant',null,'primary',t,()=>{if(this.presentationBlocked?.())return;if(this.alternatePresentation){toast({title:"Open Terminal",body:"Open Terminal to change or restart this agent.",level:"info"});return;}featureRequest(this.feature,null,null,'resume');})]));
    if (this.phase === "unsupported"&&!this.conv) return root.child(this.notice(t, this.resumeMissing ? "Couldn’t resume this conversation" : WORDS.unsupported,
      this.resumeMissing ? "Codex couldn’t find the saved session in its original account. Open Terminal to inspect the error." : WORDS.unsupportedBody, [open]));
    if (this.phase === "none") return root.child(this.notice(t, WORDS.notFound, WORDS.notFoundBody, [open]));
    if (this.phase === "history-unavailable") return root.child(this.notice(t, "Retained conversation unavailable",
      "Codex’s saved history segments could not be verified. Open Terminal to see the conversation from Codex itself.", [open]));
    if ((this.phase === "finding" && !starting) || this.phase === "ended") return root.child(this.notice(t, this.swapping ? WORDS.restarting : this.thread && this.chatRead?.error ? "Recorded conversation unavailable" : WORDS.opening, null));

    this.syncPaneZoom();
    // An Assistant's chat: its tasks' workers' asks, before the rows (their live rows say so).
    this.wasks = this.savedHistory?[]:this.workerAsks(cx);
    this.asyncAsks = this.savedHistory?[]:this.asyncCodexAsks();
    const codexQuestion = this.savedHistory ? null : this.codexCard();
    this.codexCards.keep(codexQuestion ? [codexQuestion.id] : []);
    // Secrets asked for: this agent's, and its workers' (shown with their asks); another machine's
    // agents using one are answered from here (secrets.js serveRemote()).
    this.sasks = this.addr && !this.historical ? this.secretCards.items(this.addr) : [];
    this.secretCards.prepare([...this.sasks, ...this.wasks.filter((a) => a.secret).map((a) => a.secret)], cx);
    if(!this.savedHistory)secrets.serveRemote(terminals());
    if (this.focusSecret) {
      const ask = this.sasks.find((a) => !a.kept) ?? this.wasks.find((a) => a.secret)?.secret;
      if (Date.now() - this.focusSecret > 5000) this.focusSecret = null;
      else if (ask && this.secretCards.ready(ask)) { this.focusSecret = null; const presentation=this.presentationState?.().token ?? null; cx.timer.after(0, () => {if(this.presentationCurrent?.(presentation)!==false)this.secretCards.focus(ask);}); }
    }
    if (this.heightsColumn !== this.column() || Math.abs(this.heightsFor - this.width) > 1 || (this.heightsZoom ?? 1) !== zoomOf()) {
      this.heights.clear(); this.measuredAt.clear(); this.heightsFor = this.width; this.heightsColumn = this.column(); this.heightsZoom = zoomOf(); this.measureGen++;
    }
    const prepared=this.prepareHistory(t,cx);
    if(prepared&&this.presentationTrace){
      const trace=this.presentationTrace;this.presentationTrace=null;trace.mark("description-ready");
      cx.timer.after(0,()=>{if(!this.historyClosed)trace.finish("ready");});
    }
    if(!prepared)return root.when(this.finding,el=>el.child(this.findBar(t,[])))
      .child(this.notice(t, this.thread && this.preparationError ? "Could not prepare the conversation" : WORDS.opening, this.error??null)).child(this.composer(t,st));
    this.restoreSwitchView(mine, prepared, cx);
    const {rows,keys,sizes,index:rowIndex}=prepared;
    const paintedPermissions = new Map([["authority",this.decisionRevision]]);
    const event=fn=>this.historyEvent(prepared,fn);
    // Scrolling/hover remain available while replacement rows are prepared.
    // Actions and measurements still require the exact current presentation.
    const viewport=fn=>(...args)=>{if(this.history?.snapshot===prepared&&this.historyVisible(prepared))return fn(...args);};
    // First-seen times this render found (seenAt()), shared once it's done; the newest 60 kept.
    if (this.seenNew && !this.seenFlush) {
      this.seenFlush = true;
      cx.timer.after(0, () => {
        const all = { ...(shared("chat.cardseen") ?? {}), ...this.seenNew };
        this.seenNew = null; this.seenFlush = false;
        setShared("chat.cardseen", Object.fromEntries(Object.entries(all).sort((a, b) => b[1] - a[1]).slice(0, 60)));
      });
    }
    // A publish the registry doesn't list yet: read it again in a few seconds.
    if (prepared.pendingArts || prepared.hasArtifacts && !this.arts) {
      this.loadArts(cx);
      if (!this.artsTick) { this.artsTick = true; cx.timer.after(3500, (cx) => { this.artsTick = false; this.historySourceRevision=(this.historySourceRevision??0)+1; cx.notify(); }); }
    }
    // Find: the current match's row comes into view once per step.
    this.syncFind(prepared);
    const found = this.finding&&prepared.findQuery===this.findQuery() ? prepared.found : [];
    const current = found.length ? this.findRow(found) : null;
    if (this.findJump && current) { this.findJump = false; this.pinned = false; this.reanchor=false; this.scroll.scroll_to_item(current.index, "center"); }
    const lit = found.length?prepared.lit:new Set();
    this.needViews(this.files.filter(f=>f.image).map(f=>f.path),cx);
    if(this.mediaSnapshot!==prepared){
      this.mediaSnapshot=prepared;
      cx.spawn(async cx=>{
        for(let i=0;i<prepared.paths.length;i+=8){
          if(this.history?.snapshot!==prepared||this.historyClosed)return;
          this.needViews(prepared.paths.slice(i,i+8),cx);await cx.sleep(0);
        }
        for(const row of prepared.artifacts){
          if(this.history?.snapshot!==prepared||this.historyClosed)return;
          this.needPeeks([row],cx);await cx.sleep(0);
        }
      });
    }
    // What sits under the list (an ask card, the working line) changes its height: stay on the newest.
    const below = `${this.asks.length}|${this.sasks.map((a) => a.name + (a.kept ? "+" : "")).join(",")}|${this.wasks.map((a) => a.id).join(",")}|${[this.addr, ...this.workerTasks().keys()].map((a) => openCard(a)?.id).filter(Boolean).join(",")}|${st}|${this.focused}|${this.queue.length}|${Boolean(this.call)}|${this.files.length}|${Boolean(this.quote)}`;
    if (below !== this.below) { this.below = below; if (this.pinned) this.stick = true; }
    this.follow_bottom(rows);
    // Following the newest, the list sits at its end: the scroll position is exactly that.
    if (this.pinned && this.listH) this.scrollTop = Math.max(0, prepared.total - (this.listH - 8));
    this.prepareLinkedMarkdown(rows,t,cx,rowIndex);
    const body = rows.length === 0
      ? this.notice(t, "No messages", this.savedHistory?"No messages are recorded in this conversation.":"Write to the agent below.")
      : v_flex().relative().flex_1().min_h(0).pt(8)
        .id("chat-body")
        .on_size_change(viewport((size, cx) => {
          const was = this.listH, h = unzoom(size.height);
          this.listH = h;
          if (was && Math.abs(was - h) > 0.5 && this.pinned) { this.stick = true; cx.notify(); }
        }))
        // How far down the list a press was, for the action bands (rows take no handlers).
        .on_mouse_down("left", (e,cx) => this.noteHistoryPress(prepared,e,cx,paintedPermissions))
        // Hover repaint follows message boundaries; moving within a long reply does not remeasure it.
        .on_mouse_move(viewport((e, cx) => {
          const row=rows[prepared.geometry.at((this.scrollTop??0)+unzoom(e.local_position?.y??0))];
          const b=row?.bar?.of??row?.blk??row?.of??row?.id??null;
          if (b !== this.hoverBand) { this.hoverBand = b; cx.notify(); }
        }))
        .on_hover((hovered, cx) => { if (!hovered) { this.hoverBand = null; cx.notify(); } })
        .on_scroll_wheel(viewport((e, cx) => {
          this.permissionPress = null;
          const y = e.delta?.y ?? 0;
          // Where the list is scrolled to, as near as known (the list doesn't say): wheel moves it.
          const movement = viewportScroll(this.scrollTop, y, prepared.total, Math.max(0, (this.listH ?? 0) - 8));
          this.scrollTop = movement.offset;
          // Scrolling up to read stops following the newest; back at the bottom follows again.
          if (y > 0 && this.pinned) { this.pinned = false; cx.notify(); }
          if (y < 0 && !this.pinned && movement.bottom) { this.pinned = true; cx.notify(); }
          if (y > 0 && (this.range?.start ?? 9) <= 1) this.loadEarlier(cx);
        }))
        .child(v_virtual_list("chat-rows", rows.length, sizes, (i) => rows[i].id, (range) => {
          return inRender(()=>{
            // A deferred frame owes the host one element per requested row even
            // after a newer snapshot commits. Painting is not an approval action.
            const presentation = this.presentationState?.();
            if(!this.historyVisible(prepared,presentation))return Array.from({length:range.end-range.start},(_,j)=>
              div().w_full().h(sizes[range.start+j]).overflow_hidden());
            const context = this.historyContext(presentation);
            const permissionCurrent = paintedPermissions.get("authority")===this.decisionRevision&&this.permissionContextCurrent(prepared,presentation,context);
            const paintPermission = this.permissionPaint(prepared,permissionCurrent,presentation);
            if(this.historyCurrent(prepared,presentation,context)){
              this.range = range;
              if (rows.length && !(range.end > range.start)) this.blank = true;
              // Only the current layout may update the scroll estimate.
              const top = prepared.geometry.sum(range.start);
              if ((this.scrollTop ?? 0) < top || (this.scrollTop ?? 0) >= top + (sizes[range.start] ?? 0)) this.scrollTop = top;
            }
            return rows.slice(range.start, range.end).map((x, j) => {
              try {
                const flash = this.flash && (x.id === this.flash.id || String(x.id).startsWith(`${this.flash.id}:`));
                const {presented,live} = paintPermission(x);
                if (x.permission) {
                  // Row eligibility is for a mouse press; the most recent paint
                  // of any strip in the same card is for its keyboard sink.
                  paintedPermissions.set(x.id,live);
                  paintedPermissions.set(x.blk,live);
                  if (presented.s.ctls) paintedPermissions.set(`${x.id}:actions`,presented.s.ctls.filter(c=>!c.disabled&&c.fn).map(c=>c.id));
                }
                return div().relative().w_full().h(sizes[range.start + j]).overflow_hidden()
                  // Find: rows with matches tinted, the current one more.
                  .when(lit.has(x.id), (el) => el.child(div().absolute().inset_0().rounded(10).bg(t.accent + (current?.id === x.id ? "38" : "14"))))
                  // Ids carry the width's generation, as the measurer's do: a reply's words keep the
                  // width they were first laid out at, so after a resize (a restart's first narrow
                  // frames) they'd stay narrow and tall, spilling under the next row.
                  .child(this.row(presented, t, `v${prepared.generation}-${prepared.revisions?.get(x.id)?.revision??0}-`))
                  .when(Boolean(flash), (el) => el.child(div().id(`flash-${x.id}`).absolute().inset_0().rounded(10).bg(t.accent + "26")
                    .opacity(this.flash.on ? 1 : 0).transition("opacity", { duration: 1100, easing: "ease-out" })));
              } catch (e) {
                if (!this.inner || !this.thread) throw e;
                this.reportTaskChatFailure("A Chat message could not be displayed.", cx);
                return div().w_full().h(sizes[range.start + j]).overflow_hidden().child("Chat message unavailable.");
              }
            });
          });
        })
          .track_scroll(this.scroll).size_full()
          .on_item_secondary_click(event((key,e,cx)=>{const row=rowIndex.get(key);this.clipboardMenu("reply",e,cx,this.clipboardText(row));}))
          .on_item_click((key,cx) => this.historyRowClick(prepared,key,cx,sizes,paintedPermissions)))
        .child(Scrollbar.vertical("chat-rows").absolute().inset_0())
        .child(this.measurer(rows, keys, t))
        // Cards' controls measured (strips.js hit()), and where question cards' keys come in.
        .child(strips.measure(t, prepared.strips, this.cardW, (cx) => cx.notify(), unzoom)
          .child(div().id("mw-accept").flex_none().on_size_change((size, cx) => { const w = unzoom(size.width); if (this.cardW.get("accept") !== w) { this.cardW.set("accept", w); cx.notify(); } })
            .child(this.acceptButton(false))))
        .child(this.cards.sink("own",ask=>this.historyKeyCurrent(prepared,ask,this.cards,paintedPermissions)))
        .child(this.workerCards.sink("worker",ask=>this.historyKeyCurrent(prepared,ask,this.workerCards,paintedPermissions)))
        .child(this.codexCards.sink("codex",ask=>this.historyKeyCurrent(prepared,ask,this.codexCards,paintedPermissions)))
        .child(this.asyncCards.sink("codex-async",ask=>this.historyKeyCurrent(prepared,ask,this.asyncCards,paintedPermissions)))
        .when(!this.pinned, (el) => {
          // Scrolled up: a card waiting below what's shown is pointed to; else the newest.
          const below = prepared.cards.filter(i=>i >= (this.range?.end??rows.length));
          const label = questionsBelow(below.length);
          return el.child(h_flex().absolute().bottom(10).left(0).right(0).justify_center()
            .child(h_flex().id("chat-latest").h(26).px(10).gap(5).items_center().rounded(13).cursor_pointer()
              .bg(t.popover).border_1().border_color(t.border).shadow_md().text_size(12).text_color(t.muted)
              .hover((s) => s.text_color(t.foreground))
              .on_click(event((_e, cx) => {
                if (below.length) this.scroll.scroll_to_item(below[0], "center");
                else { this.pinned = true; this.stick = true; }
                cx.notify();
              }))
              .when(below.length > 0, (el) => el.child(div().size(6).flex_none().rounded(3).bg(red())))
              .child(svg("mods/workspace-chrome/chevron-down.svg").size(12).flex_none()).child(label)));
        });
    return root
      .when(this.finding, (el) => el.child(this.findBar(t, rows)))
      .child(body)
      .when(Boolean(this.error), (el) => el.child(div().flex_none().px(18).py(4).text_size(12).text_color(t.blocked).truncate().child(this.error)))
      .when(!this.savedHistory,el=>el.child(this.statusLine(t, st) ?? div())
      .child(this.callBar(t) ?? div())
      .child(this.queued(t) ?? div())
      .child(this.background(t, st, cx) ?? div())
      .child(this.composer(t, st)))
      .child(div().flex_none().h(12));
  }

  queueMeasurement(measurement, cx) {
    if (this.historyClosed) return;
    const pending = this.measurementPending ??= new Map();
    pending.set(measurement.key, measurement);
    this.scheduleMeasurements(cx);
  }

  scheduleMeasurements(cx) {
    if (this.measurementTask || !this.measurementPending?.size || this.historyClosed) return;
    this.measurementTask = cx.timer.after(0, cx => {
      this.measurementTask = null;
      inRender(() => this.flushMeasurements(cx));
    });
  }

  flushMeasurements(cx) {
    if (this.historyClosed) return;
    const pending = this.measurementPending, checked = new Map();
    const textWidth = Math.max(240, Math.floor(Math.min(this.width, this.column()) * 0.8)) - 24;
    let visits = 0, changed = false;
    for (const [key, m] of pending) {
      if (visits++ === 64) break;
      pending.delete(key);
      if (m.generation !== this.measureGen || m.revision !== (this.rowRevisions?.get(m.row.id)?.revision ?? 0)) continue;
      if (this.heights.get(key) === m.height) continue;
      // Geometry only: fresh session checks are shared within this batch,
      // never retained for a press or permission action after it returns.
      if (m.prepared) {
        if (!checked.has(m.prepared)) checked.set(m.prepared, this.historyCurrent(m.prepared));
        if (!checked.get(m.prepared)) continue;
      }
      if (pendingMarkdownHeight(m.row, m.height, textWidth)) continue;
      if (!this.measuredAt.has(key)) this.measuredAt.set(key, Date.now());
      this.heights.set(key, m.height);
      this.history?.snapshot?.measure(m.row.id, key, m.height, this.measuredAt.get(key));
      this.preparingHistory?.measure(m.row.id, key, m.height, this.measuredAt.get(key));
      changed = true;
    }
    if (changed) {
      if (this.pinned) this.stick = true;
      if (this.anchor && Date.now() < this.anchor.until) this.reanchor = true;
      cx.notify();
    }
    this.scheduleMeasurements(cx);
  }

  // Rows not measured yet, drawn once out of sight at the list's width; their heights go to
  // the list, which then places every row exactly. Those near what is shown go first.
  measurer(rows, keys, t) {
    // Preserve the readable snapshot while its successor prepares. Hidden
    // native layouts can wait for that commit instead of competing with it.
    if(this.history?.busy)return div();
    const near = this.anchor && Date.now() < this.anchor.until
      ? Math.max(0, (this.history?.snapshot?.positions.get(this.anchor.id)??-1))
      : this.range ? this.range.start : rows.length - 1;
    // Rows never measured, nearest first; and, measured again, the rows on screen and those
    // measured in the last few seconds: markdown can lay out a moment after its first frame (a
    // long message first measures as one line), so a height is never taken once and kept.
    const generation = this.measureGen;
    const prepared=this.history?.snapshot?.rows===rows?this.history.snapshot:null;
    const now = Date.now();
    const order = this.history?.snapshot?.rows===rows
      ? this.history.snapshot.measureOrder(near,now,this.measuredAt)
      : measureOrder(rows,keys,this.heights,this.measuredAt,near,now);
    const revisions = new Map(order.map(i => [i, this.rowRevisions?.get(rows[i].id)?.revision ?? 0]));
    return div().absolute().top(0).left(0).w(this.width).h(0).overflow_hidden().opacity(0)
      .child(v_flex().w_full().flex_none().children(order.map((i) => div().id(`m${this.measureGen}-${keys[i]}`).flex_none().w_full()
        .on_size_change((size, cx) => {
          // Size callbacks can arrive after a pane resize or a fold toggle. They
          // belong to the layout that created them, never the current cache.
          if (generation !== this.measureGen || revisions.get(i) !== (this.rowRevisions?.get(rows[i].id)?.revision ?? 0)) return;
          const h = measuredHeight(this.heights.get(keys[i]), unzoom(size.height));
          if (h === undefined) return;
          if (this.heights.get(keys[i]) === h) { this.measurementPending?.delete(keys[i]); return; }
          // Native callbacks collect plain geometry. One deferred batch shares
          // the expensive fresh context check and publishes one invalidation.
          this.queueMeasurement({key: keys[i], row: rows[i], height: h, prepared,
            generation, revision: revisions.get(i)}, cx);
        })
        // Its words' ids carry the width's generation too, as the list's rows do: kept from an older width, a
        // reply measured at the wrap it first had there (shorter or taller than drawn: the next row over it, #775).
        .child(this.row(rows[i], t, `m${this.measureGen}-${this.rowRevisions?.get(rows[i].id)?.revision??0}-`)))));
  }
}
