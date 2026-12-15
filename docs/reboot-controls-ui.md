# Managed agent controls in Spaces

Open **Reboot** in the Spaces heading, or the power-shaped managed agent
controls button in a machine's heading. The native and web dialogs use the
same controller and owner protocol. A single local computer needs no linked
machine or running Assistant to open the controls.

The Spaces heading covers this computer and the displayed directly linked
machines. A machine heading selects just that machine. The preview names routes,
deduplicates verified aliases of the same default owner, and retains unreachable
or unverified selections as unknown. It does not traverse other machines'
links, discover other hosts, or install helpers. Counts distinguish verified
managed Assistants, Feature Assistants and task Workers, uncertain candidates,
and exclusions. Known incompatible versions are unavailable for red; only an
actual owner freeze establishes the reviewed terminal-stop capability.

## Prepare for reboot (yellow)

Inspect the scope, then **Hold managed starts** and **Freeze exact target
preview**. Preparation pauses new managed launches and automatic wakes that
start another work cycle. Running conversations, owner updates, completion
and ordinary bookkeeping stay available. Normal operation has no reboot-
specific machine-wide operation slot; unknown work on one target does not
block unrelated tasks.

The frozen yellow workflow sends one cooperative request to each supported,
verified running target. It asks the agent to reach a safe stopping point,
save progress/handoff context using the project's conventions, report remaining
work, blockers and child status, and pause further work. It does not force a
commit, push, permission answer, process exit or Task Ready/Done transition.

Each target shows delivery separately from handoff progress. **Request
handoff** is available for a missing request or a known pre-dispatch refusal;
unknown delivery is inspected, never automatically resent. A compatible
conditional agent-message route is required. The helper rechecks process,
session and ownership immediately before sending, but the core has no atomic
exact-instance send: a replacement can race that final check. Known shells,
blocked prompts and uncertain foregrounds receive no request. If the route
is unsupported, request the handoff in the verified conversation yourself.

The manual checkpointing, acknowledged and exiting buttons record the
person's reports. A delivered request does not automatically advance those
stages, and none of these reports proves process exit. Excluded Reviewers/
helpers are listed separately and remain unprepared by this workflow. While
present, they prevent a readiness assertion; inspect their conversations and
child status instead of treating them as prepared.

**Refresh verification** reads the owner journal and observes the retained exit
evidence. All selected owners must freshly verify every target stopped, zero
live managed/uncertain rows, no unresolved launch/stop/resume or restart
evidence, and the exact active launch pause. The readiness indication refers
to that observation and expires
on the open dialog; reopening never asserts cached readiness. Unknown,
unsupported, failed or disconnected owners are not zero agents. Acknowledgement
or a dispatch receipt is not confirmed stopped.

## Stop now (red, best effort)

Inspect the scope, explicitly hold and freeze, then review the full instance
identities and exact verified count. **Confirm … · best effort** records the
scope, including known unavailable owners; it does not dispatch. Each
**Stop [role and terminal] · best effort** is a separate deliberate action against a
frozen managed target. Observed drift, a changed route, or a lost/uncertain
receipt invalidates confirmation and prevents further steps without a fresh
freeze and confirmation. There is no automatic retry or escalation from yellow.
Unverified owners without even a known core identity cannot participate in a red
confirmation; select a smaller verified scope.

This uses the reviewed owner-local terminal-stop contract of
[stage 3](reboot-control.md), not an atomic compare-and-stop primitive. A
foreground or terminal replacement can race the final check; new jobs or
dependent children can appear in that race. The terminal program and its
foreground job may end abruptly, losing unsaved work or tool activity.
Observed dependent/ambiguous candidates are unavailable. There is **no**
guarantee of no collateral, no exact atomic delivery/stop, and no alternative
signal or shell stop. Detached programs may survive.

Neither mode reboots the computer. Ordinary terminal tabs and shells, helpers,
reviewers, services, cores, the OS, detached/background programs and unlinked
machines are not targets. The Chat turn interrupt and permission cards are
unchanged. The separate linked Feature enablement gate is unchanged.

## Cancel, release and deliberate recovery

Beside **Reboot**, **Release reboot hold** (open-lock icon) offers a shorter
cleanup for an obsolete or deliberately cancelled preparation, including in
the same core. Its scope is exactly the Spaces heading or selected machine
heading. A verified hold **or** released preparation with reboot-disarmed
automatic lanes enables it. A clean or unverified scope is disabled; a small
question mark identifies unknown status (including a mixed scope). The read
is refreshed with the displayed machine links, after managed control actions,
and on web reconnect; it is not an inventory or a readiness assertion.

The confirmation identifies each verified owner, operation and exact
remaining lanes. Unknown owners are listed and excluded, not silently treated
as clean. A blocked verified owner prevents confirmation; inspect the reason
in **Managed agent controls**, or select a smaller scope. Cancelling this
confirmation leaves the journal untouched. Confirm releases only those exact holds and
restores only those still-disarmed reboot lanes. It never touches a user's
automation pause, queue limits, resource settings, saved session, or work.
Existing starts subsequently follow their normal settings and admission rules;
old deliveries are not replayed. An owner with a hold from another controller
can be deliberately cleaned without adopting that controller's frozen plan.

An owner revision change or changed route refuses cleanup. An unrelated
execution or uncertain target does not prevent ending the reboot pause and
is not settled by cleanup. A missing transport
receipt leaves the controller's exact pending cleanup recorded; inspect it in
the original managed controls dialog. Only an exact durable owner receipt
settles it; it is never automatically replayed. If the receipt cannot be
verified, use the owner journal inspection workflow. Scope cleanup is not
atomic across computers: a prior verified owner may already have been
cleaned when a later one refuses. Fresh status shows what remains.

