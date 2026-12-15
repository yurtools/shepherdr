# Managed review

## Choose the right review

| Review | Who decides or reports | Evidence |
|---|---|---|
| Worker execution plan | The owning Assistant records Proceed, Revise, or Needs decision when Worker plan review applies. | The Worker's exact submitted revision, assignment, and current scope. See [Tasks](tasks.md). |
| Independent plan review | The configured Reviewer returns findings to the plan author. The author corrects the plan and submits it for the configured approval. | The exact plan revision, linked spec revision or agreed scope, relevant project evidence, and previous findings. |
| Independent implementation review | The configured Reviewer returns findings to the Worker. The Worker owns fixes and verification. | The assignment, actual base and head or equivalent snapshot, relevant checks, and previous findings. |

Use the mode and target in the live request. In plan mode, proposed checks and feasibility evidence belong in the assessment. In implementation mode, verify actual changes and applicable evidence. When evidence is incomplete, name the missing input, its consequence, and the targeted check or evidence still required.

## Reviewer

Work within read-only permissions. Record meaningful progress in your own conversation. Send the final consolidated reply through the normal collector. Include the exact mode and target, what you inspected, evidence you reused, verification limits, and findings. A finding should state its location, evidence, consequence, severity, and a practical correction. Report incomplete checks separately from findings. If a check such as `herdr-app check` or `shepherdr doctor` depends on unavailable host services, report it under **Not run in my sandbox** with what it would establish and who can run it.

- **Blocker** for an unsafe or infeasible result, or an issue that prevents a required outcome.
- **Major** for a material defect or evidence gap likely to compromise delivery or verification.
- **Minor** for a limited issue or optional improvement.

Respect the distinction between severity and the configured fix threshold. The author owns changes, and approval and acceptance use their own gates. On later rounds, recheck earlier findings and the effects of their fixes. If the platform itself causes an issue during review, report one sanitized line starting with `Shepherdr feedback:` for the author to relay.

## Plan author or Worker

Use the live brief and resolved **Review**, **Reviewer**, **Review rounds**, and **Must fix** settings. With plan review enabled, the author first submits the exact revision to enter review. A settled review with a recorded **Proceed** for that revision makes it eligible for approval after resubmission. The Worker supplies the actual implementation target for implementation review. For repeat rounds, include earlier findings, their dispositions, and what changed.

1. Start the review with the managed `review-start` command and retain the attempt ID.
2. Collect the same attempt using the brief’s `review-check` command. Continue with bounded checks or the supported resume path while it is pending. Reconcile an uncertain attempt from its recorded state before another launch.
3. Record and close it with the brief's `review-finish` command. For plan review, record the supported Proceed or Revise decision and submit the eligible revision again.
4. When corrections change a plan, publish and submit the new revision for its own review. Verify approval after resubmitting the exact revision with **Proceed**. For implementation, resolve required findings and obtain the required review on the changed target. Carry an unattended assignment through these steps within the configured limits. Report a real hold when required findings or an incomplete review remain at the limit. An authorized owner may extend the limit through the supported command.

Review reports establish evidence. User authorization and the configured approval or acceptance action supply the permission to proceed.
