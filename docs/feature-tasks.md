# Remote Feature Assistants: task ownership (stage 3b)

This is a gated, owner-machine task/coordination contract, **not enabled
remote Feature creation**. `REMOTE_FEATURES_ENABLED` is still false and
catalog `remoteLaunch:false` is intentional. Read the
[machine-owned catalog](feature-catalog.md), [fresh start](feature-launch.md)
and [exact session recovery](feature-session.md) first. Stage 4 and separately
authorized native/web acceptance remain prerequisites to enabling controls.

## Durable owner, canonical task list

A native Feature task has the existing bare `space` and `feature` plus
`featureOwner` in its owner-machine task record:

```json
{
  "owner": "core-id",
  "space": "sp1",
  "feature": "feature-id",
  "creation": "original-create-digest",
  "request": "original-launch-uuid",
  "session": "original-logical-provider-session"
}
```

No controller route, profile path, PID, tab, pane or repository name is part of
this identity. A core ID, space ID, Feature ID and original launch/provider
identity must all match. The task list's canonical folder, slug and numeric task
ID remain independent; e.g. `{machine, folder, slug, id}` on the client and
`slug#id` on its owner. Use the actual `herdr-task list` object's `folder` and
`key`, not the Feature folder, worker cwd, a bare ref, or a selected tab.
Two machines can have the same folder and ref. Git worktrees still use the
canonical repository, effective task settings and original branch/base
behavior on that machine. No Feature integration checkout is created.

`feature_tasks.owner` uses `feature_session.sync` and the stage-3a owner
proof; it never reimplements session discovery or recovers an Assistant.
Explicit and discovered native parents require the same unique exact
catalog, original receipt, current provider session/account and real
foreground. A retained live shell, conflicting/foreign labels, a missing
catalog, an ambiguous history, another core or another launch is not a
parent. `session-sync` can observe an already recovered exact generation;
only the accepted recovery API can actually reopen it. Saved task parents
are hints, not authority. A supplied wrong parent to a Feature dispatch
refuses; scheduler dispatch re-resolves its saved binding.

The native Feature's own owner-local `herdr-task add` and first `start`
bind after verifying its caller (not a worker, reviewer, stale shell or
qualified foreign ID). An explicit different space is refused, including a
qualified space that happens to have the same bare ID. An existing unrelated
space, Feature, started task or queue with another explicit parent is not
transferred. A genuinely unassigned first dispatch can bind before it
queues. Repeated starts do not jump the queue; scheduled/queued starts stay
queued when the owner is unavailable. Start, resume, switch, fix and backup
worker launch recheck the recorded scope and parent before launching.
Already-started native workers retain their task association; retries and
automatic shell recovery require a matching recorded worker and verified
parent. Worker/reviewer role choices and per-task overrides are still read
from the destination's effective settings; a Feature's account is not a
worker profile. No settings are pushed or policy changed by this feature.

New native workers carry `herdr.feature.binding` (the JSON object above) in
addition to the ordinary bare task/space/Feature/owner labels. Native task
worker selection checks that binding, recorded task address, machine and
canonical key. Old local Features without the native creation marker keep
legacy ownership, using a unique owner-local live foreground rather than a
labelled shell or a peer. Old label-only tasks cannot silently attach to a
native launch with the same Feature ID. Ordinary space Assistant lookup
and Autopilot eligibility are separate and are not expanded.

## Scoped owner helper and service handoff

The version-1 catalog capability adds `nativeTasks:1`. The ordinary
`herdr-task` CLI still works as before for owner-local callers and humans.
The following **additional narrowing flags** are for clients with a
verified native scope. They grant no new task or approval authority, and
must be passed to the **already installed helper on the owner**, using
existing trusted-link transport, not `herdr-task --on` (which can install a
bundle). An old helper must refuse rather than retry unscoped:

```sh
herdr-task list --all --read-only --json --feature-owner '<binding-json>'
herdr-task show APP-2 --folder /canonical/project --json \
  --feature-owner '<binding-json>' --task-key project#2
```

The same flags apply to existing `start`, `resume`, `switch`, `fix`,
`accept`, `later`, `edit`, `done`, `rm`, `reopen` and `unarchive`
operations. The owner verifies its own core ID and durable catalog binding;
single-task operations check canonical folder, stored key, ref, bare
Feature/space and binding under the list lock before mutation. These
checks do not authorize a new provider session; launching still requires
the live parent proof. Read/review of an existing task can work while the
Feature is paused; normal Ready evidence and decision tokens still govern
acceptance (the token now also includes the native binding when present).
A malformed or mismatched scope, obsolete helper or link failure refuses.
No implicit record moves, helper installs, namespace fallbacks, new policy
rules or input replay.

Service consumer (stage 4, no new routes enabled here):

```ts
import { verifiedFeatureTaskScope } from "./feature-catalog.ts";
// RemoteFeatureLaunch with service's existing catalog/hc/exec adapters.
const scope = await verifiedFeatureTaskScope(controller, trustedScope, id, request);
// {kind:"feature", machine, space, feature, featureOwner, address, folder}
// First checks nativeTasks, then verifiedOwner(..., readOnly=true).
const rows = compat.featureRows(scope); // scoped projection of machine rows
```

