# Read-only pane refresh contract

The first consumer is the native Tasks list (SHEP-108). This is a data-read
and invalidation contract, not a replacement for Herdr's render-error strip.
Native Files and Changes also use this contract. See the SHEP-107 audit for other panes' existing
scheduling and host visibility boundaries.

## Shared modules and installation

- `core/pane-refresh.js` — pure JS `RefreshLane`; no timers, host, filesystem,
  renderer, layout or mutation dependencies. Native mod copies and the service
  or web app can use the same source.
- `lib/pane-refresh-view.js` — native `refreshButton(id, label, theme, onRefresh,
  onKey)` and `refreshDetail(id, statuses, theme)`. The buttons keep their
  IDs and accessible names; the caller owns stable event handlers and routing.
  Errors are visible words, not a modal, disappearing toast or hover tooltip.
- `core/task-snapshot.js` — Tasks-only strict read protocol and validator;
  the existing tolerant `core/tasklists.js` API is unchanged for other clients.
- `lib/task-snapshot.js` — Tasks-only native machine/store identity checks and
  independent exact action re-verification. `mods/tasks/main.js` owns the
  refresh lanes; `mods/tasks-menu/main.js` consumes a short-lived row lease.

Edit the sources above, add the consuming mod to the respective entry
in `lib/COPIES`, then run `bin/sync-shared`. Do not edit a mod's copy or
add a shared import that is not installed with that mod. New web users can
import the pure core directly.

## Transaction

Use one lane per **exact source**, not per render, row, watch event or focus
change. The caller supplies the immutable scope key and optional clock.
Validate previously unknown identity before publishing. In particular, the
same display name or path string is not necessarily the same owner/source.

```js
const lane = new RefreshLane(scopeKey);
const changed = ({ content, status, authority }) => {
  if (authority || status) revokeObsoleteActions();
  if (content) prepareFrom(lane.good?.data); // null if scope was retired
  if (content || status) cx.notify();       // current event/task context
};

// Called from an existing watch, poll, or explicit button:
await lane.request(async ticket => {
  const result = await readOnlySource();
  if (!lane.current(ticket)) return { ok: false, error: "Replaced" };
  if (!isCompleteSuccessfulResult(result))
    return { ok: false, error: "Could not read source", partial: true };
  return {
    ok: true,
    data: validatedSnapshot(result),
    contentKey: exactPresentationKey(result),
    authorityKey: exactDecisionContextKey(result), // optional
  };
}, changed, { manual: false });
```

