# Develop Yurherdr

```text
layouts/shepherdr.json   the layout (two live blocks shipped blank: tasks-thread-term, artifacts-view-body)
mods/<name>/             the bundled mods, installed as they are (names fixed: data/<mod> state follows them)
lib/                     shared modules, one source each; bin/sync-shared copies them into the mods in lib/COPIES
lib/addons.json          the add-ons: mods, blocks, keys, helpers, needs, web plugins (docs/addons.md)
lib/features.json        every feature: its Herdr side, its web side and its shared logic (CI checks all three)
core/                    the logic the mods and the service share (plain JS; copied into mods by bin/sync-shared)
service/                 the always-on service (Bun): the web app's API, background work, tailnet sharing (docs/web.md)
web/                     the web app (React, Vite, Tailwind; 2.1's design): src/, plugins/, shared/
bin/shepherdr            the installer (install, update, uninstall, doctor); ./install.sh runs it
bin/                     herdr-secret, herdr-browser, herdr-browser-view, sync-shared (installed to the app's bin/)
mods/tasks/bin/          herdr-task (entry) and its herdr_task package
mods/tasks/bin/herdr_task/layout.py   where Shepherdr's data lives, and the move there from ~/.herdr (the one source)
core/paths.js, lib/dirs.js            the same paths for the service, the web app and the window's mods
mods/artifacts/bin/      herdr-artifact
templates/               assistant.md, worker.md, reviewer.md (herdr-core templates)
guard/herdr-app          the window guard (--guard)
keys.json                Shepherdr's keys, merged into the person's
test/                    python tests: repo rules, the installer in throwaway roots, herdr-task
scripts/parity.py        a scratch install against this machine's live Herdr home, file by file
RECIPE.md, preview.png   the herdr.dev listing (repo topic herdr-layout)
```

## Rules

- Edit `lib/<file>` or `core/<file>`, never a mod's copy, then run `bin/sync-shared`; `bin/sync-shared --check` must pass.
- A new mod: add it to an add-on in `lib/addons.json` (the tests fail otherwise), write its `mod.json` before or
  with `main.js`, and list it in `lib/COPIES` for each shared module it imports.
- Nothing personal: no absolute home paths (use `home()`, `appHome()`, `$HOME`), no machine or account names, no
  live terminal or artifact ids in the layout. `test/test_repo.py` checks.
- Version: `VERSION` in `bin/shepherdr`, the top of `CHANGELOG.md`, `RECIPE.md` and the README say the same.
- Generated `hc run --name` values must fit the core’s 1–32 lowercase ASCII character contract. Use
  Python `base.terminal_name` (also applied by the common agent launcher) or JS `boundedTerminalName`
  before recording or starting a generated terminal. Valid names stay unchanged; overlong names retain
  a readable prefix and deterministic suffix. Keep the full identity in labels and receipts, not the name.

## Worker tracker diagnostics

The owner-local task store keeps `.worker-tracking.json` with the latest 128
tracker events. Entries contain the task key, terminal address, attempt start,
event time, elapsed milliseconds and a coarse lookup, recovery or end reason.
Repeated failed polls are coalesced until a conclusive observation. The journal
contains no terminal output, arguments or session content; it is best effort.
A failed or malformed lookup leaves the exact attempt active, while an explicit
not-found, finished terminal or confirmed shell grace can end it. Historical
attempts are not repaired by this tracker.

## Ordinary task review

The [worker-owned review receipt lifecycle](ordinary-review-lifecycle.md) documents
the review commands, exact ownership checks, guarded fixtures and core limitations.

## Read-only pane refresh

See [the shared refresh contract](pane-refresh.md) for scope, validation,
coalescing, presentation and dispatch authority. The accepted native and web
consumers, targeted Chat/Tasks presentation work, unchanged readers and measured
limits are documented there.

## Native Chat / Terminal switching

The pane header posts an exact, nonce-bound view intent. The persistent
`tabs-tasks` controller owns it through source-header disposal. It checks live
space/tab/pane inventories, terminal lifetime and foreground, known account/session
metadata and local Feature binding, not the rendered header's cached lists.
A retained shell is not a running agent. Only one structural admission runs
at once; repeated presses do not queue another swap.

Herdr App 0.1.20 reports `terminal.keep` and `terminal.park` admission before
model completion. The controller waits for the exact mounted replacement in the
original tab (including the relative leaf order after implicit-target keep)
before relabeling or retiring the source. It checks the label and Feature
receipts and observes removal, ownership and core keep afterward. An uncertain
receipt leaves the surviving views in place. Retry from an exact surviving
view reconciles the original transaction; a lost placement receipt cannot
authorize a second placement. A controller reload does not replay commands.
The host's `herdr.space` label describes a terminal's mounted space; keep
can add it and park can remove it. The switch accepts that one field changing
only within its exact space and mount/park receipt, never a foreign space
or a change to the durable role, coordinator/task space, slot, account or
known session. A Chat's retained observation can still have the previous
mount label. On the first click from a surviving Chat with an older completed
but unresolved park receipt, the controller verifies completion and clears
the receipt; the next click requests the reverse switch normally.
The legacy Feature catalog has no atomic view CAS, and the host has no
conditional, atomic pane replacement or keep target; the checks are refusal
fences, not guarantees against a simultaneous external host mutation.
An explicit retry can retire a completed replacement receipt when that pane
has disappeared, only after verifying the unchanged original sole pane,
geometry, agent lifetime, Feature binding and slot. Herdr 0.1.20's local
Chat-mod split completes synchronously and returns `{pane}` without `pending`;
the controller recognizes this response and the equivalent older receipts.
Pending keep operations, lost acknowledgements and other unknown completions
remain observation-only. Startup never replays a switch or clears its receipt
merely because it is old.
Account/session metadata may be absent for an ordinary newly started agent;
the switch never resumes or launches it to infer a session.

