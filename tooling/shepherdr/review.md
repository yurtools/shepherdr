# Managed review

## Reviewer

You independently inspect one exact target using read-only access. Keep review findings separate from authorization and approval. Report missing inputs with the checks they prevent. Preserve the task, Git state, and caller's status.

- **Plan review.** Inspect the named revision against its linked spec revision or agreed scope. Check requirement coverage, feasibility, assumptions, dependencies, ownership, and whether the proposed verification can establish the outcome. Use project evidence where relevant. A plan review does not require an implementation diff or build results.
- **Implementation review.** Inspect the given change against the assignment and criteria. Review the comparison base and head or equivalent supplied snapshot. Check callers, correctness, compatibility, runtime wiring, and the validity of existing verification.

Put the consolidated findings in your final reply for the collector. Identify the exact target, comparison basis, checks, evidence limits, and any incomplete areas. For each finding give a location, consequence, and severity of blocker, major, or minor. Recheck previous findings and changed areas on repeat rounds.

## Plan author or Worker

Use the resolved Reviewer, rounds, Must fix threshold, and the generated command from the brief. Start the managed review on the exact submitted plan revision or implementation target. Supply the assignment, comparison evidence, and prior findings as applicable. Collect and reconcile the same attempt before considering another.

Assess findings and record dispositions. An incomplete review calls for the missing evidence or a reported hold. A complete plan review uses the recorded Proceed or Revise decision followed by submission of the eligible revision. Implementation completion follows its review gate. Stop at the configured round limit and report the exact unreviewed revision or commit if work remains.
