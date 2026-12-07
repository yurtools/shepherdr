# Reboot preparation: scoped owner admission

Reboot preparation is an explicit **pause on new managed work**, not an
always-active machine-wide operation slot. During normal operation,
unrelated tasks, Features and role launches proceed independently. Existing
conversations, progress reporting, task completion, acceptance and bookkeeping
remain usable during preparation; a branch that needs a new Worker or another
work cycle still checks the launch pause.

The [inventory](reboot-inventory.md) observes managed instances.
[Owner control](reboot-control.md) separately requests cooperative handoffs,
records reported progress and provides explicitly confirmed best-effort
terminal stop and exact saved-session resume. None of these reboots the OS
or changes the separate remote Feature enablement gate.

## Owner protocol v1

The native/service adapters use the already installed helper on the verified
owner route. Linked calls supply that core's ID; no implicit install, SSH
fallback or alternate owner discovery occurs. The following illustrates the
API, not a procedure for testing against live work:

```text
herdr-task reboot-admission '<one JSON request>'
```

Requests use `version: 1` and `op`, with the expected `owner` when linked.
Current adapters identify `admissionMode: "scoped"` and require the same
capability in replies. The external protocol remains 1; the internal journal
is schema **4**. Older helpers must refuse that journal instead of ignoring
scoped receipts or replay fences. Changed owner, incompatible protocol and
unreadable/corrupt state refuse the affected launch/control action.

| Operation | Additional fields | Meaning |
| --- | --- | --- |
| status | none | Read-only hold, epoch/revision, independent `attempts`, retained legacy `claim`, recent receipts, launch-drain status, recovery diagnostics and cleanup candidate. Not reboot readiness. |
| startup | none | Owner-local verification and retirement of a strictly older preparation. No supplied clock/generation, dispatch or terminal input. |
| hold | operation, revision | Atomically pause new managed launches and wakes. Same active operation is idempotent; ended IDs cannot be reused. |
| cancel | operation | Remove this exact launch pause and restore scheduling immediately. Keep outcome evidence; delivered requests and completed stops cannot be undone. |
| release | operation | End the exact pause and restore scheduling without dispatch, replay or implicit resume. Unknown target outcomes do not prevent release. |
| rearm | operation, lane | Compatibility operation for remaining legacy reboot disarms. Current cancellation/release needs no lane-by-lane rearm. |
| cleanup | operation, revision, held, lanes | Revision-checked shortcut to release the exact hold and restore only its observed reboot disarms. Unrelated execution/uncertainty does not reserve the machine or settle its target. |
| claim | kind, optional scope/lane/born/epoch and target fields | Register a scoped launch intent; only a conflicting target or active preparation prevents it. |
| dispatch / first-effect / finish | exact token and action fields | Dispatch once, save its receipt and settle that attempt; ambiguous outcomes stay recorded. Native role dispatch is a restricted adapter, not an arbitrary command proxy. |
| resolve | token, revision, inspected: true | Compatibility inspection for an exact retained legacy claim. Not proof of exit or permission to repeat an unknown delivery. Stop/resume use their separate owner workflow. |

`state` is `released`, `draining` while held with registered launch
uncertainty, or `held`. `admissionDrained` concerns launch registration alone.
Pending role-restart evidence and unreadable recovery records are separate
diagnostics; they do not block unrelated normal operations and cannot prove
reboot readiness. This API always returns `ready: false`.

Cooperative delivery, reported saved handoff and verified process exit are
separate in the control API. Still-present excluded Reviewers/Advice/helpers
are listed for inspection and prevent its readiness assertion; ordinary
excluded shells, services and background programs remain outside that scope.

The journal lives in the owner's stable state root, `reboot-admission/`
(`layout.Where.reboot_admission`, `core/paths.js`). Atomic replace plus file
and directory fsync persist transitions. This state root does not move when
project data migrates. No lease or elapsed-time cleanup declares an uncertain
operation successful or failed. Scratch tests isolate their stores; a real
owner cannot bypass the record by selecting a different task store.

## Short registration, independent attempts

A short exclusive journal transaction orders activation of the reboot pause
against registration of a launch. A launch admitted immediately before the
pause may finish; its receipt remains visible while preparation drains.
Later launches are refused. The lock is not held across a provider call,
subprocess, task/catalog save or controller round trip.

Ordinary bookkeeping contexts are lazy: they create no durable attempt
unless an actual effect needs a receipt. The existing task/catalog/tick
locks continue to protect their own records. An effect reserves an explicit
target scope, such as its canonical task, role slot, recovery instance or
Advice attempt. Nested calls reuse that attempt and can add target scopes.
Independent targets do not compete for one machine-wide slot.

Before external dispatch, the helper persists `dispatching`; after a confirmed
response it records a receipt. The enclosing command retains the attempt
through its durable task/catalog save. A failed save or missing response
retains uncertainty for those targets. A retry against the same target must
reconcile that outcome; a Worker in an unrelated Feature can still start.
Per-attempt process locks protect live attempts from settlement races. A
process exit releases its OS lock but does not prove its dispatch failed.

