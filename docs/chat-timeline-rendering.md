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

## Phase 2 — web parity (SHEP-85)

Accepted base: `4357f058` (SHEP-84). Native source is unchanged by this phase.
The native timeline tests and the inert native materialization check are still
applicable. No app was installed, no second window was started, and no live
conversation or approval was read or sent for proof.

### Root causes and targeted changes

- A global task-news fingerprint caused every followed conversation to prepare
  a new chat when an unrelated space changed state. It omitted genuine title
  and Ready-summary edits. `Live.setSnapshot` now refreshes a watcher only when
  its projected news, routes, link titles or copied worker request inputs
  differ. The projection and actual news rendering share the space/Feature
  scope. Ordinary progress reports, usage and ETA are not news. Worker address
  bindings are deliberately conservative across spaces because old agent-to-agent
  messages can use those addresses to resolve sender names. New watches and
  changed terminal mappings still get a fresh full chat, and actual ask/screen
  notifications still use their existing refresh path.
- The existing exact-wire comparison was defeated by fresh `Date.now()` values
  for model telemetry and undated live cards/jobs on every projection. Model
  observations now use the supplied session/terminal time; undated cards use a
  stable first-observed time (not a new fabricated event on each refresh).
  Attention and secret observations likewise keep their time until the request
  disappears. Terminal status changes now count even if the report text does
  not change.
- The browser previously replaced the entire Chat on receipt, sorting and
  grouping its history again and rendering every bubble. `retainChat` retains
  equal decoded records by unique ID within the same history and compares every
  field, including request hashes and changed tool results. Equal snapshots are
  also retained. The list's memo boundary now depends on its actual timeline
  inputs and its own outbox; footer-only changes no longer prepare its history.
  Bubbles and quiet lines retain their rendering when their inputs are unchanged.
  Cards and artifact supersession still have access to their relevant Chat
  context; the artifact view no longer subscribes on non-artifact messages.
- Opening a tools row fetched its steps once. A later ordinary command or
  result in that same row updated the summary but left the expanded view stale.
  The service now advertises result availability, and an already open row
  shows changed steps immediately and fetches their output on revision changes.
  An older response cannot overwrite a newer answer. No polling interval was
  increased and no command execution or approval rules were changed.

### Reproduce and interpret

`bun test service/chat-stability.test.ts service/news-key.test.ts
web/src/chat-state.test.ts service/news-timestamps.test.ts` exercises the real
Compat/Live projection and client reconciliation. The same three service
regressions fail on the accepted base and pass here; five replay iterations
with unrelated status changes cause 12 full chat preparations before and zero after.
The actual Ready summary update prepares only the owning Assistant; a Feature
Ready transition prepares its Assistant and that Feature, not the worker.

The loopback `test/fixtures/chat-stability-web.ts` uses the real service adapter
and Live transport with synthetic readers, terminals and inert action routes.
Serve a real Vite build on a fresh loopback port; open `/?place=fixture` with
`herdr-browser`, obtain its CDP URL, and run:

```sh
bun test/fixtures/chat-stability-browser.ts "$CDP" "$URL" "$SHOTS" assert
# On a fresh fixture (different port), exercise real changes:
bun test/fixtures/chat-stability-interactions.ts "$CDP" "$URL" "$SHOTS" assert
```

For a count-only instrumented build, archive each tested commit into a scratch
folder (copy the new fixture into the base archive), link its `node_modules`,
and insert `;((globalThis as any).__chatMetrics ??= {plans:0,bubbles:0}).plans++`
just before `const shown: Item[] =` and the same expression with `.bubbles++`
before `const you = msg.who === 'you'` in `web/plugins/chat/client.tsx`. Build
there; do not ship the counters. Use `observe` for the before replay. Each
role and width receives three report changes, three other-space status changes
and three forced duplicate publications. Metrics count full Compat projections
(including the intentionally forced duplicates), list plan executions and
Bubble function calls, not paint events. DOM observations independently count
removed/added message elements, replaced Markdown descendants, retained nodes,
selection, scroll offset and populated animation-frame samples. Real sidebar
progress remains visible.

| Role / width | Full chat projections | List plans | Bubble calls |
| --- | ---: | ---: | ---: |
| Assistant, desktop | 6 → 3 | 6 → 0 | 366 → 0 |
| Assistant, phone | 5 → 3 | 5 → 0 | 305 → 0 |
| Feature, desktop | 5 → 3 | 5 → 0 | 305 → 0 |
| Feature, phone | 5 → 3 | 5 → 0 | 305 → 0 |
| Worker, desktop | 5 → 3 | 7 → 0 | 422 → 0 |
| Worker, phone | 5 → 3 | 5 → 0 | 300 → 0 |

Totals: 31 → 18 projections (the remaining 18 were expressly requested by
fixture controls), 33 → 0 list plans and 2,003 → 0 bubble calls. The desktop
worker can have another chat mounted beside it, so client counters count both.
Across all six cases, both builds removed/added zero message elements, retained
the selected text and scroll offset, and had no empty chat frame (448 baseline
and 455 branch animation-frame samples in the final replay). A frame sample
checks that the scroller contains message elements, not GPU paint timing.

Browser tests exercise Assistant, Feature Assistant and worker, desktop at
1280×800 and phone at 390×844. On meaningful updates the Ready summary and
Review control change, open tool output grows, the working line changes, stream
text grows, new replies follow a pinned viewport or increment Latest while
away, a focused unsent draft and its selection survive, and reconnect keeps the
conversation. Permission request replacement and secret cards are synthetic,
not real decisions. The existing `chat-permission-browser.ts` fixture also
passed duplicate press, copied view, resize, delayed result, reconnect,
cancel, failure, expiry, replacement and closure (six inert information
requests; zero decisions). The baseline already retained DOM nodes and selection for
the tested no-op sequence; the fix eliminates unnecessary preparation and
renders, rather than claiming every original update visibly blinked.

Remaining boundaries: the service can still prepare a chat when an actual log
notification occurs; this is necessary for mutable streamed records and must
not be skipped by reference identity. Ordinary output changes may legitimately
change a row's height. Actual native hardware repaint/scroll behavior, the
physical phone keyboard, fleet/machine synchronization, unrelated asynchronous
command execution, and broad virtual-list redesign are outside this phase.
