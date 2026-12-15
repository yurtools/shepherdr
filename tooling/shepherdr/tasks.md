# Managed tasks

## Assistant and Feature Assistant

Use `herdr-task` to create, inspect, start, and follow tasks. Reuse existing tasks and verify current ownership before delivering a message or acting on a recovered task. Shared space membership alone does not establish ownership. Use the live space, task, and folder identifiers.

Give each Worker its authorization phase, scope, checkout, outcome, relevant entry points, prerequisites, and a concrete check. Research-only assignments gather evidence without project edits. Keep coupled edits together. Use dependencies for work waiting on a specific accepted prerequisite. Submit eligible independent assignments through the normal queue and end the turn once delegated. Workers own sustained commands, builds, and monitoring.

When a Worker submits an execution plan and its review is enabled, inspect the exact revision. The owning Assistant records `proceed`, `revise`, or `needs-decision` with the task's planning review command and sends the Worker to the recorded decision. This is the pre-edit gate. Independent implementation review follows Tasks settings.

Preserve the approved integration target and completion policy. If authorized to complete internal feature tasks after checks, set that policy on those tasks and verify each resolved base and completion mode before starting. The final project merge and deployment follow their own authorization. Ready and Done events are reasons to inspect results and evidence before reporting integrated success.

## Worker

Follow the brief's planning commands before edits. Read the approved parent plan revision when linked. Publish a scoped execution plan on the task. If Worker plan review is on, submit it and wait for Proceed on that exact revision. Check holds and updated briefs before resuming. Send decisions affecting other assignments to the owner and continue unaffected work.

Keep the task status current using the supplied status command with progress and an estimated time remaining. Report meaningful changes and uncertainty in the conversation. Use the native question route for decisions reserved to the user. Use only verified routes for progress to the owner.

Commit authorized work in the assigned checkout as appropriate. Use focused verification and reuse evidence while its inputs remain valid. If implementation review applies, use [Review](review.md). When Proof is enabled, attach evidence as the brief directs. Report what was verified, what was observed live, and what still lacks evidence. Use the brief's normal Ready command when eligible and leave acceptance and merge to the task's configured policy.
