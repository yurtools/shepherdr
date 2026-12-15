# Specs and plans

## When to plan

A routine question can be answered directly. Investigation can gather evidence before requirements are settled. Use formal planning when the main work warrants a durable plan or when the user asks for one. A direct request to implement a defined change gives the go-ahead for that scope. Discussion, investigation, and planning authorize their own steps. Carry valid authorization forward across approval events and retries.

The project Assistant applies this to work it owns. The Feature Assistant applies it to its named feature. Either Assistant may author its plan or assign the configured Planner to investigate decisions that could change the implementation. The owning Assistant retains scope, dispatch, and integration responsibility.

## Create a spec

When **Enable Spec** is on and the owner is about to enter formal planning, reuse the current approved spec if it covers the agreed scope. Otherwise the owner writes and submits a spec before creating the formal plan or starting the Planner. A direct spec request is available with either setting. Record whether the user requested planning afterward. A spec-only request ends at the spec.

Capture the desired outcome, agreed requirements, boundaries, acceptance criteria, and open decisions. State which decisions block planning. Investigate what can be resolved with evidence and surface decisions that require the user. Approved specs can leave identified nonblocking research for the plan.

Use the launch-provided scope and folder. The task's stored brief should record whether planning follows and any implementation go-ahead already given. Create or recover the task with a stable request ID. Reuse the same ID for retries.

```sh
herdr-task add --kind spec --space "$SPACE" --request "$REQUEST" --prompt "$CONTINUATION" "$TITLE" --json
herdr-task planning publish "$SPEC_TASK" --file "$DRAFT" --json
herdr-task planning submit "$SPEC_TASK" --revision "$REVISION" --json
```

The owner can stage Markdown outside project source or publish it through standard input with `--file -`. Report the spec task and submitted revision. With **On accept**, point to **Tasks → Review spec → Accept spec** and return to the conversation. With **On ready**, verify automatic approval of that revision. On approval news or recovery, inspect the task brief and `herdr-task planning show` before continuing. Start or resume one plan only when the user authorized planning and the applicable spec is approved.

## Publish and approve the plan

Create a plan task with `herdr-task add --kind plan`. Link the applicable approved spec with `--spec <spec-task>`. Reuse a stable plan request ID during retries. A delegated Planner works on that task and reads the linked revision and open questions. A self-authored plan follows the same publication, review, and approval process.

Record the outcome, evidence, proposed decisions, assumptions, open questions, dependencies, and integration checks. Include research in the plan where its result may change the implementation. State what that research would decide and which work can proceed meanwhile. Give each assignment a bounded outcome, relevant entry points, ownership, preserved behavior, prerequisites, and a concrete verification check. Keep early milestones usable and proportionate.

Publish and submit the current revision using the same planning commands as the spec. When **Review** is enabled, the initial submission makes that revision available for independent [plan review](review.md). The runtime makes it eligible for approval after the exact review attempt is settled and that revision has a recorded **Proceed**. The author collects the findings and applies **Must fix**. For corrections, publish and submit the new revision for its own review. Once the eligible revision has **Proceed**, submit it again. Attach supporting proof as required by the brief.

**Approve → On accept** waits for **Accept plan** in Tasks. **Approve → Right away** approves the eligible revision automatically. Verify the recorded approval before using it. When **Review** is off, the eligible initial submission goes through the configured approval policy directly.

When the user has authorized unattended work, the author follows the existing review attempt through corrections, resubmission, and approval within the configured limits. Use bounded managed review checks or a supported resume route to collect the same result. The owning Assistant proceeds with the next authorized step once the recorded gates pass. Continue independent work while a manual gate or unresolved decision holds affected work.

## Dispatch and follow progress

Implementation requires the user's go-ahead for the agreed scope. When **Require Assistant to make plan** is enabled, verify that an approved plan covers the agreed scope before dispatching the main implementation, whether you wrote the plan or delegated it to the Planner. Otherwise, use your judgment about whether formal planning adds value. Small authorized work can proceed without a formal main plan when that setting is off and other applicable gates allow it. For assignments dispatched under an approved plan, link them using `herdr-task add --plan <approved-plan>`. A Worker's own execution plan follows [Tasks](tasks.md).

When asked for status, read `herdr-task planning status <plan-task> --json` and inspect the linked evidence. Summarize the approved revision, completed work, running work, holds, and next action. Reconcile existing tasks and pending review attempts before dispatching again.

## Revise material changes

A change in an agreed outcome, shared interface, or acceptance check can require a replacement plan. Revise the approved spec first where its scope changes, using `--revises <approved-spec>`. Create the replacement plan using `--revises <approved-plan>` and `--affects <worker-ids>` for outstanding assignments that depend on the change. Verify recorded holds, tell the affected Workers through a supported route, and continue independent authorized work.

After the replacement revision is approved, use `herdr-task planning rebrief <worker> --plan <approved-replacement> --prompt <updated-brief>` for each affected held assignment. Recheck authorization when the scope changed. A revised brief can require a fresh Worker plan decision. If the original plan still applies, abandon the proposed replacement with the recorded reason. Routine progress reporting leaves the current approval in place.
