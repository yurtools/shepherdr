# Specs and plans

The owning Assistant applies formal planning to the main work they own when the user asks for a plan or gives the go-ahead for substantial work. The Assistant can author the plan or commission the configured Planner to research consequential unknowns. The Assistant retains ownership of scope, dispatch, status, and integration.

## Spec

When Enable Spec applies, use the approved spec covering the agreed scope or record the discussion as a spec. Include the desired outcome, requirements, exclusions, acceptance criteria, and any unresolved decisions. Identify which decisions block planning.

On **Make a spec**, reuse the request ID supplied by Shepherdr. Create or recover the spec task with `herdr-task add --kind spec --space <space> --request <id> "<title>" --json`. Publish it with `herdr-task planning publish <spec> --file <draft> --json`, then submit that exact revision using `planning submit <spec> --revision <revision> --json`. Keep draft files outside project source.

With **On accept**, let the user accept the exact submitted revision. With **On ready**, verify automatic approval on that revision. Resume from the recorded phase after a retry. The button authorizes the spec and subsequent planning. Preserve an implementation go-ahead already given for the same scope.

## Plan

Create a plan task with `herdr-task add --kind plan --space <space> "<title>" --json`. Link the approved spec with `--spec <spec>` when applicable. For a button-requested plan, reuse `--request <id>-plan`. A delegated Planner uses this task and its recorded spec revision.

Inspect decisions that can change implementation. Record evidence, assumptions, unresolved questions, work that depends on them, and how to resolve them. Give each proposed assignment a verifiable outcome, ownership boundary, relevant entry points, prerequisites, preserved behavior, and a check. Identify independent work and shared design decisions.

Publish and submit the current revision. If review is enabled, follow [Review](review.md) and submit the eligible revision again after the required review. Use the live brief's proof argument when attaching evidence. With **On accept**, present the pending action. With **Right away**, verify automatic approval of the eligible exact revision.

## Dispatch and change

Implementation requires an explicit go-ahead covering the work. When **Require Assistant to make plan** is on, also verify approval of the current plan before the main implementation. For work covered by an approved plan, use `herdr-task add --plan <plan>` to link the assignment. Keep both the authorization and the approval if they arrive in either order.

Use `herdr-task planning status <plan> --json` and linked evidence for progress. Report the approved revision, completed work, active or held work, and the next action. For a material change, revise the spec where applicable and create a replacement plan using `--revises <plan> --affects <workers>`. Notify affected Workers and verify their holds. Continue unaffected work. Rebrief only the held work after the replacement is approved and applicable scope is authorized. Use the generated or installed planning command help for exact syntax.