Companion Terminal views need Herdr's usual display shell. The controller
confirms the parked agent projection before retiring its Chat; an already
mounted owner cannot be projected into another leaf by this host. The primary
owner remains untouched. Linked/native Feature gates and the existing
not-yet-started Assistant action remain separate.

For a new replacement, the controller reads the bounded tab geometry and
uses a perpendicular split for a leaf with siblings. The wrapper takes the
old slot's size; collapsing it after verified replacement preserves order,
axes and sibling weights. A sole unit-weight leaf can reuse its parent axis.
Unsupported arrangements fail closed. The controller compares the mounted
wrapper before retirement and the collapsed result afterward. The host clears
zoom when splitting; restore it only on the exact selected replacement, with
no retry of an uncertain toggle. Wide/Comfortable is not changed. A previously
admitted P0 keep receipt is reconciled with its original order fence, not
replayed or retroactively repaired.

On verified Chat disposal, capture and flush a dirty draft (including edits
inside the debounce), with one in-flight write and one latest trailing
snapshot. The existing permission hand-back starts without waiting for it.
The viewport handoff stores bounded plain data only: exact owner, tab, view,
recording identity, pin and an anchor row ID. A new Chat can restore that anchor
only after verified reverse switching, when the same recording and row are
present. No older-page read or native handle is retained for this purpose.
Host close deadlines, disk failures, older rows outside the cold page and
simultaneous external host mutations remain limitations.

The retained Task mode stack does not select Chat again if the exact worker
is already hidden there. Repeated exact Terminal selections are quiet; a
normal round trip uses one stack selection in each direction without a file
write. A different worker or space hides an old raw terminal, then uses the
existing conditional layout-file update, reload observation and exact worker
checks. A superseded request cannot publish its pointer or focus; a CAS already
in flight can finish on the hidden block and is never authority to show it.
The reader, permission presentation and task action authority are unchanged.

Native Worker Chat retains its verified history, draft and viewport when a
refresh fails. The refresh notice includes the actual read error, and request
decisions remain disabled until a successful verified read. A first read with no
verified history, a preparation failure or a render failure keeps the existing
Terminal fallback. No read failure launches or restarts an agent.

`workspace.view-diagnostics` in native shared state retains at most 32 bounded
observations: cold/recovered Chat reads, Chat description preparation, explicit
view switches and failures. Read milestones separate discovery, projection,
parsing and byte verification; switch milestones separate admission, placement,
retirement and structural confirmation. `description-ready` is a JavaScript
description milestone, not proof of a painted native frame. Healthy equal reads
do not publish diagnostics; repeated identical failures are coalesced for one
minute. Switch observations also aggregate count, total duration and maximum
duration for at most 16 fixed operation labels, separating core metadata,
layout reads and Feature binding helpers. Durations include callback scheduling.
Entries exclude command arguments, tool payloads and account credentials.

An explicit switch retry can retire an obsolete receipt only when the host
reported completed placement, the replacement is absent from both native and
owner-document inventories, and the original sole pane, owner, geometry and
Feature bindings still agree. Pending, lost and legacy unknown completions stay
observation-only; a controller reload does not replay them automatically.
For a completed Terminal-to-Chat split that disappeared before retirement,
the explicit retry also recognizes this exact attempt's partial Chat label,
Feature position and slot writes. It restores the verified original bindings
through their existing APIs, without placing another pane, and asks for another
Chat click. Foreign owners, folders, slots and geometry still refuse recovery.
Feature reads are checked against current selection before ownership writes;
read-only geometry RPCs have a bounded ten-second budget for loaded owners.
An error-only structural response also remains uncertain: the host may have
applied the command before reporting an error. It never authorizes another
placement or retirement without an observed completion.

Switching spaces retains the selected Task Chat's entity, prepared transcript,
draft and viewport. The body keeps at most four Chats (one selected task per
space); older entries are released. A closed task view, removed space, changed
worker lifetime or explicit Chat retry retires the old entry. Inactive retained
Chats pause their read loops and ignore commands and retained interaction
handlers. Closing the body releases both the visible and cached Chats.
The persistent tab bar reconciles the outer Tasks stack on a space change,
including when the task header is hidden behind the list. Returning selects
that space's open task without a new opening generation; an explicitly closed
task stays closed. `test/native/task-routing.test.ts` covers this path.
`test/native/task-chat-loading.test.ts` exercises the actual reader on a space
round trip and checks that returning needs no extra transcript read. These
fixtures do not establish native paint or real keyboard routing.

