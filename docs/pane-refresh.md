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

## Bounded native Files presentation (SHEP-128)

The Files consumer retains the existing per-directory and independent Git
lanes, exact connection/scope checks, coalesced watch, ten-second fallback and
manual Refresh. The SHEP-125 audit (accepted base
`091e9feb2b7a811c7671af212e606aa9929c4b01`, proof
`measure-ui-thread-work-a-e207`) measured eager Files row builders at 1.75,
5.90 and 18.72 ms median for 50, 200 and 500 entries. Its valid 1,500 files
plus three directories interrupted twice in native eager construction, without
file I/O or full-view rendering.

- Accepted directory revision, admission-limit or expansion changes request
  a new data-only projection. Admission uses the scan's existing depth/name
  ordering and limits (500 per folder, 5,000 total); depth-first display
  order, directory-first sibling ordering and depth 40 are unchanged.
  Preparation advances at most 64 directory, row or stack-pop units per
  slice, using `cx.sleep(0)` between slices. This is cooperative foreground
  work, not a worker thread. A directory slice may copy up to 500 admitted
  references. The latest request replaces unfinished work; no old scope or
  partially prepared projection publishes.
- The row/path index and frozen descriptors contain data, not GPUI elements
  or cached callbacks. Equal reads, equal stale recovery, status/progress,
  Git-only changes and page turns do not re-flatten the tree. Only a complete
  projection replaces the retained one; a failed preparation can be retried
  on the next verified read. Git decorations still use their own latest
  verified payload and stale state.
- Native eager rows are limited to 40 per description. Folder status details
  are also page-bounded; root/Git status and a count of off-page folder errors
  remain visible. The installed native virtual-list primary callback supplies
  only a key, not modifiers. Ordinary row click and secondary-press handlers
  preserve Shift+open and the exact right-click location. No virtual-layout
  handler registration or host API/budget change.
- The retained scroll handle keeps ordinary in-page scroll. Page navigation
  resets/reveals by direct child index; on publication the controller
  anchors the top visible path and in-page row offset where possible, then
  a surviving ancestor or neighbour. The host can reveal a row but does not
  provide an absolute pixel scroll setter. Selection persists independently;
  **+ Pane** can verify a selected file on another page, or in a collapsed
  folder using the existing read-only parent verification.
- Each rendered row must match its immutable descriptor, accepted directory
  payload, page revision and active scope/tab; ancestor directories must
  still match the source and be expanded. Actions additionally need the
  current lane authority and existing remote-link recheck. An old row
  cannot borrow newer authority while the replacement is prepared. Git
  freshness is not file navigation authority.

