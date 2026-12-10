# Available Assistants and background work

The space Assistant and each Feature Assistant coordinate in short turns. They
hand implementation, research, build/test runs, CI and remote waits, and sustained
monitoring to task workers, then end their interactive turn. Research or monitoring
that changes no files uses a task in the existing folder (`--here`), with a finite
stopping condition in its brief. A queued result is a successful handoff, not a
reason to wait or dispatch another copy.

## Supported dispatch contract

1. The Assistant adds a focused task, or uses the existing task for that work.
   `herdr-task start <id> --space <space> --parent <assistant> --json` returns the
   worker address or a queued result. It does not wait for the worker's work.
2. The task launch creates a fresh `hc run --bg` child with `--outlive-parent`,
   task/space/owner labels and, where applicable, the durable feature ID. This is
   an independent worker conversation, never a second process resuming the
   interactive Assistant's CLI session. Worker account, model, effort and
   permissions come from the existing resolved Worker settings; neither role
   silently inherits the Assistant's broader permission mode.
3. Repeated starts still check dependencies, machine holds and folder capacity.
   Only explicit `--now` skips those checks. Queued retries keep their position and
   captured launch arguments. A cancelled queued task does not launch later.
4. The scheduler starts queued work, tracks progress and delivers settled task
   news. News is batched by space and feature. Ownership is rechecked on start or
   resume: a stale parent must still be the appropriate live Assistant, never an
   ordinary worker or another feature/space. A closed Feature Assistant does not
   transfer its tasks or news to the space Assistant. A restarted Feature Assistant
   can be found by its durable feature ID within the original space.
5. The interactive Assistant replies briefly and ends its turn, including after a
   news message or an Autopilot wake. It does not loop over `hc wait`, test runs,
   CI watches or remote polls. Workers keep their task status current and continue
   their long commands independently.

## Approval delivery and limits

A person's configured **Independent review**, or an explicit **Delegate decision**
action, creates a bounded request-bound independent Reviewer attempt. It uses the
original space's Reviewer settings and runs separately from the owning interactive
Assistant. New attempts no longer send approval requests to an existing Assistant,
resume its conversation or wait for its turn. The independent-review broker
verifies supported exact request evidence, current policy, original context,
deadline, exclusive answer claim and audit result; the requester’s permissions
are unchanged. A blocked, unavailable or uncertain review leaves the decision
visible to the person. Questions and plans remain with the person. See
[Independent review](approvals.md#independent-review) for the scope and fallback.

A pre-upgrade approval ticket already bound to an interactive Assistant is still
handled by its original owner/token protocol until it settles or expires. Such a
legacy send was not proof of an actual review turn and may wait on the Assistant;
it must not silently acquire a new Reviewer or be replayed. Existing template
instructions support only these already-issued tickets. The independent path
does not use the Assistant's `hc send` transport for new review requests.

`service/actions.ts` sends to the selected Assistant terminal and tests its own
turn state, independently of child activity. `service/agents.ts` and `lib/agent.js`
restart or switch the selected conversation; they are not background dispatch APIs
and are unchanged. The existing scheduler, news, held-message and Autopilot paths
continue to deliver events without an interactive wait loop.

## Regression evidence

- `test/test_assistant_dispatch.py`: real throwaway task stores and scheduler
  passes; dependency/capacity retries, queue position, cancellation, feature
  capture before queueing, stale/worker/wrong-space parents and legacy review routing.
- `test/test_launch_settings.py`: launch arguments retain the Worker account,
  model and effort, use a fresh background session and carry task/space/feature
  ownership; the existing permission and account lifecycle checks still apply.
- `service/assistant-dispatch.test.ts`: the actual service send action and Hub RPC
  path deliver a new message to an idle space or Feature Assistant while a fixture
  worker stays active, including when the sender asks to hold messages for busy
  turns. The other feature receives nothing.
- `test/test_assistant_responsiveness.py`: the real permission hook and decision
  helper, using fake hc metadata/transport, deliver an already-issued owner-bound ticket and a new chat
  message while the fixture worker stays active. Only the designated owner can
  decide; replay is refused and exactly one audit decision is recorded.
- Existing approval regressions cover changed/closed requests, expiry, policy
  changes, saved denies, account/folder context and competing human decisions.

These are isolated protocol and runtime tests, not native visual proof or a real
model answering a message. No real auxiliary worker was started for this task.
The live native window and local web service were confirmed present, but task
code was not activated there. Native CLI timing, remote delivery and deployment
remain unproven. Updated templates apply to newly started or restarted roles after installation;
existing conversations are not rewritten. No installation or restart was done
for this task. The proof recipe records the before/after runs and full checks.