Run `bun test test/native/native-switch.test.ts` and
`bun test test/native/task-mode-switch.test.ts` in separate processes for
exact header/controller replays, retained Task entities, weighted/mixed-axis
layouts, draft flushes, delayed placements, stale events, rejected receipts
and burst metrics. Copy `test/fixtures/native-switch-geometry-native.js` as
`main.js` in a scratch copy of `mods/tabs-tasks` for an inert
`herdr-app check --print-spec`: this checks native interpretation and eager
description only, not live initialization. No provider, live pane switch or
permission helper is used. Model clocks and Bun timings are not native paint
or pointer latency. An atomic one-transition main-pane replacement still
requires a host API; this implementation uses two structural transitions.

### Local Feature Terminal opening

An owner role-start receipt is not a view receipt. A first open (or reattach)
of a local Feature in Terminal persists its exact terminal lifetime and keep
admission before asking Herdr to place it. The host may acknowledge only a
pane ID, or return both IDs before the tab mounts. The view owner uses 30
bounded 100 ms waits for that pane to be the
single terminal leaf of a new tab in the intended space, then checks its
durable Feature, label, slot and record binding. A lost or delayed admission
is reconciled on an explicit reopen of that Feature, without a second keep
or a new agent. If no matching mounted view can be verified, the admission
remains unresolved; no view is closed, renamed or rebound speculatively.
The ordinary local + dialog and reply handoff use the same role start and
view path. The linked Feature gate and the owner-managed start authority
are unchanged. Run `bun test test/native/agent-defaults.test.ts` separately
for the synthetic launch/placement and retained session cases.

## Native multi-repository Changes

`mods/workspace-changes/main.js` owns the panel; `repositories.py` provides bounded
discovery, status, diff and selected-repository commit operations. It uses the
shared `project-folder.js` helper to resolve saved space roots. The layout keeps
the block ID `changes` and maps its content to `workspace-changes`; do not edit
Herdr's shipped Changes mod. Remote spaces execute the same Python source through
Herdr's `exec` API on their machine.

`test/test_workspace_changes.py` exercises real throwaway repositories, worktrees,
submodules, literal paths, discovery limits and nested-repository staging.
`service/workspace-changes.test.ts` covers routing, persisted selection/drafts,
late replies, commits, ordering and native virtual-list interaction. Virtual row
renderers must register no handlers: attach `on_item_click` to the list itself.
The Changes pane keeps the last complete, verified inventory and selected diff
in independent read lanes. A failed or bounded/partial read leaves that data
marked stale (or an explicit error on first load). A successful equal read
repairs freshness without preparing rows again. Refresh forces discovery; a
request during a scan queues one trailing scan. The 10 s status and >60 s
discovery intervals are unchanged. Repository identity includes the canonical
folder, device/inode and worktree Git directory; the selected diff also binds
the HEAD revision, path and remote connection identity. Retained commit and
Enter handlers bind the displayed repository, draft and read authority. The
existing commit-all operation checks the selected status and any displayed
diff again before staging, using SHA-256 receipts over complete canonical read
results to keep the command arguments bounded. The lane uses exact full
equality keys. This is a refusal fence, not an atomic Git
transaction or a review of every file byte.

Native diff presentation is prepared by `core/changes-diff.js` (copied into
the mod by `bin/sync-shared`). The old tab expansion's whitespace and UTF-16
widths are preserved; a no-tab line no longer scans every suffix. Preparation
runs within the selected diff read transaction, at most 64 rows or 64 KiB
of input UTF-16 units per step, with a 2 ms cooperative target checked
between lines (one line is bounded to 4,000 units). The caller yields through
`await cx.sleep(0)` between steps, not a resolved-promise loop or a worker.
Equal full line strings reuse the immutable presentation reference as the
lane-local content key; a changed receipt still revokes old authority. New
rows, width and receipt are published in the same transaction only after the
current scope, repository receipt, link, lane epoch and revisions match.
A newer request coalesces to one trailing read; cancellation/retirement
prevents a deferred result from publishing. A changed large diff shows
quiet progress over the last complete same-source rows. No Git command,
write operation, collector limit or polling interval has changed.

For bounded, fictional preparation timing, extract the accepted base's
Changes `main.js` with `git show <base>:mods/workspace-changes/main.js`
into a scratch file, then run
`node test/fixtures/changes-diff-benchmark.mjs <scratch/main.js> native 20`
or use `node` instead of `native` for the real timer-loop proxy.
The native runner uses only inert, sequential scratch `herdr-app check`
processes without changing HOME or initializing Changes. It compares the
original actual setter and the current pure slices in the interpreter,
including cold and warmed operations and finite competing work between
slices. It stops after three consecutive interrupted trials without a
success. Its synchronous native checks do not exercise actual continuations,
layout, paint, scroll, pointer or clipboard events. The Node proxy exercises
timer continuations with the same inputs, not GPUI.

Run `node test/fixtures/changes-refresh-replay.mjs "$PWD" --assert-resilient`
for the SHEP-107 Changes schedule (synthetic transport/frame proxy). Pass an
accepted-base archive path instead, without the assertion flag, to reproduce
the old diff replacement. For an inert native description check, copy
`mods/workspace-changes` to scratch, rename its main.js to changes.js and
copy `test/fixtures/changes-refresh-native.js` as main.js before running
`herdr-app check <scratch> --print-spec`. This check does not exercise
deferred row rendering, real pointer/keyboard events, scroll or pixels.

## Native task opening