Reproduction: the guarded `test/native/files-refresh.test.ts` controller
fixture (also run by `service/files-refresh.test.ts`) walks every page at
50/200/500/1,503/5,000 entries, checks depth/admission, page/selection/scroll
intent and retained callbacks, and covers the existing refresh schedules,
watch disposal, external/partial changes and scope/link replacement. Copy the
same test into an archive of the accepted base: the five bounded eager-row
assertions fail there. The native description fixture and benchmark are
described in [Development](develop.md#native-files-row-budget). Neither a
mocked controller nor hidden eager check establishes native paint, scroll
pixels, keyboard focus or pointer latency.

## Next consumers (separate feature tasks)

1. **Files** (implemented; see [bounded native Files presentation](#bounded-native-files-presentation-shep-128)): add lane for machine + exact project root + generation, with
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
incident. See [SHEP-116](#targeted-presentation-and-cumulative-replay-shep-116) for the
subsequent targeted visibility/invalidation work and its exact limits.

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

## Targeted presentation and cumulative replay (SHEP-116)

This stage changes **presentation, not data collection**. It uses the accepted
SHEP-108 lane API unchanged, including the independent content / status /
authority revisions and the manual Refresh contract. It does not add a watch,
poll, timeout, live action, host patch, render budget or layout/props/key change.

### What the host can establish

SHEP-107 v2 (`audit-native-pane-render-472e`) is the source and schedule baseline.
The audited host is Herdr App 0.1.16, source tree
`034f8b85f7e6bb71f8ff55cb4a80c548b2578c0f`. The relevant pinned source blobs were
rechecked for this stage. `src/window.rs:1228–1358,1458–1550` distinguishes the
visible slots from the owned copies. Owned hidden copies stay alive; only the
shown pane/tree is drawn (`window.rs:4314–4470`, `model.rs:149–152`,
`layout.rs:571–581,644–675`). `active_child` falls back to the first non-hidden
child when the selected child is absent or hidden. Overlays and clipped peek
floats are still drawn; focus is keyboard ownership, not visibility.

The host knows its private copy/slot ID, but `herdr.props()` returns the given
instance props, not the slot (`mods.rs:981,1196,1283–1305`; `window.rs:1758–1773`).
An overlay, float and pane header have injected `overlay`, `float` and `pane`
props respectively (`window.rs:3747,4835,5000–5015`). Ordinary pane props are
opaque in the public pane inventory. `spaces()` publishes active space/tab,
pane count and zoom state; `panes()` publishes the exact pane ID, current tab,
mod name and zoom marker (`window.rs:1819–1896`, `model.rs:667–705`).

`mods/chat/presentation.js` binds **once at the actual top-level draw**, and
only when the published tree leaves one possible location. The host's
`ScriptView::render` is what rebuilds the dirty description; refreshing an
absent root marks it dirty, not eagerly rendered (`gpui-kit` shell
`view.rs:159–162,231–264,288–310`). This is an identity proof by elimination,
not a last-render recency test. A pane candidate must be the sole possible
shown model mod pane and be Chat; other mod panes have opaque props too
(including clones). A shown chrome block or stack header with matching actual
props makes this ambiguous. The bundled task-thread body can bind its exact
layout slot when it is the sole possible root, and passes that binding only to
its nested Chat. Duplicate nodes, inconsistent inventory, nonmatching props,
unidentified copies and overlays/floats remain unknown. Two already-open
companion Chats need not have been identifiable at first draw; unknown means
continue as before. No binding is inferred from `myPane()`, an agent's label,
focus, width or window activation, nor is a previously unbound copy rebound to
some later pane. No new identity is persisted and there is no localStorage
namespace change.

A bound pane's original-tab hint may only **keep** presentation active: an
active unzoomed original tab might still contain this copy, so avoid fetching
another entire pane list for every normal visible step. To stop, re-read the
live pane inventory and verify its exact current tab/space and consistent zoom
and active metadata; a moved pane in the new active tab is not hidden. A
removed/inconsistent pane is unknown, not absent. For a bound thread body,
check its exact block and ancestry in `layout()`. If an original-tab hint
conceals a later move out of that tab, optimization may be missed; it never
asserts absence from the old tab alone. Chrome context hiding an active tab,
ambiguous splits, custom placement, modal coverage, clipped peeks, and OS
visibility without an exact structural exclusion are not gated. The existing
PR shown predicate is unchanged.

### Presentation boundary

- Chat's existing cooperative history callback tests this boundary **before**
  the next bounded unit. On proven absence it drops only the unfinished and
  trailing plans, preserves the committed snapshot, scope, geometry, keys and
  viewport, retires the previous action context and requests one dirty redraw.
  No new presentation job is chained while absent. The actual revealed draw
  requests the latest accumulated source (including an already queued explicit
  preparation retry); it does not repeat a background read.
  Context identity and the existing exact request/task/receipt guards still
  fence old presses, including an unchanged permission after suspension.
- Linked Markdown planning stops reconciliation, scanning and child creation
  at the same boundary. Already retired/discarded handles still have bounded
  cleanup; current handles are retained. The first revealed draw waits for
  latest history preparation before resuming expensive linked-child work;
  changed rows cannot borrow the obsolete retained view. Existing source link
  navigation and decision protocols are unchanged.
- Tasks still projects the complete current task/inbox/usage state (including
  counts, pin pruning and authority). Its ordinary grouped rows are now built
  inside the shown group's builder only: a folded group allocates no task rows,
  and older Done rows behind Show more allocate no row descriptions or callbacks.
  Searching, unfolded groups, selected filters, grouping, order, counts, keys,
  focus and row dispatch verification are unchanged. Mixed inbox/automations
  groups and ungrouped rows retain their previous builders. Files already prepares
  its directory map only on validated content/limit changes and builds rows only
  during draw; no further hidden Files projection change was justified.

The log/watch/fallback, approval/request freshness, worker activity, task
notifications, relative clocks, draft and focus/lease renewal schedules remain
independent. No companion log read sharing (no demonstrated exact shared
machine/log/epoch plus independent ownership in this stage). `lib/live.js` is
still the existing per-render cache; the visibility fence uses fresh host reads
rather than its interrupted-frame fallback. No global `setShared` throttling
or keyboard-lease change: the approval idle fixture still records five lease
shared writes and five proxy frames on its existing injected schedule in both
revisions (2,500 fake row builders). That fanout is real modeled work but not
safe to remove merely because the rules list did not change.

### Matched result, not native latency

Replayed SHEP-107's actual synthetic controller scripts with both its saved
installed-at-audit native source and accepted baseline `c387b311`; results were
identical for the four original schedules. Final replays use the current
controllers (not the installed service or a live window). Idle/delayed IO is
30/750 ms, proxy frame delay 16/250 ms. `P` counts the particular controller's
preparation or replacement calls; `N` is notify requests and `F` coalesced
proxy frames, not actual GPUI frame count. Counts below are per injected schedule.

| Case | Reads before → final | P / N / F before → final | New event → proxy state (idle / delayed ms) |
| --- | --- | --- | --- |
| Tasks Ready, 10 s | 8 → 8 | 3/8/8 → 2/5/5 | 66/1740 → 66/1740 |
| Files creation during scan, 10 s | 6 → 7 | 5/6/6 → 2/4/4 | 4537/5491 → 68/1742 |
| Selected Changes diff, 11 s | 5 list + 5 diff unchanged | list work 12/11 → 2/2, diff work 7 → 3, N 16 → 8, F 12/11 → 7/7 | 76/1750 unchanged |
| Chat watch + manual + missed watch, 12 s | 7/6 unchanged | N 8 → 6, F 6 unchanged | watch/manual 46/1000; fallback 576/2250 unchanged |

The Files trailing scan repairs the previously dropped event, not a new timer.
The nonzero Tasks output and truncated Chat envelope are rejected, the Changes
error no longer overwrites the diff, and Chat equal recovery clears stale at the
recovered frame. The separate Chat follow replay (off-tab 2.2–6 s) retains six
reads and five watch opens (peak one), five data notifies in each final case;
visible versus hidden proxy frames are 5 versus 4. Reveal first displays the
third reply at 16/250 ms, no reveal poll. The original audit's same hidden
replay had six notify requests (one extra) in both mount cases.

The new matched 519-row preparation test compares accepted pre-stage
`7e81007e` to this stage, using actual cooperative units with a deterministic
32-visit budget and 1/20 ms injected step delay. The old plan continued two
intermediate commits absent; the new plan commits none while absent and only
the newest once after reveal. Four progress-only events do no preparation.

| Mode | Actual plan units | Hidden units / commits | Prep notifies (hidden) | Latest reveal or visible event (ms) |
| --- | ---: | ---: | ---: | ---: |
| Proven off-tab, off-space, zoomed-away or task body hidden | 228 → 77 | 151/2 → 0/0 | 2 → 1 | 76/1520 after reveal, unchanged |
| Visible-unfocused, covered, split companion | 228 → 228 | 0/0 | 0 | 76/1520, unchanged |
| Unidentified copy (modeled absent) | 228 → 228 | 151/2 | 2 | 76/1520, unchanged |

The modeled independent data notifications remain six, with two root draw
requests in absent cases and eight mounted. No extra data read or timer is
introduced. A bound inactive pane adds only one exact pane inventory read at
the exclusion boundary (78 scope samples in the replay); a known active
unzoomed pane adds scope samples but no extra pane-list read per unit. A bound
layout copy checks layout instead; an unknown copy adds no samples. These are
bridge call counts, **not** measured bridge serialization times. The linked
Markdown replay of 122 rows cuts hidden detection/child collection from 120/120
to 0/0 (238 → 0 reconciled visits, 120 → 1 dirty notifies). The latest 121 changed
children are created on reveal, and the unchanged link is retained; obsolete
children release once. Exact same-request old permission presses and stale task
Review presses are refused in the inert controllers.

For the 120-task folded/capped fixture, initial actual JS row-builder calls
120 → 5. With the same three reads, two preparations, four notifications,
four proxy frames and five explicit draws, total row builds 600 → 201.
Unfold shows 65 current rows, Show more expands to all 120; the Ready event
arrives in 46/1000 ms in both revisions. The inert native group fixture
materializes only five children, a correct count and Show more, with a
tripwire if a folded row is built.

Cumulative equal-read checks were rerun against the original audit snapshot
(Tasks/Files) or each accepted preceding stage's source. Final healthy repeats
keep these read counts; `P/N/F` and fake row builders exclude the first load.

| Case | Read count | P/N/F before → final | Fake row builders before → final |
| --- | ---: | --- | ---: |
| Tasks, 120 rows | 100 | 0/100/100 → 0/0/0 | 12000 → 0 |
| Files, 500 rows | 100 | 100/100/100 → 0/0/0 | 50000 → 0 |
| Artifact list, 120 rows | 100 | already 0/0/0 | 0 → 0 |
| Task header + artifacts | 100 + 16 | 0/16/16 → 0/0/0 | 1920 → 0 |
| PR, 120 checks | 100 | 100/100/100 → 0/0/0 | 12000 → 0 |
| Sessions (100 displayed of 120) | 100 | 100/100/100 → 0/0/0 | 10000 → 0 |
| Features including history cadence | 100 + 6 | 0/6/6 → 0/0/0 | 720 → 0 |
| Machine link observations | 200 | 100/100/100 → 0/0/0 | n/a |
| Approval rules, 500 rows | 10 | 10/10/10 → 0/0/0 | 5000 → 0 |
| Web Files read adapter, 500 rows | 100 | 100/200/200 → 0/0/0 | 50000 → 0 |

The overlap/correctness tradeoffs are not hidden: Artifacts' serialized burst
reads 9 → 8 and now clears stale, with proxy event latency 46 → 66 ms idle and
1000 → 1740 ms delayed. Detail reads 15+2 on 45 s cadence; two rather than four
preparations, four rather than five frames, unchanged event latency. Sessions,
Features, machine and PR genuine events keep their prior proxy latency; machine
status performs its required trailing two-call observation rather than dropping
it. Approval overlap 4 → 2 reads. Web overlap 6 → 4 reads, peak four → one;
delayed newest-response latency 760 → 1480 ms for the required trailing sample,
not simultaneous conflicting reads. None of these accepted read changes is a
new hidden-stage throttle.

### Reproduction and limits

Run the actual controllers with the preloaded guarded Bun tests:

```sh
bun test service/chat-presentation.test.ts service/chat-task-timeline.test.ts \
  service/chat-link-planner.test.ts service/chat-card-preparation.test.ts
bun test test/native/tasks-refresh.test.ts
bun test test/native/files-refresh.test.ts
bun test test/native/detail-refresh.test.ts
bun test test/native/sessions-refresh.test.ts
bun test test/native/approval-refresh.test.ts
node test/fixtures/chat-refresh-replay.mjs "$PWD" --expect-resilience
node test/fixtures/changes-refresh-replay.mjs "$PWD" --assert-resilient
```

The before-stage archive of `7e81007e` can run the same new tests: copy their
fixture source (`test/fixtures/chat-presentation.ts`, the pure
`mods/chat/presentation.js` test oracle and modified test files), leaving the
archived Chat/Tasks controller source and `Preparation` unchanged. The hidden
replay and folded-builder assertions fail there. For cumulative before checks
use SHEP-107 v2's original controller scripts on `c387b311` and its saved
installed-source snapshot, and the existing per-stage fixtures in the archives
noted above (`a81772e6` detail, `f453a90a` sessions, `412bbdb9` approvals,
`fb15348a` web adapter). Test fixtures give synthetic IO/events; no live helpers.
For the new native group fixture copy `mods/tasks` to scratch, rename its
main.js to tasks.js and use `test/fixtures/task-presentation-native.js` as
main.js. Stub the scratch `dirs.js` path resolver so even the import-time layout
marker probe does not run, then `herdr-app check <scratch> --print-spec`. The
existing inert Chat refresh and permission fixtures can be checked the same
way. These checks materialize eager descriptions, not actual GPUI layout,
pixels, deferred rows, gestures or native p95 timings.

The host's JS Render/Layout interruption limit remains **50 ms** in
`vendor/gpui-kit/crates/shell/src/engine/quickjs/sandbox.rs:421–519` (scoped
wall time; Event/Task 500 ms). Async reads, native materialization and physical
paint are separate. A failed render retains the last successful description
and handlers (`view.rs:231–264`; QuickJS `mod.rs:3164–3238`); the host warning
strip in `runtime.rs:514–574` remains visible and unchanged. Neither a smaller
builder count nor a fake-frame latency comparison demonstrates a reduction in
actual interruptions, production native frame latency, per-copy mounted API
coverage, or resolution of the original reported banner. No runtime build,
install, second live window, real decision, live stress, approval or commit
operation is part of this verification.

## Same-folder task lists and recorded worker Chat (SHEP-118)

A task list is identified by the machine/store and its filename slug. The
numeric task ID is unique **within that list**. Moving a repository keeps its
old slug (`store.py`'s `moved_list`); a second legitimate list may name the
same current folder. SHEP-108's folder uniqueness assertion rejected the
whole machine's otherwise complete snapshot in that case. It now accepts
the distinct list files, including overlapping numeric IDs, and derives a
folder-collision marker. Duplicate filenames, mismatched stored slugs,
duplicate IDs within a list, malformed records and incomplete/nonzero
envelopes still fail the same validation.

Both native and web lists retain their individual rows, counts, prefixes,
exact keys and transcript routes. In a colliding folder the row/pin keys
and web task routes are slug-qualified; a legacy ambiguous folder-only pin
is not assigned to either list or pruned during the collision. A visible
ref/folder alone cannot select between identical refs, including a legacy
task-news notice. Exact artifact keys and logged publication evidence
remain usable. The read-only all-list helper also reads the actual alias
files, instead of resolving the current folder twice; its ordinary
all-list read never writes through a colliding folder.

Folder-routed task actions in that folder are deliberately unavailable,
not stale reads. Unrelated folders continue normally. Review, schedule,
Later and the task's Resume/Switch (including the web equivalents) use the
selected slug/ID; the owner helper checks the exact existing folder route,
task key and ref under its existing lock and refuses multiple matching
lists before any mutation. Feature owner checks and admission checks
remain in force. This is a refusal fence, not a new way to merge, move or
edit task lists; old helpers that cannot verify the ordinary exact-key
flag refuse instead of receiving a folder-only retry. No automated
repair, rename, rewrite or merge of stored lists is performed. The
scheduler's existing folder-based operation is not changed by this fix.

The native task header's detail collector reads **only** the requested
slug and optional usage record, not the whole machine snapshot. Therefore
the same-folder rejection does not by itself explain a nested Chat that
has already opened. A separate SHEP-111 regression was reproduced:
a failed live session lookup left `logUnverified` set after a worker
ended. The selected task had an exact saved log, but the strict reader
refused it *before reading any bytes*, and the historical follower
correctly stopped after its one attempt. The recorded-path transition now
settles live discovery independently of the strict log read, retains only
the same selected conversation, retires live request authority and clears
the loading notice on actual read or preparation failure. Missing
recorded data, verified empty data and an inaccessible log remain distinct.
Refresh uses that same recorded path without following a reused terminal.

Reproduce with `bun test core/task-snapshot.test.ts`,
`bun test test/native/tasks-refresh.test.ts`,
`bun test test/native/task-chat-loading.test.ts` (separate process for
native mocks), and `bun test service/chat-refresh.test.ts service/model-refresh.test.ts`.
The same synthetic selected-detail and nested-worker tests on a clean
`dd0b6d76` archive show the whole-store rejection and the failed
historical transition. The selected detail-only read succeeds before
and after. The nested transition first fails at `a81772e6` (SHEP-111);
the immediately preceding stage reads the saved page successfully.
These are controller, shell collector and synthetic description checks,
not actual native pixels, a production stall duration or proof that the
original observed single loading frame followed that exact transition.
No new poll clock, timeout, retry loop, log-sharing mechanism, live
window action or render budget change is introduced.

For synthetic native description checks, copy each mod to a fresh scratch
folder; rename its `main.js` to `tasks.js` or `chat.js` respectively. Copy
`test/fixtures/task-alias-native.js` or `task-chat-loading-native.js` as
`main.js`. Replace `from "herdr"` in all scratch mod JavaScript imports
with `from "./inert-herdr.js"` (the imports are in the top-level files).
Only then copy `test/fixtures/task-pane-inert-herdr.js` as `inert-herdr.js`;
its only native import is the theme. For Chat, write `fixture-state.js`
with `export default <JSON>;` using the actual `ended transition:` JSON
printed by the live-to-ended fixture. Run `herdr-app check <scratch>
--print-spec` on each scratch folder, never on the real mod's init.
The web equivalent uses the real Model and Compat with synthetic lists
and no action endpoint: build the web app and run
`bun test/fixtures/task-alias-web.ts web/dist 19689` on loopback.
The web fixture does not exercise the native reader or provider.

## Recorded Chat byte reconciliation (SHEP-137)

Manual Refresh is a read of the provider's recording, not a repaint, Terminal
capture or request to the agent. The native reader and service ChatReader use the
same opt-in receipt protocol in `core/session-find.js` and `core/chat-log.js`.
Independent action/history callers retain their existing path and projection
interfaces. Refresh still respects the selected live owner, machine/link,
historical path, task/Feature binding and read-only request guards.

Live discovery records the foreground and actual writer PID generations, exact
provider/account root, logical thread UUID, canonical path and device/inode.
Claude uses the current supported default-account session registry; a malformed
registration, contradictory process generation, duplicate project log, or
multiple possible owners refuses. Codex requires one writable main rollout
with matching logical UUID metadata; a read-only parent or internal
guardian/subagent is not a writer. A paginated generation's filename suffix is
not its resume identity. Its lineage is checked within the same account
inventory, using each physical ancestor's retained byte and ordinal cut.
Fixed historical paths do not discover another live writer.

The log reader opens the sampled physical files and makes a bounded snapshot of
the requested logical ranges. Each receipt binds path, device/inode, metadata
and lineage cuts, sampled size, and SHA-256 hashes of contiguous complete-record
chunks, including bytes omitted from display (such as tool results and
bookkeeping). The healthy automatic tail verifies its last consumed chunk and
the complete added records; a same-size file change or failed boundary triggers
bounded reconciliation. On Linux, an exact unchanged observation uses a
boundary-hash-only equal shortcut. A machine with an already installed Bun can
validate small plain appended records without Python startup; any unsupported
event/host goes through the same bounded Python receipt reader with the
established projection filter. Bun is not a new requirement. That tail check alone does **not** prove arbitrary
earlier bytes still match.

Manual Refresh verifies all retained chunks, even if size and inode are
unchanged. It sends only the projected records in a changed suffix or new
append, preserves exact unchanged record references, and keeps the immutable
conversation on an equal projection. A new physical generation reads a bounded
page of its validated lineage, never a concatenation with the discarded tail
of the old generation. An unchanged logical thread keeps valid earlier pages
and presentation state; another owner/thread retires the previous authority.
The native row revisions distinguish changed records at reused offsets.
Exact unchanged message rows can retain their prepared references; shifted,
uniquely identical records can preserve a Find or scroll anchor, but their
physical offsets/action IDs are new. Expanded tool output verifies the
containing receipt range instead of reading blindly at a previously used offset.

The receipt path limits retained raw bytes to 16 MiB, projected output to 8 MiB,
and a full verification to 10,000 retained provider records, in at most 512
receipt chunks (ordinary chunks finish after 256 KiB or 128 complete records).
Discovery and lineage inventories are bounded too. If a range, line, inventory,
or output cannot be verified within these bounds, the last good same-scope data
remains nonfresh with a visible read error; a successful boundary-only tail
must not clear a failed full verification. Explicit earlier pages use the same
receipt and cap. The manual publication boundary rechecks retained sampled bytes
and writer discovery, plus the exact core terminal/link before publishing the
cursor and reconstructed conversation together. The normal follower keeps its
existing automatic read and watch/fallback cadence, using its last verified
source and a fresh scope/inventory fence. No additional poll or timeout is
introduced. A click after a manual sample starts latches one trailing forced
read, while clicks before the sample and further overlapping clicks coalesce.

This verifies the provider's committed JSONL data, not unrecorded output.
Separate core, file and view operations do not create an atomic transaction
with the provider. A registry still naming an older valid recording with no
contradictory evidence cannot be repaired by guessing another account or log.
An incomplete record, ambiguous writer or changed receipt is not a successful
Refresh. A later sample can recover through the existing follower or Refresh.

Reproduce the synthetic overwrite before and after using
`node test/fixtures/chat-reconcile-replay.mjs <tree> --assert-fixed` (omit the
assertion flag on an accepted-base archive). The real receipt tests are
`bun test core/chat-receipts.test.js service/chat-refresh.test.ts service/chats.test.ts`.
Run the actual task-body and prepared-row tests separately with
`bun test test/native/task-chat-loading.test.ts`. An opt-in matched benchmark
uses `SHEP_RECONCILE_BENCH=1 bun test test/native/task-chat-loading.test.ts -t
"matched recorded read"`; copy the same fixture into a clean accepted archive
to repeat the baseline. Its numeric-only trace records synthetic provider
commit, request, sample, data and prepared-plan boundaries; receipt checks
are counted separately from data samples. These are controller and description
preparation measurements, not native input, paint or real provider timing.

### Unavailable native core metadata reads

Native Chat owner reads, the persistent Chat/Terminal switch controller, and
Machine links can repeat one metadata query when hc returns exit 5 with a
structured `unavailable` error. `core/core-observation.js` restricts this to
terminal get, machine list and labelled terminal list queries; the owning read
lane or switch controller must still be current before that second observation.
Callers retain their record validation and publication/identity guards. The
second result is final, so persistent failures still produce stale/unavailable
feedback with the last good content retained. Missing records, invalid data and
other refusals do not retry. This helper does not admit a send, login, keep,
placement, retirement, or any other mutation, and it cannot repeat a structural
operation with a lost receipt.
