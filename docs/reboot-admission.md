# Reboot preparation: owner admission (stage 2)

Stage 2 is the machine-owned **start barrier**, not a reboot or stop button.
The [stage 1 inventory](reboot-inventory.md) still observes exact managed
instances; the absence of an outstanding launch is not evidence of agent
exit. This admission API does not deliver a checkpoint message, permission answer,
stop or OS reboot. [Stage 3 owner control](reboot-control.md) uses this same
barrier for its separately confirmed best-effort terminal stop and manual
checkpoint guidance. The remote Feature gate remains unchanged.

## Owner protocol v1

An authorized local operator or the later control UI uses the installed
owner helper. On a linked machine use the existing verified core route and
execute its already installed helper, supplying that core's ID. No
`herdr-task --on … reboot-admission`, implicit install, or SSH fallback.
The JSON requests below illustrate the contract; they are not instructions
to run it on a live owner's work during testing.

```text
herdr-task reboot-admission '<one JSON request>'
```

Every request has `version: 1`, `op`, and the expected `owner` when linked.
The response includes `version`, owner identity and either result fields or
an error. Unsupported protocol, changed owner, corrupt/unreadable journal,
unsupported layout, and unknown operation fail closed.

| Operation | Additional fields | Meaning |
| --- | --- | --- |
| status | none | Read-only preparation state; `epoch`, `revision`, hold, unresolved claim, recent receipts, automatic lanes awaiting decisions, and the latest startup-recovery receipt if any. |
| startup | none | Owner-local startup reconciliation; only a verified older preparation is retired. No route, supplied clock, claimed generation, dispatch or input. |
| hold | operation (unique ID), revision (from status) | Atomically fence new managed operations and disarm automatic lanes. Same still-active operation is idempotent. |
| cancel | operation | Record cancellation; does not lift the start barrier. |
| release | operation | Release that exact hold only after admitted operations settle. No dispatch, replay, resume or rearm. |
| rearm | operation (last released ID), lane | Explicitly resume the selected automatic behavior, separately from release. |
| cleanup | operation, revision, held, lanes (exact ordered reboot-disarmed lane list) | Explicit revision-checked cancel/release/rearm for one verified owner, under its execution and journal locks. Restores only the listed still-disarmed lanes; refuses outstanding claims and unverified stop/resume receipts. No replay or dispatch. |
| resolve | token, revision, inspected: true | Explicit owner reconciliation while held (or for an exact startup-invalidated claim), after inspecting the specific unresolved claim. Refused while its owner execution lock is held. Never proof of exit or permission to repeat an unknown dispatch. |

`state` is `released`, `draining` (held, unresolved claim), or `held`
(held, claim settled). `admissionDrained` concerns admission alone.
`ready` is always false in this stage; later stages must combine a fresh
complete inventory and verified exits with the held barrier and no
outstanding claims, on every selected owner.

A compatible status includes a `cleanup` candidate (operation, held/cancelled,
remaining lane names, and a refusal reason if any). The shortcut uses the
existing cancel, release and per-lane rearm transitions in one short journal
transaction; it persists the exact cleanup receipt under the release record.
Owner drift or a live lock returns an explicit refusal without mutation.
A missing receipt is not proof of refusal or permission to repeat an action.
Older helpers without this candidate capability are unknown to the shortcut.

The journal and two locks live at the owner's **state** root in
`reboot-admission/` (see `layout.Where.reboot_admission` and
`core/paths.js`). This is a new state kind with no legacy predecessor.
It stays at that root even before/after migration, so a migration cannot move
an active lock. An atomic replace, file fsync and directory fsync persist
each transition; there is no lease or age-based clearing. The verified new-core startup
transition below is the only automatic release/rearm; *deliberate* cleanup is a separate confirmation; there is no change to resource limits, queue limits, automation enabled/paused
settings, approvals or account settings. Scratch tests isolate their stores.
A real owner cannot bypass the journal by changing its task-store selection.

## One admission barrier