The keyed native drill-in resolves its **task-list JSON**, not a provider
transcript. The host's 1 MiB `readTextFile` and 8 MiB `exec` ceilings are
unchanged. `lib/task-list-read.js` uses the owner-local, read-only collector
in `core/detail-snapshot.js`: keyed openings and prefix lookups return only
routing fields or list metadata; ref-only lookup scans the requested
machine for the folder and candidate numeric ID, then checks the prefix
and ambiguity in the native caller. The header reads only the selected
record and usage entry. Its full-record digest includes the omitted prompt
and action-relevant list configuration, so an edit invalidates old action
evidence without transporting the prompt. The existing action gate still
checks the exact list, owner and decision token.

Task projections admit regular UTF-8 source files up to 64 MiB on the
owner, with a 512 KiB serialized routing budget and a 4 MiB header budget
(including JSON escaping). A store/file identity receipt and strict schema
checks reject changed, malformed, duplicate or incomplete input; remote
lookups verify the link before and after the read. An over-budget header
cannot authorize actions. This is not a change to the host, document
editor, provider log paging, or aggregate inventory transport.

A live task row can still open its exact existing terminal when that
re-read fails, if the clicked row and the core's worker identity/owner are
still verified. Cached metadata cannot enable Chat or task actions. The
terminal request is owned by the task header; the body is an inert
placeholder until it is safe to show Terminal. A failed nested Chat
construction/read/preparation/render keeps the header usable and offers
Terminal and an explicit Chat retry. An ambiguous, unverified or ended
worker is never replaced or restarted by this fallback.

`bun test service/task-open-limit.test.ts` runs the isolated native replays
and executes the real projected collector against synthetic files, including
large prompts and lists, linked ownership and multi-megabyte provider logs. The
loopback-only `test/fixtures/task-open-web.ts` serves the built app with a
synthetic task, Chat errors and a binary terminal stream bound to its exact
chat key. `test/fixtures/task-open-native.js` (copied as `main.js` into a
scratch Chat mod, `herdr-app check --print-spec` only) materializes the
error/Retry and terminal placeholder descriptions, not native pixels or
pointer events. No real task store, agent or terminal is required.

## Task helper activity

A worker's own labelled reviewer/helper contributes to its task's Working state
only when its task key and parent address match on the list's machine and its
current foreground supports the reported activity. A retained plain shell is
not a working reviewer, even if the terminal still reports Working or Blocked.
A shell running its launch command (e.g. fish `-ic`) still counts. Missing
foreground or liveness metadata is unavailable, not evidence of a completed
turn or of current work.

The task scheduler reads helper details on the owner machine and keeps bounded
identity-stamped observations for native and web terminal summaries that omit
foreground. The views prefer current foreground, match the worker and helper
generation and last report, reject unavailable or changed observations, and
expire the fallback after 45 seconds. The scheduler's `own_work` cache now
contains only the worker's independent background work; older cached flags are
recomputed on the next news pass. These are display observations, not proof of
process exit or authority to stop or reuse a terminal. The guarded
`test/test_task_helper_status.py` and `service/task-helper-status.test.ts` share
synthetic lifecycle cases and do not launch agents.

## Where data lives (SHEP-141)

- Shepherdr's data is in its own folders ([Install](install.md), Where your data lives). Never write a `~/.herdr/...`
  path in new code: Python reads `layout.Where().path(kind)` (herdr-task: `base.WHERE`), the service `where()` from
  `service/paths.ts`, a mod `dirs()` from `lib/dirs.js`, a one-file helper (herdr-secret, herdr-artifact) its SHEP
  block (`bin/sync-shared` writes it from `layout.py`). A script run on another machine starts with `SH` (core/paths.js
  or layout.py) and uses `$SHEP_TASKS`, `$SHEP_SETTINGS`, ...: right on a machine moved or not yet.
- A new kind of data: add it to `KINDS` in `layout.py` and `core/paths.js` (test/test_layout.py checks they agree),
  then `bin/sync-shared`.
- Tests never touch the real folders: herdr-task moves nothing when `HERDR_TASK_STORE`, `HERDR_TASK_SETTINGS` or
  `SHEPHERDR_NO_MIGRATE` is set; `test/test_layout.py` builds throwaway homes (`layout.migrate(home=..., env={})`).
  `shepherdr --root <scratch>` ignores `SHEPHERDR_HOME` and `XDG_*`.

## Checks

Quick, fine on any machine (seconds):

```bash
bin/sync-shared --check
python3 -m unittest discover -s test            # herdr-task's command test runs only on CI
for f in $(find mods lib core -name '*.js'); do node --input-type=module --check < "$f"; done
bun test service core web && bunx tsc --noEmit -p . && (cd web && bunx vite build)   # the service and the web app
```

The web app against your live data: `bun service/main.ts` (stop the installed service first: it holds port 7788),
then open the tailnet link. Never on a changed `HOME` or `HERDR_APP_HOME`.

GitHub always reports Check on pull requests and pushes to main (`.github/workflows/check.yml`).
Automatic runs use changed-file syntax checks, identifiable related tests and affected web/service builds.
Known documentation changes run version/parity checks without runtime builds; prompt changes add template checks.
Targeted success describes that scope only; the task's evidence records other required checks and accepted prerequisites.

