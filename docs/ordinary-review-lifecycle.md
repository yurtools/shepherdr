# Ordinary task review receipts

This is the worker's own interactive code review. It does not change
Advice, a provider-native review/guardian, Assistant dispatch, review counts,
the legacy task-review verdict path, or helper status classification.

Previously the ordinary worker brief separately asked the worker to run,
wait for, read and kill a named helper, and record the round. A recorded
round did not retire the child. The worker could stay live with a finished
review still occupying an idle terminal. This repair is for that retention
case, not evidence of duplicate launches or an Assistant stall.

## Worker flow

The worker's fresh brief freezes the **resolved** Reviewer line (including
the account prefix, model, effort, sign-in/model fallback and Codex read-only
or Claude plan policy). A managed launch uses that exact argv without
accepting reviewer options from the worker.

1. Commit the work, then run the brief's `review-start` command with the next
   round and the review prompt. The helper is an interactive child of this
   worker, with the existing task/reviewer/agent labels and a fresh attempt
   label and name. The name is never reused by this workflow.
2. `review-check --attempt <id> --wait 60` observes the exact child; omission
   of the ID recovers the outstanding receipt if the start response was lost.
   A wait is optional and bounded. Startup idle, a busy/blocked reviewer,
   stale shell status, a missing record and timeout are not completed review
   evidence. Read the collected screen/report and judge the findings.
3. `review-finish --attempt <id> --report "<findings in a line>"` records the
   review of the **claimed** commit and attempts to retire that completed
   child. The bounded collected screen tail and the existing review summary
   remain in the task history; no additional round is used by cleanup.
   A repeat of finish reports the recorded result, never repeats a stop.
4. If the result is pending/unknown, use `review-check` to observe the same
   attempt. Do not start another reviewer or guess a terminal name. Where
   safe termination cannot be established, report the uncertainty to the
   person and inspect the exact child in the normal task UI. Once a helper
   is definitively finished without recording a round, a deliberate
   `review-start --retry <closed attempt ID>` can replace it in that same
   round. No round is consumed by a failed attempt.

The Assistant does not wait or dispatch these steps. An unresolved claim
prevents a new ordinary launch and Ready, even after the review round has
been saved. Starting another ordinary review from Ready returns the task to
work. The existing round limit, review gate, and Assistant-only extra-round
decision remain. Workers with prior briefs can still
record their legacy review with `reviewed`; a fresh managed brief cannot
accidentally record a round without its receipt. Unmarked helpers, other helper
roles and previous reviews are not swept or adopted.

## Evidence and boundaries

The owner-local task-list lock protects claim creation and receipt updates.
The claim binds the canonical task key, task run, worker record/terminal
instance, owner core, folder, space and Feature binding, round, commit and
attempt. Claims and the round/one-shot stop decision are saved before
dispatch. Slow core waits, reads, launches and stops do not hold the list
lock; updates compare the original receipt under lock. The client's wait and
its external calls have timeouts; an occupied list lock also returns a
bounded refusal for these worker commands.

The existing core contract provides a unique live terminal name, parent
relationship, creation time, terminal/foreground PID, labels, turn and
status timestamp, and retained finished records. The protocol uses those
observations and a never-reused random attempt name; it checks complete
ownership and current completion again before the existing worker-owned
`hc kill` of that one child. It refuses observed replacements, unmatched
or ambiguous records, other workers/owners, and children with dependencies.
A successful kill reply does not close the claim: an exact retained
finished record with terminal exit evidence must be observed. Loss of the
launch reply alone, even with an empty inventory, cannot prove no launch.
Failure to start the local client or a refusal before invocation can close an
uninvoked claim. Nonzero/busy/denied/timeout transport results after invocation
are uncertain; there is no automatic replay, timeout-based release or
new authority to issue approvals.

As described in [the core contract audit](reboot-inventory.md#core-contract-unavailable-today),
the installed core does **not** provide atomic compare-instance-and-stop
semantics. These guards are a narrower worker-owned cleanup of a freshly
named managed child under the existing lifecycle, not a general terminal
stop API or an atomic protection against concurrent external mutation/name
reuse between the last observation and stop. If the instance, ownership,
completion or absence cannot be verified (including missing finished
history, core restart or replacement of the calling worker), the receipt
remains unresolved rather than following the replacement or broadening stop
authority. There is no retroactive cleanup of unmanaged reviewers and no
guarantee that unrelated/manual core actions cannot leak a child.

## Validation

`cd test && python3 -m unittest -v test_review_attempts` exercises the
real locked scratch task list and throwaway Git worktree using synthetic
core observations and mocked effects only. It checks retention before/after,
ownership and settings, concurrent claims and finish, failed/lost receipts,
busy and stale status, wrong instances, exact stop/exit, ready/round gating,
and compatibility. The same retention test against the prior tree leaves
the idle child live after the ordinary round is recorded.

Native/web code and shared status projection are unchanged. Native/web
fixtures and the shared build/check suite exercise compatibility without
launching any real worker, reviewer, or second window. These tests do not
establish live provider/core behavior, macOS process behavior, an atomic
stop guarantee, or causation of the historical Assistant stall.
