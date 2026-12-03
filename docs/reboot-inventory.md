# Reboot readiness: owner inventory (stage 1)

This is a **read-only prerequisite**, not a reboot control. No send, stop,
permission answer, recovery, hold, admission change, or reboot is performed
by this inventory. See [stage 2 owner admission](reboot-admission.md) for the
separate managed start barrier and [stage 3 owner control](reboot-control.md) for the separately confirmed best-effort red mode. The existing Chat Stop (turn interrupt) is unchanged. The separate
remote Feature gate is unchanged as well.

## Owner-local API, version 1

```sh
herdr-task reboot-inventory --protocol 1 --owner <expected-core-id> --json
```

A local caller can omit `--owner` to use the default core's saved identity.
A future linked controller must supply the core ID verified over its existing
link and execute **the already installed helper on that owner**. The helper
never resolves routes, contacts another machine, installs or upgrades itself,
or runs task data migration/heal. `herdr-task --on … reboot-inventory` is
refused before that command's normal install/dispatch path. This stage adds
no controller, web API, settings or mutation endpoint.

The helper connects directly to the existing owner-local Unix socket
(`$XDG_RUNTIME_DIR/herdr-core/default.sock`, or the Linux runtime directory).
It never starts a missing core; alternate sessions and unverified owners
are refused. On systems where this socket or Linux boot/process facts are
unavailable, inventory is unavailable or uncertain, not inferred from PIDs.
The single connection negotiates `hello` (generation 1, unframed) and
`rpc.discover`, then observes `server.status`, `terminal.list`, `terminal.get`
and the owner-local `doc.get` documents. No `caller` is supplied: looking at
a child with a caller can acknowledge its news. No RPC is a mutation.

The successful JSON response has the following stable fields (v1):

| Field | Meaning |
| --- | --- |
| `version` | Owner inventory schema, 1. |
| `owner` | Verified immutable core ID, default core session, core version, protocol generation and observed core process PID + Linux boot/start ticks. Null if unverified. |
| `capability` | `{version:1, available:false, code, reason}`. Same refusal as the service's negotiated `CoreClient.rebootCapability`. Schema mismatch/missing proof is `core-schema-unverified`; a compatible core with no verified contract is `no-verified-exact-instance-contract`. Newer versions or self-asserted feature names do not enable it. |
| `observedAt`, `complete` | Observation started at this epoch-ms; complete only if the owner, population and records were read consistently and there are no uncertain rows. It is **not** a freeze, hold or readiness assertion. |
| `counts` | Numbers of observed `managed` Assistants (`assistant`), Feature Assistants (`feature`), and task Workers (`worker`), plus `uncertain` and `excluded` rows. Null on incomplete acquisition/changed population/owner failure; never substitute zero for null or uncertainty. |
| `linkedRowsOmitted` | Number of route-qualified list entries ignored (not a count of distinct machines or agents). They belong to separate owner inventories; two aliases or two same-named terminals cannot create a local target. Null if not observed. |
| `rows` | Address (bare owner-local), role, space, classification (`managed`, `uncertain`, `excluded`), and stable reason codes with explanations. Where verified, includes provider kind, informational status, Feature or canonical task key, logical session, opaque account correlation hash and diagnostic terminal/process observation. Contradictory durable claims and dependent children are reported where observed. No argv, log, transcript, auth or account-home paths leave the owner. |
| `reasons` | Owner-level failure or change reasons. Partial rows remain inspectable. |

Exit status 0 means a report with counts was acquired (including uncertain
rows or unavailable control capability); nonzero means the report cannot
establish counts. Inspect the JSON, not merely the exit status. `complete`
can never mean all agents have stopped. A later workflow must freeze its scope
and separately prove holds, exact-instance actions and verified exits.

## What qualifies as managed

All candidates must have a live, supported actual foreground (Codex or
Claude Code), compatible status app if reported, terminal creation and
root/foreground PID + Linux boot/start observations, and a verified current
provider session/account. A status word/agent name on a list or saved role
label is insufficient. Blocked is an informational observation, not approval
to answer a dialog. A retained Bash or other shell with an old blocked/idle
report is uncertain, not an available agent or established exit.

- **Assistant:** a unique owner-local saved space and managed coordinator
  role (or accepted legacy `assistant`/`coordinator` template with an exact
  saved view or slot). Verify the durable slot/space and captured resume
  record, or a matching service-owned space; a linked native Assistant whose
  slot belongs to another controller needs the already-captured owner-local
  remote recovery proof. Absent or conflicting owner records are uncertain.
- **Feature Assistant:** the accepted owner catalog must identify the exact
  Feature, local space, terminal, provider session and account. Legacy
  Features use the accepted legacy owner predicate and captured catalog
  session. Native linked records require the immutable creation/launch
  receipt, current `sessionOwner`, persisted provider proof and unique exact
  history. Reuse `feature_session`'s check-only validation; do not acquire a
  catalog writer, adopt a new session, capture/rebind or change the view.
- **Worker:** the canonical owner-machine task list (`slug#id`), exact recorded
  Worker address/launch time, recorded space/worktree, parent, provider
  session/account and role must agree. Native Feature-owned workers also
  require the original durable Feature binding. An already-recorded Worker
  does not need a running parent; no new dispatch or recovery is performed.
  Reviewers, helpers and independent Advice agents are outside scope.