At a feature push/PR checkpoint, choose existing targeted evidence, a full build with automated tests (`full-unit`),
or those checks plus all syntax/shared-copy/configuration checks (`extended`). The full test choice includes the
repository's Python installer fixtures and Bun tests. Record head/base, dependency identities, chosen scope and result;
reuse them while covered inputs remain unchanged. A worker's build-offload push is an ordinary task step.

```sh
gh workflow run check.yml --ref <feature-branch> -f verification=full-unit -f base=<published-base>
gh workflow run check.yml --ref <feature-branch> -f verification=extended -f base=<published-base>
```

Manual dispatch defaults to targeted. Unknown scope never silently selects a full suite.
`.github/check_scope.py` selects change scope and `.github/targeted_checks.py` runs targeted checks.

`herdr-app check <mod folder>`
needs the window's runtime and runs a mod's `init()` for real (it can reach the live app): only on a person's
machine, and never for `shepherdr-settings` (its init pushes settings to other machines).

### Native Files row budget

Run the isolated `bun test test/native/files-refresh.test.ts` (or the root
service suite, which runs its wrapper). For an inert native description check,
copy `mods/workspace-files` to scratch, rename its `main.js` to `files.js`,
copy `test/fixtures/files-refresh-native.js` as `main.js`, and run
`herdr-app check <scratch> --print-spec`. This materializes ready, stale and
missing descriptions with no real Files init or action.

For the SHEP-128 before/after row budget, archive the accepted SHA into a
scratch directory, then run:

```bash
python3 test/fixtures/files-row-benchmark.py <accepted archive> "$PWD" <scratch results.json>
```

The driver runs sequential hidden checks with fictional rows: flat 50/200/500,
three folders of 500 files (1,503 rows), and 5,000 admitted nested rows. Each
folder stays within its 500-entry limit. Twenty fresh check processes per
condition, stopping after two failed checks per version/condition; failures
are censored, never treated as a timing. It records cold row-only descriptions
(the SHEP-125 boundary), then whole Files eager views, with/without a 40-row
builder warm-up and with/without 20,000 bounded adjacent foreground arithmetic
iterations. The latter is a modest synthetic busy callback, not sustained
system load. Median, nearest-rank p95, max, successful sample count, failures
and actual eager row counts are recorded. The changed fixture also times each
data-generator step and final publication separately; the sum excludes
cooperative waits. It does not execute the live scan, timers, scope lookup,
or pointer/keyboard events. Do not run other heavy work during these checks.
Keep HOME and HERDR_APP_HOME unchanged for the inert native runtime; do not
start a normal Herdr window, install the branch or check the real mod init.
The check cannot establish actual layout/paint latency or scroll/focus pixels.

### Native Tasks row budget

The Tasks list retains the verified snapshot and builds at most 24 logical
list items (rows, headings and controls) per page. A heading is repeated
when a page starts inside a group; archive navigation also has bounded
header/footer overhead. The page controls reach every item, including
expanded Done, search and Archived. An intentional query, status, grouping,
archive or space-scope change resets the page. Refresh retains a valid page
and clamps it only when the complete list shrinks. Native virtual rows do
not allow independent Review, right-click and heading callbacks.

`mods/tasks/task-plan.js` indexes immutable task records, with numeric IDs
inside exact machine/list identities. Changed large revisions are indexed
and their static grouping/search plan prepared cooperatively in bounded runs
and merge steps. One latest ticket supersedes earlier work; equal verified
reads, usage-only updates and live progress/focus changes do not rebuild the
static plan. The pin membership keeps the exact ordered shared values for
comparison instead of serializing or rebuilding the same set every draw.
The currently observed worker/helper status and Needs rows are
projected independently on every draw and overlaid in the original stable
order. The plan contains no action tokens, native builders or callbacks.
While a changed static plan is pending, the list labels its incomplete counts
and pages and continues to show the current live rows. It does not clamp
page state against the temporary subset. Existing read lanes retain a
verified snapshot on failure; Review and navigation still use their current
exact guards. Archived records still check exact revived workers. Large
archive searches use the existing cooperative search and report validation.

A retained blocked terminal summary may disagree with the native agent's
newer Working observation. Tasks suppresses only that synthetic permission
report row for an exact live worker when the current inventory is verified,
there is no request for that terminal, and the agent's status timestamp is
strictly newer. Real, unavailable or ambiguous request/status observations
are not suppressed. No permission delivery or decision path changes.

For the SHEP-132 native description comparison, use a clean accepted-base
archive and the candidate tree:

```sh
python3 test/fixtures/tasks-render-benchmark.py <accepted-archive> /tmp/tasks-before.json --budget --samples 20 --load both
python3 test/fixtures/tasks-render-benchmark.py "$PWD" /tmp/tasks-after.json --budget --samples 20 --load both
```

The driver copies only the tasks mod to scratch, replaces host calls with
fictional lists/terminals and inert action tripwires, and runs sequential
`herdr-app check --print-spec` processes with the installed native builders.
The budget matrix covers 50/500/1500/5000 records, folded and expanded Done,
search, full archive and pins, plus four current worker/Ready records in the
modest busy non-archive cases and finite adjacent arithmetic. Two
interruptions stop a condition; failed descriptions have no timing. The
candidate fixture drains the real index/static-plan generator in init to
time its individual steps and then materializes a prepared description;
`--pending` measures the initial pending/cold frame instead. The guarded
`test/native/tasks-refresh.test.ts` replay tests actual cooperative
continuations, supersession, live status, equal usage refresh, page traversal
and authority fences. Run that fixture through its service wrapper in
isolation. These are JS/native description measurements, not actual native
layout, paint, pointer events, scroll pixels, timer scheduling or live
fleet proof. No host deadline, live Tasks init, install or second window is
involved.

