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
4. **Other read panes** (artifact lists, task detail and PR implemented in SHEP-112): exact owner machine,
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
