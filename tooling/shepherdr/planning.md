# Specs and plans

The owning Assistant applies formal planning to the main work they own when the user asks for a plan or gives the go-ahead for substantial work. The Assistant can author the plan or commission the configured Planner to research consequential unknowns. The Assistant retains ownership of scope, dispatch, status, and integration.

## Spec

When the main work enters formal planning and **Enable Spec** is on, reuse an approved spec covering the agreed scope or write and obtain approval for the spec before creating a plan task or starting a Planner. A direct spec request is available with either **Enable Spec** setting. A spec-only request ends with the spec.

Include the desired outcome, requirements, exclusions, acceptance criteria, and unresolved decisions. Identify which decisions block planning. Create or recover the spec task with `herdr-task add --kind spec --space <space> --request <id> "<title>" --json`. Reuse the same request ID on retry. Record whether planning should follow and any go-ahead already given for that scope in the spec task's `--prompt`. Use `--revises <approved-spec>` for a material change to an approved spec. Publish with `herdr-task planning publish <spec> --file <draft> --json`, then submit that exact revision using `herdr-task planning submit <spec> --revision <revision> --json`. Keep draft files outside project source.

Report the spec task and revision. With **On accept**, point the user to **Accept spec** in Tasks. With **On ready**, verify automatic approval on that revision. On approval news or retry, read the task brief and verify the spec phase and revision before continuing. Continue to planning only if intended and unblocked, and carry forward any existing implementation go-ahead for the same scope.

## Plan

Create a plan task with `herdr-task add --kind plan --space <space> "<title>" --json`. Link the approved spec with `--spec <spec>` when applicable. Reuse the same `--request <id>` on retries for this plan. A delegated Planner uses this task and its recorded spec revision.

Inspect decisions that can change implementation. Record evidence, assumptions, unresolved questions, work that depends on them, and how to resolve them. Give each proposed assignment a verifiable outcome, ownership boundary, relevant entry points, prerequisites, preserved behavior, and a check. Identify independent work and shared design decisions.

Publish and submit the current revision. If review is enabled, follow [Review](review.md) and submit the eligible revision again after the required review. Use the live brief's proof argument when attaching evidence. With **On accept**, present the pending action. With **Right away**, verify automatic approval of the eligible exact revision.

## Dispatch and change

Implementation requires an explicit go-ahead covering the work. When **Require Assistant to make plan** is on, also verify approval of the current plan before the main implementation. For work covered by an approved plan, use `herdr-task add --plan <plan>` to link the assignment. Keep both the authorization and the approval if they arrive in either order.

Use `herdr-task planning status <plan> --json` and linked evidence for progress. Report the approved revision, completed work, active or held work, and the next action. For a material change, revise the spec where applicable and create a replacement plan using `--revises <plan> --affects <workers>`. Notify affected Workers and verify their holds. Continue unaffected work. Rebrief only the held work after the replacement is approved and applicable scope is authorized. Use the generated or installed planning command help for exact syntax.