### Artifact row budgets

The native Artifacts index still filters the complete verified snapshot by title,
task, current maker and (with All) folder path/name, including the home alias.
It tokenizes the query once and constructs at most 40 displayed artifact rows.
The pager shows the total matching count. Intentional scope/query changes reset
it; equal reads keep both page and scroll, and changed lists clamp a page only
if it no longer exists. Last-good rows remain pageable during an unavailable
read, but opening still requires the exact verified row and read-lane token.
No index read, title publication, watch, refresh interval or viewer-open guard
was changed. Filtering still scans the complete in-memory index.

The native and browser recipe viewers construct at most 40 rows **per table
block** at a time; small tables retain their existing layout. First/Previous/
Next/Last controls reach every original row, with the original header and
alignment. Paging changes no recipe data or block ID, and independent tables
keep their own page. Other blocks (including drafts, sent choices, code copy,
media/file controls and the markup/version bar) retain their existing state and
routes. On the web, Copy all rows uses the existing clipboard/fallback path
to copy the headers and full original table as quoted TSV, not just the
displayed page. Browser text selection and Find operate on the current page.
Very wide individual rows or many simultaneously visible table blocks can
still be expensive; this is a row budget, not a new recipe size limit.

Native recipe mods carry their own generated `recipe-view.js` and `recipe.js`.
New publications/updates made with these templates gain the pager. An already
current installed native copy is **not** regenerated just because the templates
changed; no old artifact is migrated or republished. The existing normal
materialization path for a missing/recreated version uses the available
templates and that version's original data. The web app/standalone viewer uses
its current bundle for whichever stored recipe version is selected. Publication,
media, lock, version selection and markup/reply authority are unchanged.

For an inert native comparison with the accepted SHA archived in scratch:

```sh
python3 test/fixtures/artifact-row-benchmark.py <accepted-archive> /tmp/artifacts-before.json
python3 test/fixtures/artifact-row-benchmark.py "$PWD" /tmp/artifacts-after.json
```

It runs 20 fresh `herdr-app check --print-spec` processes per condition over
20/100/250/1,000 × 8 recipe cells (rows × columns) and validated index
inventories of the same row counts, including broad and selective full-index
search. Keep HOME and HERDR_APP_HOME unchanged and avoid concurrent heavy
work. An optional bounded 20,000-iteration callback precedes the timed
operation; two failed checks stop that condition, with no assigned latency.
The report records successful p50/p95/max/n, interruptions and actual eager
row counts. This is description construction, not native layout/paint, input
or scroll behavior. Use `bun test test/native/detail-refresh.test.ts` and
`bun test service/recipe-copy.test.ts` separately for the inert callbacks and
all-page traversal, and the guarded generated-recipe/import checks in
`test/test_herdr_artifact_publish.py` for local copy compatibility.

Build the affected app and standalone viewer, and build the accepted archive's
standalone viewer with the same locked dependencies. Serve only the synthetic
loopback fixture (not the running service):

```sh
bun test/fixtures/artifact-table-web.ts <before-viewer.html> <after-viewer.html> web/dist 19734
```

Open `http://127.0.0.1:19734/before?artifact=fixture-20&v=1` in the task
browser, then use its existing CDP URL for the paired measurements and
interaction checks:

```sh
bun test/fixtures/artifact-table-browser-benchmark.ts <cdp-url> http://127.0.0.1:19734 before /tmp/table-before.json 20
bun test/fixtures/artifact-table-browser-benchmark.ts <cdp-url> http://127.0.0.1:19734 after /tmp/table-after.json 20
bun test/fixtures/artifact-table-browser.ts <cdp-url> http://127.0.0.1:19734 <scratch-screenshot-dir>
```

On Linux, keep the synthetic server in a detached session for the duration
of the run. If a run is interrupted, `--resume` after the sample count
reuses completed conditions only when the exact inputs, fixture and built
viewer have been verified unchanged.

The browser benchmark times the recipe-JSON resolution to DOM commit and two
animation frames, records actual rAF intervals and LongTask entries overlapping
that window, with and without a finite adjacent arithmetic callback. Every
navigation verifies the exact row/cell count and observes 20 samples at
1280×800 and 390×844. This uses the real built recipe renderer, not physical
display latency or phone hardware. The separate app interaction fixture
traverses each cell, copies the original table, checks drafts and sent choices,
and captures exact synthetic version-bound replies and Mark up coordinates;
the fixture records these without sending or executing anything.

### Permission-card interaction checks

Use the inert fixtures, not a live request. The native preparation tests in
`service/chat-card-preparation.test.ts` cover own and copied worker cards, stale
frames, first-click dispatch, geometry changes, keyboard focus, and delayed
feedback. `core/permission-presentation.test.js` exercises the shared journal,
including independent requests, retries, and stale observations. For a hidden
native runtime check, copy `mods/chat` to a scratch directory and replace its
`main.js` with `test/fixtures/chat-permission-native.js`; run
`herdr-app check <scratch> --print-spec`. This materializes eager controls with
inert callbacks; it does not measure native layout, paint or pointer events.