The short exclusive journal lock linearizes hold against admission. A
durable exclusive claim spans each managed effect and its durable record save.
Actual Worker/role launches, delivery, automatic merge/completion and cleanup
remain guarded. Observing status, creating a task/Feature record and ordinary
acceptance without a new Worker do not claim the machine-wide barrier. Existing
task/catalog locks still serialize those records.
Nested helper calls reuse the same admission. The final invocation records
`dispatching` before the subprocess/RPC and a receipt before completion;
task saves made inside the admission are durable. A lost controller or
helper keeps the unresolved claim, not a retry lease. A previously admitted
operation can finish during draining. A later one cannot enter. If the
process died, the owner keeps its uncertainty until it can be reconciled
or an operator inspects the exact outcome; an unresolved direct in-flight
delivery is deliberately not clearable by a controller flag.

The execution lock protects an owner-local operation's live process; order
is execution lock, short journal transaction, then existing task/catalog/
tick locks. The journal lock is never held while launching, reading another
store, waiting on a provider, or making controller calls. Admission
contention reports busy rather than starting anything. The existing Feature
catalog's own durable create/launch/view/session receipts remain the authority
for Features. A start with a matching existing launch is observation only.

### Scope and interrupted restarts

Polling and scheduler passes take admission around their actual effects, rather
than holding it across the entire pass. An unresolved restart therefore does
not block unrelated task reads, additions or acceptance. If acceptance requires
a merge Worker, that dispatch must acquire admission before starting it; a refusal
leaves the task available for a later deliberate action. Dispatch receipts and
task saves remain inside the effect's claim. Legacy pass receipts are retained
for inspection; no age-based clearing or automatic retry is introduced.