The example's `cx` belongs to the callback/task invoking the request; do not
save a render context. The state/change callback is synchronous and must
not throw or itself perform remote I/O. A caller with a new source identity
disposes the old lane before opening the new one. For an identity established
inside a read (Tasks' verified link and store), call
`lane.rebase(ticket, exactKey, changed)` **only** with the currently active
ticket: this clears the old good data, checked time, error and authority while
allowing that same read to validate the new source. Rebase is not an escape
hatch for a late response. `unavailable(reason, changed)` fences an
in-flight result on a known outage, retaining only the same scope's good
data. `dispose()` retires all tickets and authority; the consumer removes
the disposed lane from its presentation. Cancel an underlying operation if
supported; the lane does not promise physical cancellation of an uncancellable
read. A physically winding-down read of a retired scope is not a new flight
in the replacement scope.

The reader returns success **only** after checking source identity,
completeness, exit status and the relevant schema. A valid empty snapshot
is success with an explicit empty value, never a catch result. An error or
partial result is failure (including a thrown I/O error). Do not publish
unvalidated data, substitute an empty snapshot on error, or stringify an
error into the good document/diff. Equality is tested against *validated*
data, after the success checks, not against a successful-looking error body.

| State | What to show |
| --- | --- |
| Pending | No good data yet; Reading… (Refreshing… for explicit work) |
| Ready | Verified data; routine automatic reads don't show busy |
| Refreshing | Last verified data with quiet manual progress |
| Stale | Last good data in this exact scope, persistent reason; Retry via Refresh |
| Error | No good data in this scope, persistent reason; not a false empty |

The `manual` flag is separate from phase: a stale/error retry keeps its
reason visible while it runs. During a flight every additional request
latches one trailing read, not one request per event. Manual intent is
sticky for that burst. A later request while the trailing read runs can
latch another trailing read. Never add a timer, spin on failure or call
an action/scheduler to perform a read. Absolute checked time updates on
**every** validated success, even equal or empty. Failure leaves it alone.
It is not an equality key or invalidation clock. Don't render a ticking
checked-age label or an unconditional busy/ready cycle on every poll.

`good.data` is immutable by caller contract. Equal content and authority
keys preserve its reference. Use equality values for keys (e.g. full
canonical string, not a timestamp, random nonce or a lossy hash for
authority). Separate `contentRevision`, `authorityRevision`, phase and
checked time. An authority-only change can replace the snapshot without
being a content notification. A stale → equal success clears error and
advances authority, without creating new content. A status-only change
still needs a native description invalidation if the status/disabled
affordances are in the same root: the data and row identities stay put;
a subsequent native draw may recreate builders. Never cache a GPUI
element or handler arena across generations to try to avoid that draw.

### Decisions are not refresh

`lane.authority()` captures a token only from the ready state;
`lane.permits(token)` checks the exact lane object, epoch and authority
revision and current phase. A read error, outage, scope change or disposal
invalidates old tokens; equal recovery does **not** revive them. Manual
busy state is not action authority. A healthy background read does not
revoke a token just for taking time; a dispatch must independently verify
current context.

This token is only a *presentation fence*, never permission to approve,
start, send, merge, commit, delete or retry a mutation. At dispatch
re-check the exact source, record identity, action, state, owner, current
receipt/token, expiry and any authoritative process/session facts relevant
to the action. Re-check after each await before dispatch. Do not rely on a
retained element, cached render-time live arrays (including lib/live.js's
interruption window), old terminal labels, title, path alone or status
color. Preserve the owner-side conditional command/receipt checks, and do
not add generic mutation retry. If no exact proof, disable or label the
action historical; don't silently act on a replacement. Report a refusal
without altering a decision.

## Native Tasks pilot

One lane per registered machine. A machine's list file inventory and
parsed, structurally validated task lists/usage are collected by the
read-only Python stdlib script in `core/task-snapshot.js` through the
existing shell path resolver. Python is already required for tasks.
The reader never invokes herdr-task, takes its write lock, makes a
directory, syncs a helper, starts a scheduler or ticks. It checks the
layout marker rather than silently falling back after an inaccessible
path; it validates the store path/device/inode, inventory before and after,
JSON and complete end envelope. Nonzero exit, missing/truncated envelope,
malformed list or known list file changed into auxiliary data rejects the
machine's whole snapshot. Hidden-folder slugs and valid non-list auxiliary
files are still supported. A genuinely absent store or complete empty
inventory is valid empty. Multiple independent atomically replaced files
are not a cross-file locked point-in-time transaction; concurrent writes
can require the next existing watch/read. Unknown non-list-shaped JSON
remains auxiliary under the existing task list rule. Error text does not
show store paths or file contents.

Remote reads check the named connection's exact core ID/session before
and after collection. Disconnection of a registered machine retains
its last verified rows, with the affected machine and reason. Detected
replacement link/store or removed machine retires the other epoch;
late results cannot restore it. Identification is as observed by the
read/host machine lifecycle, not an instantaneous notification of an
unobserved relink. Dispatch checks the source again. No additional poll
timer: local folder watch (5 s bounded wait/retry), local and remote
10 s fallback, existing 60 s task-relative-time update remain. Remote
reads additionally verify their connection metadata; these checks are
not extra timers. Refresh reads all registered available machine stores,
or only the active machine when This space is selected (the store is the
read unit; filtering remains local). No login/reconnect or action.
A connected machine whose layout is still loading can be read, but its
actions are not authoritative until the owner layout is available.
Unavailable machines have visible detail above the task scroll area. A real empty statement is
shown only when all relevant sources could be read. Data are equal by
complete list records + usage, not unrelated auxiliary files;
usage changes don't revoke task-record authority.

Tasks retains its grouping, search input, chips, pins, list element ID,
focus handle and thread selection. Fresh core/inbox/progress/helper
invalidations still flow; no focus, active-window or last-render
heuristic. Stale rows are labeled and cannot open their old Review or
schedule action. A stale task record cannot hide a newer independent
inbox item. Pin pruning uses current verified list tokens, including
at its deferred callback. Review re-verifies the exact row and section,
with current live metadata, before opening the existing evidence card;
the actual Accept still requires its existing owner-verified evidence
token. The row menu's action lease is one-use, revoked on lost authority,
close or replacement, expires after two minutes, and checks the exact
current source/task/owner/allowed action again before invoking the existing
command. Pin/Unpin is view state, not a task decision. These client
dispatch checks do not change the scheduler/CLI's existing locking or
claim an atomic compare-and-swap for scheduling commands across the
interval between verification and command entry.

## Native artifact lists, task detail and Pull request (SHEP-112)

The artifact list, task header and PR pane own separate lanes. All and This
folder are separate scopes, qualified by the selected space, folder and
machine. Task detail includes the exact selection/open generation, task
key, owner and creation identity; the header alone reads its record and
task artifacts. A genuine empty index/removed task is distinct from a
failed read. Retained rows are labeled and their old callbacks cannot
open a viewer or Review against another selection.

`core/detail-snapshot.js`, `lib/detail-read.js` and
`lib/task-detail-read.js` are native read adapters. They read the artifact
index or **one** selected task list plus its optional usage sample, without
invoking the task/artifact helper, remote helper installation, locks,
publication, scheduling or a decision. The artifact CLI's ordinary list
is tolerant of bad indexes and its remote wrapper can install a helper;
neither is suitable for a validated read-only refresh. The collector
checks the layout marker, root path/device/inode and inventory before and
after a complete envelope. It follows repository/worktree common-dir and
slug collision rules. Task-artifact log matches are part of the envelope:
grep exit 1 means no matches; unreadable logs, nonzero, partial or malformed
results are failures. Task detail reuses the accepted taskSnapshot schema
on the selected list. A changed link/store/selection retires prior data
and pending results; an unknown/disconnected source retains its last
verified content with an error. Identity is as observed during reads,
not an instantaneous fence for an unobserved relink.

The artifact list keeps the local watch with 5 s bounded waits/retry,
remote or All fallback every 4 s and relative-time redraw every 60 s.
A failed watch reconnects after 5 s and reads again; falsey watch events
are events. The task header keeps 3 s local / 12 s remote reads, and only
the same header loads task artifacts at the existing >=15 s cadence.
The task artifact child sends a scoped manual read request to that header,
not another timer. Proof/agent membership changes fence a late artifact
result. The PR pane keeps its existing layout-child shown gate and 30 s
cadence; its dedicated Refresh only reads the recorded PR or branch.
No PR is valid only for an explicit absent branch PR or no branch;
a failed GitHub request does not clear the last verified PR or its switch.
Existing 30/60 s relative-time invalidations are independent of freshness.

Review is still the existing evidence card; its opener verifies the task's
exact record/PR pointer, owner and current selected worker context. The
card's existing owner-side decision token and conditional Accept are
unchanged. Artifact views and PR links verify the current row and source on
dispatch. The artifact viewer/sidebar's optional list-opening guard fences
awaits before navigating and avoids reselecting an old owner after a later
space change. Existing explicit Chat/proof and static version viewer
openings retain their previous behavior. No refresh can publish, accept,
merge, start an agent or retry a mutation.

Run `bun test core/detail-snapshot.test.ts test/native/detail-refresh.test.ts`
and the actual watch loop in `test/fixtures/bounded-waits.mjs`. The same
controller replay can be copied into a clean archive of accepted base
`a81772e6`; it fails six stale/recovery assertions and four repeat-work assertions there. The
replay has 30 ms reads / 16 ms proxy frames and 750 ms reads / 250 ms proxy
frames. Artifacts already skipped healthy equal reads: 100 equal reads on
120 rows still produce 0 preparations, notifications and proxy frames.
The overlap/error replay changes 9 reads to 8 and properly clears an equal
recovery (one additional meaningful status frame). Serializing the
overlap trades 20/740 ms of injected latency for one trailing read rather
than simultaneous reads. Task detail + task artifacts keep 15 + 2 reads
on the 45 s cadence replay, 4 → 2 content prepares and 5 → 4 proxy frames;
the genuine task/artifact update latencies are unchanged. For 100 equal
task record reads + 16 artifact reads on 120 rows, it eliminates 16
notifications/frames and 1,920 row builds. PR keeps 4 reads, reduces
4 → 1 prepares and 4 → 3 proxy frames with unchanged genuine update
latency. On 100 equal PR reads with 120 checks, it eliminates 100
prepares/notifications/frames and 12,000 check row builds. Here preparation counts committed presentation replacements observed in the
proxy frames, not every call to a parser or normalizer. These are injected-clock controller/fake-builder
counts, not QuickJS render times, real GitHub response times, GPUI pixels
or production latency. Materialization of inert descriptions, where
checked, is separately reported.

## Native Sessions, Feature records and machine link status (SHEP-113)

Sessions' sidebar keeps the 2 s scope check and >=30 s history read. The
dialog still reads on opening and explicit Refresh/preview commands, not
on a new timer. Each list lane is the local space plus the exact saved
project folder; the preview lane additionally uses account home, logical
session and observed log path, and is replaced on selection change. A
late A → B → A preview cannot overwrite the new A. A dialog Refresh keeps
the chosen account/session, search, filter and last good preview, and
reads that preview even if the list is equal. A valid empty list or
preview is different from an error. The 100-result display limit, stable
row/scroll IDs and dialog keyboard lease are unchanged.

The existing local history helper emits an explicit folder, scan-limit
flag and running-session verification for list, get and preview. The
native reader validates the exit, shape, row scope, unique keys and
account/session fields. Failed directory traversal, unreadable recognized
rollouts, malformed saved associations/profile/title metadata, incomplete
records, an incomplete/changed running-inventory item, or a detected folder/account change during observation are not
successful empty results. Missing optional indexes/directories and
unrelated non-session files remain supported. A 5,000-file scan limit
reached in an account is explicitly incomplete, rather than showing
whatever arbitrary subset fit as a fresh complete list; the last good
list stays visible if there is one. The existing bounded head/tail and
12-message preview are not full transcript reconstruction; intentionally
omitted record fragments at the window boundaries are not parse errors.
This remains a bounded observation, not an atomic transaction over all
concurrently written transcript and index files.
The collector uses the existing platform-specific running-session
discovery (core inventory, process log paths where available and saved
labels); it does not introduce new process detection or recovery policy.

Sidebar Resume and dialog Open/Beside callbacks require current list
authority and exact scope/selection. The persistent tab owner re-reads
the requested row, checks its original account/session/path/argv and
decision context, refuses a changed/expired request, and rechecks the
original navigation target after awaits. Beside re-verifies before a
launch after navigation. This is a client dispatch fence, not a new
atomic owner protocol. The existing Feature and companion lifecycle
guards remain in place; no read retry can issue a resume.

Feature's existing tab-bar watcher reads the local owner catalog every
2 s. It now owns a single lane for that catalog, with the validated rows
published on the existing shared key and separate stable refresh
status/authority. Older compatible owner rows may omit status or creation
time; their fields are kept, not synthesized. No checked-time-only shared writes.
A replaced/closed list owner cannot publish late or retain live authority. The sidebar's
Refresh requests only a list observation through the existing 150 ms
owner command tick, not the automatic capture/reconcile/restore routine;
it joins the owner read with one trailing read. Feature completion still
uses the original operation after independently reading the exact
record, while opening a row posts an exact guarded request to the
existing owner. Live terminal/worker activity is evaluated independently
on host invalidations (including when the record list is stale). The
existing local Feature launch, naming, task ownership and linked Feature
gate are unchanged. Creation Retry is not Refresh. The gated linked
catalog does not gain new reads or lifecycle behavior.

Spaces' machine-link observation reads the registry and labeled login
terminal inventory as one validated result (same source: the local
core's link registry). It retains the last verified registry if either
read fails and displays a persistent, read-only retry. Equal healthy
observations do not prepare or notify; the existing 15 s and 3 s
pending-login status schedules are unchanged. Link identity remains
name + core ID; incidental transport/terminal counters are not
presentation data. The existing reconnect/continue operation still
reads current status independently; a Refresh can never start it. The
native core event subscriptions, new-space grace, existing Git due
checks and watch, Autopilot marks, health/limits, and status-bar
observations remain as before. Git/grouping and Autopilot have no
separately verified user-facing refresh improvement in this change;
health/limits polling also serves the Settings and launcher catalog and
the forced limits path runs sandboxed CLI usage probes. No new health
or plan action/refresh, no change to settings, login, Feature ownership
or reboot policy. Further independent work can validate those readers
without broadening this change.

Replay: `bun test test/native/sessions-refresh.test.ts` (also invoked
by `service/sessions-refresh.test.ts`). Copy the same test into a clean
archive of accepted base `f453a90a` for the before-check. The test
uses the actual controllers with fake GPUI descriptions, 120 records,
30 ms reads/16 ms proxy frames and 750 ms reads/250 ms proxy frames.
After initial load, 100 identical session reads at the actual cadence
change 100 row-array replacements/notifications/frames and 10,000
session row builders to zero, with the same 100 reads. Feature owner
records already skipped equal list writes; 100 equal owner reads
remain at zero changes/frames. With the background history section
running, the 100 owner + 6 history reads no longer generate 6 frames
and 720 Feature row builders. Machine link status keeps 200 underlying
read calls on 100 rounds but eliminates 100 array preparations,
notifications and frames. New event-to-visible proxy latency stays
56/1,010 ms for Sessions and Feature records, 86/1,760 ms for the
two-read machine status. Burst history reads go 3 → 2, Feature reads
6 → 2; the machine status now makes the required trailing read (2 → 4
underlying calls), not a dropped request. Background scope checks
continue in the absent-root model; latest data catch up on reveal.
Same failures/late interactions/partial reads fail on base and pass
after. These are injected-clock counts, not production frame/pixel
measurements.

The inert fixture `test/fixtures/sessions-refresh-native-setup.py`
assembles the actual Sessions/Feature draw methods with synthetic
inputs and action routes that throw, plus the same machine status
and connection-row helpers. Use a new scratch directory then
`herdr-app check <scratch mod> --print-spec`; no real mod init.
This checks eager descriptions/materialization, not layout pixels,
real input or pointer interaction.

## Next consumers (separate feature tasks)

1. **Files**: add lane for machine + exact project root + generation, with
   independent directory/Git-mark completeness. Replace its busy-drop with
   the trailing latch. Strict read failure retains only that root's tree.
   Keep expansion, selected path, scroll and open-document/draft state;
   re-verify context before file actions. Keep existing watch and 10 s
   fallback. Add scoped Refresh, not Folder… or file operations.
2. **Changes** (SHEP-110, implemented): separate snapshot and selected-diff
   lanes under the existing scan schedule, with identity/partial validation
   and independent commit fences. See [Native multi-repository Changes](develop.md#native-multi-repository-changes)
   for the replay and native fixture.
3. **Chat**: retain SHEP-84/85 stable logical row keys, measured height /
   scroll state, planner slices, content-only plan commits; keep SHEP-92
   exact local/remote log discovery and manual read-only locate/page/tail
   and its falsey-watch handling. Adapt the existing lane rather than
   creating another reader/timer. Scope by machine, provider, logical
   session and physical generation/log epoch; never join discarded tails.
   A manual refresh must not exercise send/restore/follow actions,
   permission/approval decisions, queued sends or session resume.
   Live progress/Ready/inbox and exact receipts remain independent.
4. **Other read panes** (artifact lists, task detail and PR implemented in SHEP-112; Sessions, Feature records and machine link status in SHEP-113): exact owner machine,
   folder / task / artifact ID and version; keep cache, selected item and
   viewer-local state. Reject partial lists, use same empty/error contract,
   coalesce watch and existing fallback. Do not duplicate the task
   header's load or turn a read retry into publication/deletion.
5. **Web parity**: import the pure lane/contract where appropriate, keep
   WebSocket events and existing content/authority revisions, component
   keys, scroll and drafts. Don't use native builders or add polling
   where subscriptions already work. Audit server-side decision fences
   separately, especially approvals and expiry. Approval helper list can
   prune live rules, so is not read-only by assumption.

For each migration: establish exact scope and parser/completeness tests;
replay equal healthy, actual change, partial failure, equal recovery,
valid empty, overlap/burst, scope replacement/disposal and retained action
cases; preserve existing scheduling and independent live events. Compare
read, preparation, invalidation, frame proxy and event-to-visible
latency under SHEP-107 schedules before claiming improvement. Measure
GPUI materialization/pixels separately only when authorized.

## Repro and boundaries

`bun test core/pane-refresh.test.ts core/task-snapshot.test.ts` tests
the fake clock and a real read-only scratch collector.
`bun test test/native/tasks-refresh.test.ts` runs the actual controller
and fake GPUI builders in a separate Bun process (also invoked by
`service/tasks-refresh.test.ts`). For a before-check copy this fixture
into a clean archive of accepted base `c387b311` and run it there;
the same four audit/equal assertions fail on base.

The audit's 10 s injected schedule: 30 ms read + 16 ms proxy frame,
or 750 ms read + 250 ms proxy frame. Eight reads each; base 8 notifications
and 8 frames, 3 data prepares, accepted invalid nonzero data; new 5/5
and 2 prepares, rejects nonzero and retains Ready. Ready event-to-visible
proxy stays 66/1,740 ms. For 100 injected equal reads on 120 rows,
base 100 notifications, 100 frames, 12,000 actual JS row builder calls;
new zero notifications, frames or row builder calls after first load.
Both retain the same read count and existing timers. Proxy frames and
Bun builders are not QuickJS render/layout times, native p95 or GPUI pixels.
Status transitions do require meaningful redraws; the existing relative-time
update and unrelated host invalidations may still cause native draws.

Herdr's installed host warning **This view could not be re-rendered;
showing the last version that worked** is a host render failure, not
this refresh detail. The host retains the successful description and
old callbacks; its 50 ms policy is scoped JS render/layout interruption,
not a read interval or native paint SLA. No host warning suppression,
budget change, runtime patch, hidden/unfocused policy, native performance
claim, or broader web/other-pane migration is made here. SHEP-107's
120 virtual-list interruption records do not establish the exact reported
incident. Hidden/unmounted host drawing and separate targeted
visibility/invalidation work remain subsequent tasks.

## Native approvals manager (SHEP-114)

Rules and history keep their existing on-open/explicit Refresh schedule (no
list poll). They use the shared lane and status detail. The local store's
path/device/inode, overlay mode and selected space identify the observation;
only complete, validated snapshots replace the rows. The new `observe-rules`
and `observe-history` commands acquire the existing approval writer's lock
sentinel without taking over someone else's lock, read bounded JSON, and release
only their own sentinel. A missing store remains missing. The observer never
prunes, writes policy or history, reconstructs request context, or evaluates a
permission. Expired rules are omitted as before, with a count, but left on disk.
Malformed/unreadable records and writer contention are failures, not empty
history/rules. The legacy `list` and decision helpers are unchanged; their
maintenance behavior is not a Refresh route.

Row/clear handlers require the list's captured authority and a new exact
observation before dispatch. Global history clearing also checks the complete
history inventory's canonical SHA-256 revision, including entries outside the
space, without returning their contents. A history editor binds its selected
historic row and original inspected account/folder evidence; the save handler
re-verifies that evidence and the rendered draft. Entering and leaving the
editor retires the previous list handlers. An observed overlay replacement also retires a pending first inspection,
even if the original props return. The live request editor's existing
setup and preview are not list Refresh: they can maintain policy/context as
before. Before explicitly saving, a separate pure request observation verifies
the exact captured request hash, existing context and absence of an answer/end
receipt. The existing conditional grant and journal operations are unchanged.
These are dispatch fences, not an atomic new compare-and-swap protocol with the
policy writer; no Refresh retries a decision or rule mutation.

The grant editor keeps its 3 s presentation reconciliation and both modes keep
the 1.5 s keyboard lease renewal. Equal/no-pending progress ticks no longer
unconditionally notify the manager; the existing journal still publishes
meaningful transitions and its ordered observation watermarks. Host shared
invalidation and native rendering budgets are unchanged. The actual controller
replay in `test/native/approval-refresh.test.ts` and guarded Python snapshots in
`test/test_approval_observe.py` use synthetic evidence only. In the 500-rule
replay, ten explicitly injected equal reads eliminate ten content replacements,
ten notifications/frames and 5,000 proxy row builds; four overlapping read
requests coalesce to two reads. Actual manual Refresh retains its quiet status
updates. The 30 ms/16 ms and 750 ms/250 ms injected read/frame cases have
unchanged genuine event-to-visible-description latency (46 ms/1,000 ms).
These counts are controller/fake-builder evidence, not GPUI pixels or production
latency. The inert native fixture bypasses the manager's init and stubs every
approval command; it checks only eager description materialization.

## Web parity (SHEP-115)

The web app has no native QuickJS error strip. It uses the same accepted
`RefreshLane` state machine, through a React-neutral HTTP adapter and
machine-scoped service readers. No change to the core lane API or to the
native refresh presentation. The service's ChatReader strict path uses the
accepted `verifiedRecords` parser; its shared copy is regenerated. The
ordinary non-strict companion history reader keeps its existing behavior.

- Files directories, marks, text previews, Changes list and selected patch,
  PR and expanded Chat activity use one active read plus a dirty trailing
  read for an exact source/selection. HTTP, incomplete/mismatched payloads and
  nonzero commands cannot replace last-good data. Genuine empty data and
  the existing explicit file/list/diff limits are still valid. The service
  checks folder/repository identity and named connection around worktree
  reads (including selected file/directory identity); the browser retires
  late selections. This is the existing single-repository web Changes
  boundary, not native multi-repository discovery.
- Tasks and artifact indexes reuse the strict native task/detail collectors,
  not task or artifact helpers. A registered disconnected machine retains
  its last verified data with its own error. A verified replacement link or
  store, or removal from the registry, retires that epoch. Space documents
  use the same observation lanes so an open task does not jump to another
  space on a temporary outage. A stale linked space is offline, not a
  newly verified location. The existing model watch and 10 s fallback,
  artifact watch and 15 s fallback, and 150 ms snapshot coalescing stay.
  Equal watch reads do not request new builds; the periodic model build
  still evaluates independent live status, usage and relative time.
- Manual Tasks, Artifacts (including task membership), and Chat Refresh
  use dedicated read-only `/api/refresh/*` requests. They acknowledge a
  sample request; data and freshness still arrive in the existing socket
  subscriptions. The old Chat refresh action is kept for compatibility
  and delegates to the same read-only function. The one-second Chat
  sweep, terminal nudge, scoped reader and earlier paging remain.
  A missed push or transport reconnect is not itself evidence of a fresh
  conversation. Stable history rows, drafts, outbox and activity updates
  use their existing reconciliation.
- Manual progress and persistent errors/retry are separate from content.
  Review/schedule and Changes commit dispatch check the current row/source
  and independently observe the selected record or repository before the
  existing action. Existing owner evidence, permission request hashes
  and conditional Accept remain the decision authority. Stale history
  cards do not offer current decisions; an independently current Needs
  request can still use its existing owner-verified card. No refresh
  starts an agent, issues a decision, commits, installs a helper, or
  retries a mutation. These observation fences are not an atomic
  cross-service compare-and-swap between verification and action entry.
- No page reload, additional socket or new periodic schedule. Exact source
  checks add bounded metadata verification to the existing reads (not
  extra poll clocks). Static versions, editors, terminal/browser-only
  views and native-only managers are outside this stage.

Use `bun test service/model-refresh.test.ts service/read-sources.test.ts
service/worktree-refresh.test.ts service/chats.test.ts web/src/read-lane.test.ts`.
For the reproducible proxy replay, extract the accepted pre-change
`web/plugins/worktree/client.tsx` from `fb15348a` and pass its path to
`bun test/fixtures/web-refresh-replay.ts`. It executes the baseline
controller and the real new adapter over identical injected schedules;
counted preparations are committed data references observed by subscribers,
not GPU/QuickJS frames. The inert browser fixture
`bun test/fixtures/web-refresh-browser.ts web/dist <port>` serves only the
built app and synthetic reads/pushes; its control API changes fixture
conditions and its action endpoint refuses mutations. No live service or
native window is involved.