Native Inbox refresh collects a complete stable request inventory independently
of hook-flag maintenance and Terminal hand-back. `lib/native-requests.js` binds
rows to the observed terminal generation, task/Feature and request hash. A failed
read retains the last complete rows, marks them unavailable, and revokes
retained controls; equal recovery restores only newly verified controls. The
copied Chat closes on the Inbox's exact close journal, not on a filtered list
or a terminal switch. Unknown outcomes stay neutral; the bounded two-minute
late-receipt window starts at observed close time, not request creation. An
empty response alone identifies a CLI hand-back, not the final decision.

Checking displays status without decision buttons. A newly published request
with no status has a 300 ms observation grace; an old or persistently unknown
request still gets attention. Short polling while a new check/close is settling
and a read-only receipt signal reduce fallback latency without replaying an
action or removing any exact dispatch checks. Run `cd test && python3 -m
unittest test_native_inbox` for the guarded actual controller and clock replays;
`node test/fixtures/native-inbox-replay.mjs <base-archive> --before` and
`node test/fixtures/native-request-timing.mjs <base-archive> --before` reproduce
the baseline using inert transports. The timings measure scheduled observation,
not a live rule evaluation, native pointer event or paint. Run `bun test test/native/tasks-refresh.test.ts` separately for the inert Needs row callbacks.

`test/test_independent_advice.py` exercises the Advice broker with a simulated
normal worker start, transcript, core status and cleanup. It also checks the
real worker argument builder against throwaway account settings. The actual
worker, provider and reviewed request are never executed. `test/fixtures/approval-delivery.py`
passes the resulting request-bound metadata through the native inbox and web
card converters; this checks that the decision path remains separate.

Advice cancellation has its own presentation lane in the existing request
journal, keyed by the request and the broker's exact attempt. A helper receipt
only triggers a fresh read; it is not a cancellation confirmation. Copied
cards and reconnects retain the same pending or bounded uncertain feedback
without replaying it. Only a verified cancellation sidecar confirms it;
replacement attempts do not inherit the feedback. Human decision controls
continue to use their separate existing verification and delivery path.

The long-lived scheduler attempts an Advice observation every second while
jobs exist, outside its normal 15-second task round. It yields new passes
during an ordinary round and still takes the existing admission and Advice
pass locks on every pass. A slow core, active claim or hold can delay a pass;
this is a cadence, not a provider latency guarantee. Public stages are
finite, request-bound observations (admitted, starting, start receipt,
waiting for a verifiable reply, observation unavailable). Review delivery
and input access publish their already-verified receipts immediately, not an
inferred decision or proof that the Assistant understood the request.

After building, start the loopback-only `bun test/fixtures/chat-permission-web.ts
web/dist 19570` fixture, and open `http://127.0.0.1:19570` in the task browser.
Run `bun test/fixtures/chat-permission-browser.ts <task-browser-cdp-url>
http://127.0.0.1:19570 <optional-screenshot-directory>` with its existing
browser. The script checks desktop and phone-sized Chromium views, duplicate
presses, retained copies, reconnect, cancellation, errors, expiry, replacement
and closure. It reports click-to-DOM latency (not physical display latency)
and counts only inert transport calls. It never answers an actual permission
or contacts a model. A real native gesture or model response requires separate
evidence; passing these fixtures does not certify either.

For the delayed cancellation and review feedback repro, run
`bun test/fixtures/advice-cancel-browser.ts <task-browser-cdp-url>
http://127.0.0.1:19570 <screenshot-directory> after` against that same loopback
fixture. With the accepted pre-fix dist, use `before` to retain the failing
copied-card observation without issuing another cancellation. The guarded
broker cadence test compares the old 15-second trigger with the new one-second
observer using a fictional clock and inert start and observation calls.

### Bun Chat replay and projection

The service's ChatReader prepares a separate Conversation for a verified
append: immutable prefix items are retained, while tool calls, questions,
the mutable tail and other replay state are copied before applying the
suffix. A rewritten/dropped prefix or an earlier page rebuilds from the
retained records. Long reconstruction yields after bounded record batches;
a yielded read rechecks the retained byte receipt before committing.
Native conversation replay yields after at most 256 records/own-message IDs or
a three-millisecond cooperative time target, checked after each iteration. This amortizes native wakeups
for cheap records; expensive records still yield promptly. A single record can
exceed the target. Each yield rechecks scope/closure before publication. The
existing per-reader read lane, source/session fences and page record budgets
still apply.

Compat indexes the current task snapshot by exact recorded owner,
machine/folder and task ID, including ambiguous ref handling. Its prepared
news and mention indexes contain only the metadata for their existing
scope; no permission card or complete chat payload is shared between
routes or sockets. Each page is projected against current presentation
state. Local publication yields between pages; linked fanout stays within the
existing verified observation. The reader retains at most one newest
trailing observation (including a pending explicit resend); retired
readers/watches and slow sockets cannot send a late projection.

From a task worktree with the frozen dependencies installed, archive the
accepted comparison revision in scratch and run the same fictional
benchmark against it and the candidate, sequentially:

```sh
bun test/fixtures/bun-chat-benchmark.ts <accepted-archive> projection
bun test/fixtures/bun-chat-benchmark.ts "$PWD" projection
# Repeat the pair for replay, fanout, idle and model.
```