Close only closes the dialog. **Cancel preparation** invalidates the plan,
removes its launch pause and restores scheduling. **Release hold** ends the
exact owner's pause with the same scheduling restoration. Neither needs
lane-by-lane rearm or settlement of unrelated uncertain targets. Positive
release cutoffs prevent old inputs/events from replaying. Neither action can
undo an already admitted call, retract a handoff request, or restart a stopped
agent.
Inspect uncertain stop/resume outcomes, including their durable owner journal,
before explicitly marking an unresolved result inspected/unknown. That action
is not proof of exit. Some unresolved owner claims require operator inspection
outside this dialog; never clear them by timeout.

After release, **Resume saved session** is a deliberate per-target attempt for
a verified stopped instance, not a fresh conversation. The existing owner
helper verifies the precise
session/account, role and task/worktree conditions; it can refuse a resume.
Finishing the controller's preparation does not delete owner history or
replay anything. Compatibility cleanup remains available for legacy
released-but-disarmed records; current release does not create that state.

After a **verified new owner core starts**, the owner-local startup check
retires a strictly older reboot-only hold and restores its still-disarmed
automatic lanes. It also invalidates obsolete stop preparation and updates
the local controller on reopen (the recorded badge refreshes if startup
settles late). Same-core window/service restarts, unverified start times,
and current/newer holds remain held/disarmed as before. A controller on a
different computer never clears an owner's gates: each linked owner must
verify its own new core. Cached remote rows require explicit refresh. The
new core is not proof of any agent exit, saved-session successor or
completed input. Unresolved legacy/scoped attempts remain visible and require
their exact recovery workflow before retrying the affected operation; they
do not block unrelated normal starts. A lost stop/resume remains unknown.
No old first message, stop or arbitrary session is replayed.
See the [startup contract](reboot-admission.md#startup-after-a-verified-new-owner-core)
for timestamp, platform and legacy evidence limits.

The native and serving web controller on the same computer share a local CAS
record beside the owner admission journal. It persists the frozen scope,
plan IDs, invalidation and in-flight mark before owner actions. Reopening
the dialog on that controller shows the recorded scope, not a new selection;
a stale dialog cannot authorize a new action. A lost controller receipt is
inspect/cancel only, never replayed. Startup retirement preserves its
unknown outcome and invalidates the old revision; mixed-owner scope is not
silently discarded or released. Other computers have their own controller
record; if serving moves, return to the original controller to manage its
frozen scope. A different existing hold is shown with its exact operation; deliberate
owner-only cancel and release are available when the owner permits them, but
no other controller’s stop confirmation or resume is adopted.
Very large scopes are refused; select smaller scopes. Mixed-version or
incompatible helpers fail closed. Current adapters require scoped admission
capability, and the controller never installs a remote
helper. There is no claim of atomic observation across owners.

See [inventory](reboot-inventory.md), [admission](reboot-admission.md) and
[owner control](reboot-control.md) for the actual process and journal contracts.

## Validation boundary

The controller suite uses a fake core and owner replies; the Python journal
test uses a guarded scratch record. The built web fixture exercises actual
dialog DOM and requests against those fake owners. The native transport
regression (`bun test test/native/reboot-ui.test.ts`) drives the actual dialog
and adapter against the same inert owners with the documented millisecond
`exec` contract, including slow replies, lost receipts and explicit reopen.
The 45-second helper deadline matches the web service; it is per helper, not
per dialog action. The native materialization fixture separately checks the
dialog description with inert synthetic state. None of these proves native
pixels/pointer interaction, actual core/provider stop or resume, a machine
reboot, fleet-wide readiness, or absence of the non-atomic race.


The cleanup regressions are in `service/reboot-cleanup.test.ts`,
`test/native/reboot-ui.test.ts`, and the guarded admission/control tests.
For browser proof, serve the accepted and candidate web builds on separate
loopback ports with `test/fixtures/reboot-ui-web.ts`. Open each origin in the
task browser, then run `bun test/fixtures/reboot-cleanup-browser.ts <task CDP URL>
<baseline origin> <candidate origin> <screenshots dir> baseline` (or
`candidate`, after opening that origin). The fixture uses synthetic
same-core released/disarmed records for the before/after, exercises actual
confirmation, cancellation, duplicate activation, refusal, and reconnect in
Chromium. The native fixture materializes the heading/confirmation without
real owner actions; native pointer events and pixels are not certified.

## Restart recovery

The native managed agent controls include **Restart recovery** for local
managed Codex same-session Assistant and Feature Assistant restarts. Failed
restart notifications also link there. Each attempt shows its Feature/space,
phase and short explanation. **Inspect** observes that exact attempt;
**Recover** is enabled only after fresh proof allows the next unattempted step.
Opening the dialog or starting the UI does not stop or launch an agent.

The owner records intent before its detached executor runs, verifies the old
process stopped before opening the saved conversation, and retains the original
account, session, role and Feature ownership. Surviving Workers are not killed;
existing core parent IDs remain unchanged. A lost UI response follows the saved
attempt rather than submitting another restart. Unknown stop/launch outcomes are
never replayed or cleared by age. A confirmed core launch with an unverified
provider remains a pending role and reboot blocker, while unrelated acceptance
can proceed. Release a reboot hold before deliberate restart recovery.

This path requires Linux process-instance evidence and refuses unsupported
owners before stopping anything. Fresh/non-Codex restarts, task model switching
and linked routes retain their existing adapters. The web service uses the same
local restart backend; the recovery dialog is native-only. Automated tests and
an inert native render fixture cover the path without stopping a live agent.