Local managed Codex same-session role restarts use a separate durable attempt.
The old exact process must be verified stopped before replacement launch. A
confirmed core launch can settle its short global claim while provider/session
ownership remains unverified. Such an attempt stays fenced against fresh-role
or automatic recovery fallback and appears as `pendingRestarts` in admission
and reboot controls. It prevents reboot freeze/readiness; releasing the reboot
hold remains possible when no invocation is outstanding, allowing deliberate
restart recovery. A genuinely unknown dispatch keeps its global claim.
See [Restart recovery](reboot-controls-ui.md#restart-recovery).

## Pending decisions after release in the same core

Deliberate release permits deliberate manual managed starts, but automatic lanes stay
disarmed. Existing queue/schedule entries, worktrees, saved sessions,
progress, user holds, and old first-message/Advice records are not consumed
by release. Ordinary automatic maintenance (merge/tidy/retry) is also
suspended while held.

- **scheduler**: rearming explicitly consents to starting existing queued
  and scheduled tasks subject to the person's normal limits and dependencies.
  Missed timed/event automation occurrences are recorded as missed on the
  first post-rearm baseline; no historical task is created.
- **native**, **first-send**: only new provable intents; old restored starts,
  offline pending requests and first messages from a prior epoch require
  deliberate retry. The web retains a delayed first-message record rather
  than reconstructing its timer after controller loss. A failed first-send is not guessed to be unsent.
- **recovery**: resumes automatic recovery/provider retry only after rearm.
  Old lost shells and old provider cuts stay for deliberate recovery; an
  already running session observed after rearm may be captured for future
  recovery. No fresh fallback from a stale linked session.
- **advice**: held or disarmed requests show deferred, without creating a
  worker or an answer. Old queued attempts do not launch on rearm. The
  person can deliberately request a new attempt.
- **news**, **autopilot**: future automatic wakes/notifications only after
  rearm, with old pending messages kept or recorded as missed and a new
  event baseline. The person's settings and actual permission decisions stay
  independent.

Neither deliberate release nor startup reconciliation is an approval to merge, clean up, start over or stop a
conversation. The stage-3 journal retains intentional stop/unknown target observations
and deliberate same-session resume claims, without enabling automatic replay.
The exact atomic core capability remains unavailable. Readiness UI must
present pending and unknown outcomes explicitly.

## Startup after a verified new owner core

Starting/reloading the window or web page is **not** a reboot signal. On
owner-local startup the service, native controller read, and the first
automatic admission (including the standalone scheduler on a linked owner)
share the same journal transition. A late startup can retry a read after
unavailability/contention; there is at most one durable recovery per
preparation operation. A linked controller does not invoke startup on a
peer, discover new routes or infer the peer's clock. Each owner evaluates
its own existing default core.

The installed core 0.1.23 generation-1 `server.status` exposes `core.id`,
`version`, `pid` and `uptime_ms`, **not** a start epoch or a process
generation UUID. On Linux the helper negotiates the documented read API on
the already running default local socket, checks the persisted owner ID,
matches the socket peer UID/PID to the status PID and uses kernel boot ID
plus process start ticks as the generation. It cross-checks uptime in
milliseconds against kernel start ticks, `/proc/stat` boot time and
`CLOCK_BOOTTIME` using paired wall/boot samples; a conservative earliest
start bound includes clock/rounding uncertainty. An unresolved identity,
schema, process, clock disagreement, future/malformed timestamp, or a
non-Linux/missing kernel fact leaves the gates unchanged. The helper never
starts a core to check it.

New holds retain their verified generation and boot-time anchor (or an
explicit unknown stamp); release retains the original hold time and
generation. All preparation times are Unix **milliseconds**, and must be
strictly earlier than the conservative verified core-start bound. Same
generation stamps, including old frozen plan stamps, refuse even with a
misleading older wall timestamp. Legacy journals with no generation stamp
use their owner-bound persisted hold timestamp, or an older frozen plan
as a bound if the hold was already released, else the release timestamp as
the only bound. If a legacy hold was released after startup without a
retained original time/old plan, the helper cannot prove it stale: use
deliberate rearm. Historical clock shifts not recorded by legacy journals
cannot be retroactively measured; detectable skew, inconsistent generation
or timestamps near the bound are refused. New stamps also reject observed
same-boot clock-anchor changes.

The owner reads the journal revision and checks core facts outside
both locks. A still-live stamped preparation generation is a refusal
shortcut, not clearance. It then takes the existing nonblocking execution
lock (never breaks a live lock), CAS-checks and persists the local
transition under the short journal lock.
An older hold (including cancelled) is retired; only disarmed lanes are
rearmed, with a fresh cutoff at reconciliation and a new admission epoch
when a barrier actually changes. Already explicitly armed lanes retain
their cutoff. Old pending inputs/compound launches are not replayed. Prior
plans are invalidated, not erased. A recovery receipt records the old
hold/release, operation, verified owner generation/start bound, changed
lanes and any outstanding claim phase. Internal admission journal schema
3 is written on recovery (external protocol remains 1); an older owner
helper must refuse rather than ignore the new receipt/fences. Ordinary
configuration and task records are independent.

An unresolved old claim still blocks admission independently of the hold:
its token, original phase, receipts and exact target remain, and late
generic dispatch/finish using it is refused. For stop/resume claims the
display becomes unknown, not verified; their original phase/dispatch
evidence is retained. Inspect the exact claim using the owner workflow;
the ordinary restrictions for unknown direct delivery and distinct
stop/resume reconciliation still apply. Current-generation claims or
a live execution lock leave preparation unchanged. No restart proves a
particular call succeeded or failed.

### Durable barrier and fence inventory

| State, authoritative owner | Creation / normal clear | Consumers | Verified new-core startup |
| --- | --- | --- | --- |
| Admission `hold`, operation, timestamp, cancelled (owner journal) | Hold increments epoch; cancel keeps hold; exact drained release ends it | All managed start/mutation paths, readiness, role/Feature launch | Retire only proven older hold; retain receipt and reject operation-ID reuse |
| Admission `last`, epoch, lanes (owner journal) | Release retains disarms; rearm sets a timestamp per lane | Linked epoch, native role claims, delayed/compound intents | Retire disarms with fresh cutoff/epoch; keep explicit rearm cutoffs and old-intent refusal |
| `scheduler` (owner journal); task queue/schedule and automation `_rebootRearm`/missed records (task store) | Hold disarms, rearm sets baseline; queue/limits independent | `task-tick`, `scheduler-pass`, scheduled/queued start, automation, cleanup/merge/tidy, memory guard | Normal eligible queue resumes; old timed/event automation occurrences baseline as missed, not replayed |
| `native` (owner journal); `workspace.role.starts`, `coordinator.pending/opening/slots`, Feature creation/launch receipts (controller/catalog) | Hold disarms, rearm grants new intents; pending/uncertain owner/slot/launch identities settle separately | Native restored/new Assistant/Feature roles; linked and web launches | Lane restored; old epochs, offline unknown and exact pending claims still need explicit reconciliation; no new linked discovery or Feature gate change |
| `first-send` (owner journal); `workspace.role.first` (native/web shared record) | Delayed first-send keeps born/epoch; receipt clears exact record | `flushFirst`, web idle timer, `first-effect` | Lane restored; old text and unknown delivery retained/fenced, never replayed |
| `advice` (owner journal); deferred ticket, queued job `admissionEpoch` (Advice store) | Hold defers request; rearm allows new attempt; stale queued job retired on deliberate retry | Advice request, pass, independent worker launch | New requests admitted normally; old queued attempts not launched, no permission decision |
| `recovery` (owner journal); saved `admissionObserved`, provider retry/backup, lost shell and record stamps (terminal/task store) | Hold disarms, rearm cutoff permits new recoverable observation; exact session gates independent | `revive_pass`, provider retry/nudge/takeover, role restart/lost-session | Lane restored; old lost shells/cuts remain deliberate recovery; keep account/session/worker identity |
| `news` (owner journal); per-scope `_rebootRearm`, outbox, dispatching/unknown delivery receipts (news store) | Hold defers; rearm establishes fresh event baseline | Task/home/PR/main news and held news delivery | Future news resumes; old undelivered/uncertain records kept or missed, not replayed |
| `autopilot` (owner journal); `rebootRearm`, pending/inflight and events (Autopilot store) | Hold disarms; rearm resets occurrence baseline; per-space on/off independent | Scheduler autopilot pass, explicit run-now | Future wakes under normal settings; old pending marked missed, inflight evidence retained |
| Admission claim, recent settlements, execution/journal/task-handoff locks (owner journal/OS) | Claim before mutation, receipt/settlement or exact inspection; OS releases lock on process exit | All managed effects and manual scheduler fairness | No locks cleared; keep unresolved exact claim, mark old dispatch invalidated and report separately; no claim replay/expiry |
| Frozen `rebootPlan(s)`, confirm, targets, dispatch/stopped/checkpoint/resume receipts and exact prepared/pinned gates (owner journal) | Freeze under hold; deliberate stop/inspection/saved-session successor; user acceptance independent | Stop/resume, `prepared_terminal/worker/role`, `pinned_task`, archive/tidy/merge/backup | Invalidate obsolete plan for new stop/readiness; keep all history, exact session and worker pins, uncertainty and receipts |
| Controller `controller.json` revision, scope, phase, confirmation/pending, native/browser recorded badge (controlling computer) | CAS before action; explicit cancel/release/discard | Native and web Spaces controls | Project only local owner's durable receipt; invalidate old CAS/confirmation, retire local preparation phase and badge, keep prior pending evidence; mixed/remote scope remains for explicit observation |
| User settings, machine hold, queue/resource limits, task states, approval/account and remote Feature enablement (their existing stores) | Person's setting or ordinary task lifecycle | All existing guards | Unchanged; startup is not authorization to accept, merge, start arbitrary saved sessions or bypass limits |

## Compatibility and evidence boundary

The journal covers cooperating current helper, native and service paths on
the default owner installation, not every possible process on the host.
Old controllers directly invoking core launch/send, already queued calls in
old helpers, independently configured core sessions, raw Terminal commands,
and noncooperating older installs cannot be fenced by a userspace journal.
New linked starts refuse missing/incompatible owner admission, but an old
client cannot be made safe retroactively. The later UI must refuse to assert
machine readiness unless every managed start path is compatible. No core
exact-instance CAS or cross-machine atomic stop is claimed.

Guarded tests (including `test_reboot_startup.py`) use scratch journals/real scratch Git lists, fake core
receipts and competing processes, including abrupt helper exit. They do not
stop or reboot a real agent, change live settings, answer a permission,
contact a live remote owner or prove core atomic process control.