The benchmark uses no live agent or store. It measures 25 jobs per
condition (median, nearest-rank p95, max and sample count), 5 ms timer
overshoot, process CPU time and sampled RSS. Replay measures the pure
preparation stage, not the shell collector/receipt transport. Fanout
exercises the actual service publication and Live with three fictional
sockets; equal-snapshot timing includes Compat.snapshot itself. Idle runs
can be repeated in alternate fresh processes to distinguish small CPU
differences from timer noise. Busy conditions add 1 ms of finite CPU work
before each job; neither mode represents production load.

`core/chat-replay-transaction.test.js`, `service/chats.test.ts` and
`service/chat-stability.test.ts` cover replay parity at each cut, prior
state immutability, verified bytes/cursors, close/reconnect, coalescing and
backpressure. For a separate unchanged-frontend measurement, the inert
`chat-stability-web.ts web/dist <port> 600 500` fixture can be run with a
single built dist against the accepted and candidate service sources.
Open the loopback fixture in the task browser; then run
`bun test/fixtures/bun-chat-browser-benchmark.ts <task-browser-cdp-url>
http://127.0.0.1:<port> <scratch-shots-dir>`. It checks actual DOM tail
updates, retained rows/selection/draft/scroll, rAF gaps and Long Task
observations at desktop and phone viewports. Neither synthetic Bun timing
nor Chromium DOM timing measures native pixels, pointer latency or live
provider/permission processing.

### Web Chat history budget

The browser's history planner retains exact source-message references. For an
ordered history without pending sends, it keeps the unchanged planned prefix
and rebuilds from the last group that could absorb a changed tail (quiet
lines, albums or attachments). Earlier/reordered data and pending sends fall
back to the same stable sort and outbox placement. Row memoization still
passes current Chat context to cards, artifacts and waiting-message controls.

In a long history, only simple historical text and inactive quiet news may
skip offscreen layout. A measured height is required; current rows, cards,
media, pending sends and complex content remain in normal layout. Every row
remains mounted. A single size/vicinity observer pair per long Chat invalidates
measurements on width/font changes; Find and selection reveal the complete
history, and an existing jump reveals its exact target. Unsupported browsers
use normal layout. No new timers, transport or action authority are involved.

For SHEP-130, build the baseline and candidate with the same frozen dependency
lock into separate scratch `dist` directories. Against each, run only the
synthetic loopback server and task browser, sequentially:

```sh
bun test/fixtures/chat-history-budget-web.ts <dist> 19586
# Open http://127.0.0.1:19586/?place=fixture in the task browser.
bun test/fixtures/chat-history-budget-browser.ts <task-browser-cdp-url> http://127.0.0.1:19586 <results.json> 4
bun test/fixtures/chat-history-budget-interactions.ts <task-browser-cdp-url> http://127.0.0.1:19586 <shots-dir>
```

The timing driver covers 60/600 messages plus 50/500 fictional tasks at desktop
and 390-pixel widths, 1.6 seconds idle and 12 exact tail replacements interleaved
with six task-progress snapshots per trial. It reports nearest-rank p50/p95/max,
counts and accumulated long-task time; its DOM delay is first rAF observing the
exact text after the fixture POST, with server-handler, HTTP receipt and settled
frame durations separately. It checks complete message order and retained tail
nodes, not physical pixels or real provider latency. The interaction driver
checks real DOM selection/copy, jump, earlier-page anchor, draft/focus, Latest,
resize, unskipped Find geometry, media and quote navigation, separately from timing.

For optional stage attribution, build a scratch-only instrumented web bundle
with `CHAT_PROFILE_DIST=<scratch-dir> bunx vite build --config
test/fixtures/chat-history-budget-profile.ts` on each revision (copy the fixture
into an accepted-base archive). Run the same timing driver with `2 600-500-1280
profile` after its normal output path. Marks separate JSON parse, retention,
planning and the Messages render-to-layout-effect boundary; Chromium CDP
reports aggregate script/layout/style time. Do not ship the instrumented build.
The existing `chat-permission-web.ts` fixture accepts an optional count of
`0`–`600` synthetic history rows after the port, so the same inert
permission and Advice browser regressions can exercise long histories without
contacting a real worker or policy helper.

## Parity check (a machine that runs these mods by hand)

```bash
./install.sh --root /tmp/shep-try --yes          # into a scratch root holding a fresh Herdr home
python3 scripts/parity.py /tmp/shep-try          # every difference with the live ~/.config/herdr-app
```

Never point `--root` at the real home for a try, and never start Herdr or herdr-task with a changed `HOME` or
`HERDR_APP_HOME`: a window or scheduler on another home can overwrite every machine's spaces.

## Herdr App Gallery metadata

The public name is Yurherdr; runtime identifiers remain compatible with Shepherdr.
See [publishing](publishing.md) for the current Gallery workflow and repository-name
decision. The root has the layout, mods, `RECIPE.md` and a privacy-safe `preview.png`.
Use `herdr-layout` for the complete App workspace. Do not add `herdr-plugin` or a
TUI manifest merely to make the native project appear in a different catalog.
Publishing the default-branch docs and Gallery metadata does not cut a release.
Version bumps, tags, GitHub releases and package publication still require the
user's explicit instruction.
