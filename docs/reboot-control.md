# Reboot preparation: checkpoint, confirmed terminal stop and resume (stage 3)

Stages [1](reboot-inventory.md) and [2](reboot-admission.md) supply owner-local
managed observations and the durable start barrier. This stage adds an owner
journal and shared controller protocol. [Stage 4 Spaces controls](reboot-controls-ui.md)
consume that protocol in native and web. Neither stage performs an OS reboot. It does not enable the remote Feature gate or change Chat's turn Stop.

There are two **different** modes:

- **Prepare (yellow): manual checkpoint only.** The verified exact-instance
  input and normal-exit capability is still unavailable. No helper sends a
  checkpoint prompt, presses a key, answers a permission request, waits out a
  draft, or escalates yellow into red. Show the guidance in the exact agent's
  verified conversation: ask it to save existing work and progress, start no new
  tasks, and exit normally when safe. No forced commit/push, new task, or
  Task Ready/Done acknowledgement. If there is a draft, pending permission or
  uncertain foreground, leave it to the person; never paste into a shell.
- **Stop now (red): supported best-effort terminal stop.** Explicitly accepted
  product decision after SHEP-98. On a reviewed compatible core, call its
  documented owner-local `terminal.kill`, equivalent to `hc kill`, only for
  freshly verified, confirmed managed targets. **Not atomic exact-instance
  stop.** A foreground/terminal replacement can race the final check and the
  call. The terminal program and its foreground job can end abruptly, losing
  unsaved work or in-progress tool/permission activity. Observed dependent
  children are refused, but a new child/job may appear in the residual race;
  absence of a listed child is not an isolation guarantee for inherited or
  background processes. Detached programs may survive. The exact atomic
  capability remains false. No signal, raw PID/group or name selector,
  interrupt, shell composition for stop, pane/space close, core/OS stop,
  implicit install, or SSH fallback.

## Owner protocol v1

The caller uses the existing verified owner route to the **already installed**
helper. `herdr-task --on … reboot-control` is refused before its install path.
The owner checks its default core ID and protocol and uses the existing local
socket. No helper starts a missing core to observe/stop it. The following is
an API contract, not a live-agent test procedure:

```text
herdr-task reboot-control '<one bounded JSON request>'
```

Each request has `version: 1`, the expected `owner` core ID, `operation` (the
unique stage-2 hold ID), `plan` (a unique bare plan ID) and `op`. Begin with
`reboot-admission` hold and wait for admission to drain. A plan records the
observed owner/core process generation, preparation epoch and exact target
identity set, separate uncertain rows, role counts and exclusions. A plan may
be replaced by a new ID under the same hold after a known refused dispatch or
resolved drift. Old plans remain inspectable, not executable. The owner's
journal and the same short journal/execution locks persist the claims and
receipts using atomic replace and fsync. The internal journal changes to schema
2 on the first freeze (or schema 3 if startup recovery receipts exist) so a stage-2-only helper refuses it instead of exposing
private resume evidence or replaying stopped work; the public protocol stays 1.
No lease, timeout or core restart clears a claim.

| `op` | Additional fields | Meaning |
| --- | --- | --- |
| `freeze` | `mode`: `manual-checkpoint` or `best-effort-terminal-stop` | Freeze a fresh owner inventory while held and drained. A repeated plan ID returns that same plan, never a new selection. Red requires the reviewed 0.1.21 generation-1 core schema (`terminal.kill` with `terminal` and optional `caller`); incompatible/unknown cores refuse it. |
| `status` | — | Durable redacted journal, even without a running core. Never readiness by itself. |
| `checkpoint` | `target`, `stage`: `checkpointing`, `acknowledged`, `exiting` | Record the person's manual progress report in yellow, not a delivery/agent/exit receipt. Stages are ordered; no terminal input. |
| `confirm` | `confirmation` | Confirm red's complete frozen scope and identity set, not count alone. No dispatch. |
| `stop` | `target`, same `confirmation` | One confirmed target only; no bulk RPC, replay or successor selection. |
| `reconcile` | — | Fresh owner inventory and exact retained finished/process evidence; update outcomes, no actions. |
| `abandon` | `target`, `inspected: true` | After cancel (or verified startup retirement of that exact old hold) and observation of an unresolved stop, explicitly settle its admission claim as inspected **unknown**, not stopped. Never retry it. |
| `resume` | `target` | After releasing this hold, deliberately launch the saved exact session/account in a new managed terminal; no fresh handoff or first message. Requires verified stopped evidence. |
| `resume-reconcile` | `target` | Observe the one recorded resume intent and, if exact, publish its durable role/session successor. Never launch it again. |
| `resume-abandon` | `target`, `inspected: true` | Explicitly settle an inspected unresolved resume as unknown, not verified; never replay it. |