Use `featureOwner` from verified scope with `--feature-owner` and the
selected row's `key`, `folder` for owner operations. Identified native task
actions through the existing service require the client's expected
`featureOwner` (matched against the service row, never accepted as
authority); stage 4 must carry it from that verified selection. Generic
unbound native task actions refuse rather than redirect to a new owner. `featureRows` is a
projection, not an authorization or an independent session verifier:
recheck the link/provider at the action boundary, and pass the
owner-side guard. Do not use cached running state, infer scope from an
address, or enable generic web Feature chat/recovery. Generic web
delivery/restart for native-bound workers is also refused until the
dedicated Stage 4 route carries their original task binding. Service task rows and
`Compat.taskOf` retain the binding and canonical list identity. Review uses
machine plus recorded space and exact Feature binding; for an ordinary
space Review/news remain aggregate across its Features. Legacy news whose
refs collide cannot guess a folder. A remote legacy label can show
machine-scoped historical legacy news, not native Feature task actions.

## News, settings, review and worker permissions

Task news stays in the existing machine-local outbox. It carries the
recorded binding and re-resolves the parent before delivery. Missing,
paused, retained-shell or ambiguous owners hold still-relevant native
news; the same recovered logical session receives it, never the ordinary
space Assistant or a sibling. The existing settle/status replacement rules
and aggregate historical projections stay distinct from delivery.
Native settings notices enumerate verified Features separately, using the
existing destination-owned or pushed settings file and same space
worker/reviewer settings. No settings push, role override, policy or
Autopilot change is introduced. A new provider session's existing
SessionStart hook can convey the current settings block.

For native deliveries the owner uses the same conditional `terminal.send`
contract as SHEP-89, with stage-3a re-verification immediately before send.
Outbox and settings dispatch claims are persisted before input; a known
refusal can retry, an ambiguous receipt or process crash cannot automatically
replay the same message. Such a retained/unknown delivery is not a
confirmation; a newer still-relevant event/digest can supersede it. No
atomic core operation ties the foreground stamp to the send itself; the
condition plus exact preflight is the accepted existing input boundary.
Actual provider entry/receipt atomicity and mid-turn delivery need final
runtime acceptance.

Delegated permission review uses the request's existing hash-bound
context and ticket, including the requesting worker's durable task binding.
It verifies the canonical owner task and exact provider parent; an explicit
owner label cannot bypass native verification or designate a foreign or
ordinary Assistant. A missing/mismatched requester/owner gives unavailable,
not a different reviewer and not an implicit decision. The owner resolves the compatible registered helper using the existing
stage-2 account/hook check (including the helper-only path). The existing
request/hash/token, policy/deny-rule checks, exclusive answer and
designated-reviewer submission remain authoritative. No new default or
reusable permission rule is granted. A manual reviewer/child that lacks
the bound task-worker proof cannot be delegated as a native Feature owner.

The controller's native local inbox reads local ask paths. This stage
does **not** repurpose those paths or copy arbitrary requests/approvals
between machines. A linked Feature's copied worker decision is explicitly
unavailable in this chat. Known blocked workers are listed only within
the verified scope, with an exact machine, canonical key, Feature
binding and worker-address drill-in to the worker's terminal. Ambiguous
or unreadable workers have an unavailable notice without a guessed
drill-in. The existing worker's own UI and core permission hook remain
the decision surface. Stage 4 must either retain that explicit drill-in or
use an independently verified target-scoped, request-hash-bound policy
read/answer transport; never use a local ask path, allow unseen, or
broaden native approval permissions. The local existing Feature/ordinary
Assistant cards retain their established path. Unverified native rows
do not acquire copied worker actions in generic service Chat. Inbox
aggregate counts follow the recorded machine/space even while the
Feature is paused; a native per-tab badge requires a proved current
Feature view, not a cached tab/parent. Until that native display proof
is wired at final acceptance the synchronous Inbox exposes only the
aggregate count and exact task drill-in.

## Acceptance boundary

Guarded Python tests use real temporary Git repositories and task-list
writes, synthetic core/agent metadata with twin IDs and independent
stores, the accepted stage-3a capture/recovery fixture, mocked launch and
conditional receipts. Bun tests cover exact owner/session/task projection,
sibling versus aggregate Review, settings push mapping/protection and safe
unavailable drill-in. They do not prove live remote launch, real worker or
reviewer starts, real provider approval decisions, native pixels or pointer
events, link reassignment during native actions, actual mid-turn delivery,
actual remote hook compatibility, reboot, or fleet deployment. Stage 4
must connect the service/web entry points without lifting the gate, then
final acceptance must exercise both native and web with authorized,
independently authenticated linked test spaces. The gate stays off.

See [Stage 4 web lifecycle and final enabling gates](feature-web.md) for the
callable service-only web view and its remaining acceptance boundary.

[Stage 5 integrated acceptance](feature-acceptance.md) exercised these
contracts in guarded fixtures only; live worker, delegated approval and
news/settings delivery remain runtime prerequisites to activation.
