# Native Chat rendering — phase 1 (SHEP-84)

## Cause and scope

Accepted baseline `de77c3d2` (SHEP-81, 3.1.35) matches the installed Chat
source and its copied core modules on the development machine. The installed
window is herdr-app 0.1.16. Local `main` had 14 AGENTS.md-only commits and was
20 commits behind accepted main; those notes remain on local `main`.

`herdr-task list --all --read-only --json` returns full task records, including
`report` (text, percentage, remaining minutes), `live[].status`, and subagents
(`herdr_task/output.py`). Chat's eight-second task reader already retained
byte-identical results, but a change to **any** field replaced `spaceTasks`.
The native `historyContext()` compared that array by reference (and also
compared the folder's task array by reference). A normal worker progress update
therefore cancelled in-flight preparation, invalidated existing row callbacks,
queued an entire `newsPlan` / `rowPlan` / key / height-estimate pass and committed
a replacement timeline. Every commit requested bottom-follow when pinned.
The task's progress text is not the historical task-news text; this work was
not required to display it. The old poll notification signature also missed
some genuine changes, such as a title or Ready summary.

The fix keeps full task records for suggestions, task tags and Review, but
separates link/route/worker binding dependencies from news dependencies. New
objects with equivalent presentation are equal; unrelated progress, remaining
time, helper state and terminal status do not change either signature. The
actual task news depends on its owning space and Feature, relevant event
moments, title/summary, exact task route, Ready/Needs state and worker addresses
used for asks. The worker's own Chat has no Assistant news join. Task metadata
is projected on successful reads, outside the render loop.

An isolated news change is a source revision, not a new layout or permission
context. If the event IDs and times still match, only the affected rows and
measurement keys are replaced. Other rows, positions, measured heights,
settling timestamps and linked-Markdown revision survive; no new bottom-follow
is requested for unchanged geometry. An equivalent news result retains the
existing snapshot. Insertions/removals/moved news, Find, changed links or worker
routing, and simultaneous log/card changes use the existing cooperative full
planner. Old task-news clicks are refused during a real news transition; the
rest of the still-current snapshot remains interactive. Permission request,
policy, exact route, frame and payload checks remain in place.

The virtual list keeps its `chat-rows` identity, domain row IDs and retained
scroll handle. `measureGen` changes only for width/column/zoom or blank-list
recovery. Retained Markdown uses width, content revisions and task mention
names rather than task progress (the existing linked-Markdown planner); the
news-only pass preserves that revision. A real message/stream edit still uses
the Conversation source revision and exact text revision; command/tool
activity in the conversation, own agent status, card revisions, screens, and
media continue through the existing paths. Another measured invalidation was
`pull()` advancing the byte offset through log records the reader omitted:
`conv` stayed immutable but `end` invalidated history and linked Markdown. The
byte cursor remains part of read-transaction checks, not presentation identity.
No poll was delayed. The existing
refocus logic protects a selection, Find and the permission keyboard sink;
no-op task changes do not clear them. Actual viewport or geometry changes
still follow the existing anchor and pin behavior.

## Reproduction

From repo root: `bun test service/chat-task-timeline.test.ts -t 'worker-only snapshots retain|visible ready-row change'`.
Replay the same fixture and test harness against a clean archive of the accepted
commit for the failing-before check. No private log or live request is read.
The following counts are from five decoded task-only snapshots in the synthetic
160-message fixture; each update includes a render request. One row already
has a settled measurement. Each case explicitly invokes the deferred list
callback (both current and retained frame), measurer, and refocus methods.

| Case | History commits | Key preparations | Height estimates | Bottom requests (pinned) |
| --- | ---: | ---: | ---: | ---: |
| Assistant (519 rows), before → after | 5 → 0 | 2,595 → 0 | 2,590 → 0 | 5 → 0 |
| Feature Assistant (519 rows), before → after | 5 → 0 | 2,595 → 0 | 2,590 → 0 | 5 → 0 |
| Worker (517 rows), before → after | 5 → 0 | 2,585 → 0 | 2,580 → 0 | 5 → 0 |

Unpinned cases have the same preparation counts and no bottom requests; the
snapshot, range, row keys, scroll handle, settled measurement and actions stay
current after the fix. All cases keep their layout generation. Explicit
visible-row paint calls (60) and hidden measuring-row draws (40, intentionally
unsettled fixture rows with no host size callbacks) are unchanged. This is
not a claim that the host stops painting on notifications. A Ready → Deferred
change on an existing line prepares 1 instead of 521 keys, makes no new height
estimates rather than 521, retains 520 of 521 row objects, and requests no
bottom-follow rather than one. All eight before assertions fail; after they
pass. Three bookkeeping-only tail reads on the actual `pull()` path prepared 1,557
keys/estimates (Assistant/Feature) or 1,551 (worker), and requested bottom-follow
three times when pinned. With the byte cursor removed from presentation
identity they prepare zero keys/estimates and request zero scrolls; the read
cursor still advances and the same Conversation remains published. The
worker's folder-task reader is loaded on discovery, not periodically
like an Assistant's space list; the worker fixture exercises the same native
history invalidation when task metadata is refreshed.

`test/fixtures/chat-task-timeline-native.js` with `herdr-app check --print-spec`
materializes the same native code (inert Chat prototype, not `Chat.init()`).
The two Assistant variants retain the snapshot for a progress update and
replace one key when Review disappears; the worker has no news or Review.
This is eager materialization, not native pixels, focus or deferred-list
interaction. Actual branch pixels and frame timing require a later authorized
installation; the live window was not modified.

## Phase 2 — web parity follow-up

- `service/compat.ts:newsKey` hashes a global task list, including each status
  and event time, but not title/summary; `service/main.ts` calls
  `chats.refreshAll()` across all followed conversations when it differs.
  Scope this to each chat's effective news, link and request inputs (including
  the Feature and exact folder); include genuine title/summary changes and
  distinguish worker progress from visible events. Add scoped replay tests.
- `service/live.ts` already suppresses byte-identical serialized chat events;
  retain that guard. It still prepares a full `compat.chat` for each watcher
  before comparing. Measure wasted preparation separately from socket traffic.
- `web/src/kernel.ts` replaces a whole Chat on each received `chat` event;
  `web/plugins/chat/client.tsx:Messages` is memoized on the whole Chat and
  outbox, then sorts, joins and groups all messages. Preserve equal message
  records by ID, isolate activity/footer props and per-chat outbox selection,
  and compare effective row presentation rather than disabling refreshes.
- Verify stable keyed bubbles/quiet rows and Markdown selections, real stream
  edits and card actions, `StickToBottom`'s resize observer, unread counter,
  and anchor behavior at phone and desktop widths with a pushed fixture.
  A resize or an inserted/removed news line can legitimately change geometry;
  do not equate a WebSocket event with a visible blink.

No web behavior, policy, command execution or synchronization was changed here.