Legacy global claims remain diagnostic evidence after migration. They do not
become a global normal-operation blocker. Old tokens cannot acquire another
launch simply by upgrading their helper. Existing Feature create/launch/view/
session receipts and task review receipts remain the authorities for their
own lifecycle; observation of an existing launch does not launch it again.

### Scope and interrupted restarts

Managed Codex same-session role restarts retain their separate durable
attempt, exact process checks and saved session/account. The old process
must be verified stopped before a replacement starts. A confirmed launch
with unverified provider ownership remains pending for that role and for
reboot readiness, while unrelated work continues. A lost response follows
that exact attempt instead of starting another one. Release the reboot pause
before deliberately recovering a restart. See
[Restart recovery](reboot-controls-ui.md#restart-recovery).

## Scheduling after cancellation or release

Both actions remove the hold and activate the reboot-controlled lanes in one
transaction. Their positive timestamp cutoffs establish a new event baseline;
there is no additional per-lane approval workflow. They do not change user
pauses, queue/resource limits, automation enabled settings, approvals, task
states, worktrees, progress, profiles or saved sessions.

| Behavior | After cancellation/release |
| --- | --- |
| Existing eligible queued/scheduled tasks | Resume under ordinary dependencies, user settings and limits. |
| Timed/event automations | Record missed historical occurrences at the new baseline; do not create catch-up tasks. |
| Restored role starts and delayed first messages | Preserve text/receipts; reject stale epochs, old intent times and unknown delivery rather than replay them. |
| Automatic recovery/provider retry | Preserve exact account/session checks; old lost shells/cuts need deliberate recovery. Newly observed running sessions can be captured for future recovery. |
| Advice | New eligible requests follow normal settings. Old queued attempts do not launch merely because the pause ended; no permission answer is supplied. |
| News and Autopilot | Preserve communication needed by existing work. Autopilot wakes that start another work cycle respect preparation and establish a fresh baseline; old pending wakes are not replayed. |

Cancelling cannot retract a delivered handoff request or restart an agent
that stopped. Intentional stopped/unknown targets and exact-session resume
receipts remain protected from automatic fresh-session fallback. Releasing a
pause does not accept a task, authorize a new merge, or establish a successful
handoff. Explicitly authorized ordinary completion remains available.

## Startup after a verified new owner core

Reloading a window or web page is not evidence of reboot. The local service,
controller read, normal tick/scheduler startup and launch paths share the
owner-local reconciliation. A linked controller does not invoke startup on
its peer, choose another route or infer the peer's clock. Each owner checks
its already running default core; a missing core is never started to inspect it.

The installed generation-1 core exposes `core.id`, version, PID and
`uptime_ms`, not an absolute start epoch or generation UUID. On Linux the
helper verifies the read schema and persisted owner, matches socket-peer
UID/PID to core status, and binds kernel boot ID/start ticks to that PID.
It cross-checks uptime milliseconds against `/proc/stat`, `CLOCK_BOOTTIME`
and paired wall/boot samples to derive a conservative earliest start bound.
Unresolved identity, unsupported platform/kernel facts, skew or malformed/
future times leave preparation unchanged.

New holds retain their verified generation and boot anchor, or an explicit
unknown stamp. Release preserves the original hold time/generation. Times
are Unix milliseconds and must predate the conservative start bound. A
same-generation hold or frozen plan is not cleared even if its wall time
looks old. Legacy records without a stamp use their hold time, older frozen
plan, or release timestamp as the conservative bound. If that evidence cannot
prove age, use explicit release/cleanup; do not guess from elapsed time.

Observation happens outside the short journal transaction. A revision CAS
and the existing nonblocking startup execution lock prevent a late observation
from retiring a new hold. Verified older holds/disarms are retired, with a
new cutoff/epoch when the barrier changes; already active lane cutoffs stay
intact. Older plans are invalidated, never erased. Schema 4 recovery receipts
retain previous hold/release, verified generation/start bound, restored lanes
and outstanding legacy/scoped attempt phases.

Only attempts proven older than the new core are marked startup-invalidated.
Their tokens, receipts, target scopes and uncertainty remain, and late
old-token dispatch/finish is refused. A newer/current attempt is preserved
without being invalidated or keeping an obsolete reboot pause alive.
Stop/resume outcomes remain unknown unless their exact owner reconciliation
proves more. None becomes a global block on unrelated normal work. No restart
proves that an individual call succeeded or failed.

The local controller projects only this owner's durable recovery receipt:
it invalidates old confirmation/CAS state, retains unknown pending evidence,
and does not silently release a mixed/remote scope. Existing prepared task/
Worker/session pins remain until the ordinary exact successor or explicit
acceptance/completion conditions are met.

## Compatibility and evidence boundary

This journal covers cooperating current helper, native and service launch
paths on the default owner installation. It cannot fence raw Terminal
commands, unrelated core sessions, detached processes or older controllers
that directly call core APIs. New adapters require scoped capability; an old
client cannot be made safe retroactively. No atomic exact-instance send,
cross-machine stop or whole-computer readiness is claimed.

Guarded admission/startup tests use scratch journals, real scratch Git/task
lists, fake core responses and competing helper processes, including abrupt
exit and missing receipts. Handoff tests separately distinguish message
delivery, manual progress and process exit. These tests do not stop/reboot a
live agent, answer permissions, alter live settings or certify core atomicity.