Generic agents, ordinary shells, unrelated programs, services and linked
peers are not managed targets. Detached processes are outside this inventory.
Missing/stale labels referenced by a durable task or Feature claim, duplicate
bare identities, conflicting roles/sessions/processes, unreadable owner
records and changed identities are uncertain. Two observations of the
population and relevant records, plus repeated strict provider/process checks,
help detect drift. A dependent terminal (`die_with_parent`, including missing
proof of isolation) makes its managed parent or dependent candidate uncertain.
An outliving child is not a known cascade dependency, but no absence of
observed children proves all foreground/background processes are isolated.

An `observation` is diagnostic only: terminal creation time, root and foreground
PIDs and boot/start ticks. The core process observation helps distinguish a
restart retaining its stable core ID. PIDs can be reused and the same process
can change foreground, exec, or provider conversation. The observation is
neither a token to send/stop nor proof that it remains valid. No process is
signalled from this module, including on a discrepancy.

## Core contract: unavailable today

Observed in a disposable Linux hc 0.1.21, generation 1 session, using the
public CLI help and actual `hello`, `rpc.discover`, `terminal.list` and
`terminal.get` replies:

| Operation | Documented selector/condition | Why insufficient |
| --- | --- | --- |
| `terminal.send` | `terminal`, `text`, optional `caller`, `force`, `if`, `timeout`, `wait` | `if` is idle/working, not a process-instance selector. Delivery may follow a draft wait. |
| `terminal.kill` | `terminal`, optional `caller` | Ends the terminal program, escalating, with no exact-process-instance precondition or isolation guarantee. |
| `terminal.interrupt` | `terminal`, `timeout` | Presses a stop key; observes the turn, not a guaranteed agent exit. |
| `terminal.wait`/`terminal.get` | Address and observed status/terminal facts | Idle, blocked, a missing record, a new foreground, a timeout or an acknowledgement is not authoritative evidence of the previous agent's exit. |

The schema exposes terminal creation time, root PID, foreground process-group
leader, status timestamp, exit code/signal/reason and parent dependency; it
does not expose a documented exact-execution-instance compare-and-act fence.
An actual inert parent exiting normally ended its dependent child; an
`--outlive-parent` inert child stayed live. A core stop/start in the disposable
session kept the same core ID and changed its process. This substantiates the
collateral and restart boundary; it is not evidence of exact-agent atomicity.

**Required upstream contract (semantics, not an invented RPC or token format):**

1. A documented, versioned capability, negotiated and corroborated on the
   owner core and each supported holder/platform. A core-minted non-reusable
   execution-instance identity must bind the owner/core session and actual
   terminal program/foreground execution generation, and distinguish reused
   addresses, PIDs, kept shells, execs, replacement agents and restarts. The
   managed role, provider session/account and intended generation must still
   be the ones approved by the human. No fabricated token from our observations.
2. Compare the expected execution instance **at actual input delivery** (not
   merely at request acceptance, including delayed paste/Enter/draft waits),
   and at requested stop/cooperative exit. Refuse stale or ambiguous identity,
   blocked permission/security conditions, or unverifiable isolation without
   acting on the new foreground or retrying a possibly delivered request.
3. Guarantee no effect on excluded terminal dependencies, parent processes,
   other foreground jobs, background/detached processes, other terminals or
   the core/OS. If the exact instance cannot be stopped or exited without
   such collateral, refuse. A terminal-tree, PID/name/group signal, key,
   forced send or read-then-kill approximation cannot supply that guarantee.
4. Authoritative, instance-bound exit evidence, including the distinction
   between old instance exit and a retained shell/new agent. A lost response
   must be reconcilable without repeating the action or following a successor.
   A receipt for accepting a request is not an exit receipt.

No such **exact atomic** capability is verified. Both inventory and service
negotiation still report it unavailable; the yellow automated message/exit
path remains disabled. After this audit the person separately accepted the
existing-core **best-effort terminal stop** for red only (stage 3). That owner
control uses fresh strict verification and the documented `terminal.kill`
with explicit frozen-scope confirmation, but does **not** supply the missing
atomic contract. The non-atomic replacement race and possible foreground/job
collateral, abrupt work loss, and partial or unknown results must be disclosed.
See [stage 3](reboot-control.md); this inventory itself remains read-only.

## Validation

- `cd test && python3 -m unittest test_reboot_inventory` — guarded task,
  Feature and provider fixtures with fake core/read-only observations, duplicate
  local and linked identities, stale/blocked shell, PID/creation reuse, changed
  owner, missing schema/records, dependency and no-mutation checks.
- `bun test service/hc/reboot-capability.test.ts` — fake framed negotiation,
  incompatible schema and disconnect behavior.
- Opt in to the actual isolated inert core test, on Linux with installed hc:
  `SHEP_TEST_INERT_CORE=1 PYTHONPATH=test python3 -m unittest test_reboot_core_contract`.
  It uses `home_guard`, a unique non-default `HC_SESSION`, scratch HOME and XDG
  paths for **hc only**, no agents or machine links, and cleans up only that
  disposable core. It does not run the owner helper against an alternate home
  or claim actual provider/OS-wide behavior from fake fixtures.