Cancel/release/rearm remain stage-2 owner admission operations. Cancel stops
future claims, not an already admitted call; release cannot cross an unsettled
claim. Deliberate release in the same core preserves automatic lanes' disarmed
state and does not dispatch anything. On verified newer owner-core startup,
[admission recovery](reboot-admission.md#startup-after-a-verified-new-owner-core)
retires an obsolete hold and disarms and invalidates its plan for stop, while
retaining target/confirmation/dispatch/resume evidence and exact successor
gates. Startup is not a stop or resume receipt. Generic admission finish/resolve cannot clear a stop/resume claim.
An inspected unknown result is retained and cannot be submitted again just by
changing the plan ID. Operation IDs with persisted plans cannot be reused.

### Red confirmation and dispatch

Confirmation has exactly these fields (illustrative structure; the actual
scope and full identity strings come from the freeze receipts):

```json
{
  "operation": "unique-hold-id",
  "scope": [
    {"owner": "verified-core-id", "plan": "unique-plan-id", "targets": ["<full identity hash>"]},
    {"owner": "offline-core-id", "plan": null, "targets": null}
  ],
  "count": 1,
  "risk": "abrupt-work-loss-and-non-atomic-terminal-stop"
}
```

`count` counts verified targets, not unknown agents. The consumer displays
selected machine names/aliases, roles, verified count, uncertain/excluded
rows, unknown owners and the full frozen identity set. The owner independently
checks its exact set, count consistency, operation, mode, confirmation and
active claim; it never delegates to another owner. The shared controller
`core/reboot-control.js` freezes selected direct owners, deduplicates aliases
by core ID/session, uses only the frozen verified route, confirms every
reachable scope member before any dispatch, checks all previously reachable
owners before each deliberate stop step, and reduces owner observations.
An unavailable owner is **unknown**, not zero; a change or lost receipt
invalidates the controller plan and requires reconfirmation. A consuming
controller must persist that invalidation and frozen scope with its plan.
An initially unavailable owner is not silently added if it reconnects.
Cross-owner observations cannot be atomic.

Before the stop call, the owner persists a target-specific one-shot dispatch
claim, acquires a fresh inventory on its existing verified connection, checks
the entire remaining frozen set, and rechecks the actual local terminal,
provider logical session/account, root and foreground process starts,
creation/role/owner/worktree claims, dependency set and core generation.
The confirmation hash includes these observations and durable role claims;
it is not a core-minted action fence. Only the bare verified terminal address
is passed to the supported core call, without a `caller`. No retry after an
uncertain dispatch. A **known not dispatched** refusal records failure and
requires a new freeze/confirmation. If drift is observed, no later confirmed
target is dispatched until reconfirmed. No automatic escalation.

A receipt only reports a request outcome. A verified stop needs the retained
authoritative `finished` record, original terminal creation and role binding,
compatible core generation, documented exit reason/code or signal, and the
original root and foreground process observations gone (or exited/reused
with distinguishable Linux boot/start facts). A changed foreground/retained
shell, missing history, new core generation, unreadable process, timeout,
idle, disconnect, or receipt alone is unknown. A finished observation is
proof about the intended old observation, **not** proof that the terminal call
was atomic, caused that exit, or affected no successor in the residual race.
The same reasoning applies to natural exit in manual preparation. Reconcile
can record a verified finish even after a lost reply, without dispatching.

### Result and readiness

Each target has `identity`, redacted `info` (owner-local address, role,
space, canonical task/Feature, provider kind, session, opaque account
correlation and process observation), `agentStatus` (informational status at
freeze), `state`, `dispatch`, checkpoint report, stopped evidence and resume
status. States are `requested`, `checkpointing`, `acknowledged`, `exiting`,
`verified-stopped`, `unknown`, `failed`. `dispatch` separately distinguishes
no call, attempted, receipt, known not dispatched and uncertain. Private
provider launch arguments, paths and saved role records remain in the owner
journal, never in a controller response or generic admission status.

`ready` in an owner response is **owner-local** and fresh: exact hold active,
no outstanding admission claim, current verified owner generation, complete
inventory with zero live managed/uncertain rows, every frozen target verified
stopped, no drift/unresolved previous target or uncertain candidate in this hold (and
red confirmed).
The shared reducer requires this independently on **every** frozen selected
owner; disconnect/unknown/incompatible means not ready. Neither cached status,
checkpoint acknowledgement, absence of a terminal nor the admission barrier
alone establishes readiness. This is not a whole-computer claim: excluded
terminals, helpers, background jobs, services, cores and other machines may
still run.

## Deliberate same-session successors

The stop journal preserves the owner-local saved provider log, explicit
account, logical UUID, launch arguments, role/slot or canonical task/Feature
claim and work folder. No history, task progress, worktree, queue, approvals
or settings is consumed by stop, cancel or release. A resumed Worker needs
its exact current owning Assistant (Feature binding where applicable) and
existing registered worktree; resume appends only its verified agent entry,
not a new task or status change. A Feature successor updates its existing
record and `sessionOwner` with a separate durable `rebootSuccessors` receipt;
the original creation/launch receipt and logical task binding stay immutable.
Old exact finished Feature holders may remain in history; a live predecessor
or unknown claimant refuses. The accepted view/session resolver uses the
current receipt, not the original terminal alone. Old views are not closed
or deleted by resume. Native/linked Feature enabling is independent.

Resume is explicit, one-shot managed admission after release. It reuses the
existing launch wrappers, exact saved-account resolver and verified session
capture; no shell paste, first prompt, fresh fallback, or task replay. A
terminal launch receipt alone is not success: the unique intent-labelled
successor must show the exact provider session/account/folder and durable
role claim. A generic tab already holding that session also blocks launch.
Missing log/profile/folder, incompatible owner, duplicate session, changed
record, unavailable owning Assistant or missing safe native Assistant slot
refuses (use the saved session history manually where appropriate). Only the
same default owner may reconcile the exact intent; a different core generation
or ambiguous launch remains unknown. The core is not an atomic compare-and-
launch provider and this does not enumerate detached providers. Old terminal
records and unresolved resume attempts are protected from automatic recovery
and generic fresh-session fallback even after rearm, including task Start,
Tell/Fix fallback, provider retry/backup and ordinary managed role launch.
After deliberate or verified startup scheduler rearm, affected tasks remain pinned against automatic
completion, merge, worktree tidy and archive until an exact successor is
verified or a subsequent explicit acceptance/completion is recorded. This
does not revoke an already authorized external merge.

## Evidence boundary

`test/test_reboot_control.py` uses guarded scratch journal, task/catalog/log
files and fake owner/core/process/launch facts; `core/reboot-control.test.js`
exercises the shared reducer and frozen routes with fake connected/offline
owners. `test_reboot_inventory`, `test_reboot_admission`, remote-session and
Feature tests remain prerequisites. These prove the implementation's refusal,
journal and reconciliation decisions against synthetic interleavings, **not**
a live core's exact process semantics, platform isolation, actual provider
resume, an OS reboot, native/web pixels, or an atomic check-to-kill contract.
SHEP-98's actual inert-core evidence supports the documented existing method
and child/exit boundary, not this stage's live execution. No live agent stop,
permission answer, setting change, remote install, deployment or reboot is
part of this stage's proof.
