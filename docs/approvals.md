# Approval modes and remembered decisions

Approval handling is configured in **Yurherdr settings → Agents → Approvals** or
**Space settings → Agents → Approvals**. The dialog is wider to fit the controls.
Choose a default and optional Assistant, Features, Workers and Reviewer overrides. Space
settings override the global layer; roles set to Default inherit its mode.
The default is **Ask me**, so installing this build does not enable automatic grants.

For example, keep unfamiliar actions on **Ask me**, remember read-only `git status`
requests with a project-scoped rule, and delegate supported unmatched requests
to an independent Reviewer using the originating space's Reviewer settings.
The reviewer decides allow, deny or ask; it does not execute the requested
operation in its own process. If the reviewer is unavailable
or uncertain, the original request remains for you. Rules, review and history
reduce repeated decisions without making the Assistant's access level a blanket
permission grant to every worker.

## Modes

| Mode | Behavior |
| --- | --- |
| Ask me | Permission cards wait for Allow once or Deny. Saved command rules are paused, except for a task/session where you explicitly remembered a grant. |
| Approved rules | Matching unexpired rules answer the request; unmatched requests still ask you. |
| Independent review | Matching rules apply first; supported unmatched execution requests go to a fresh independent Reviewer configured for the original space. Unsupported requests or unavailable review return to you. |
| Native Auto-review | Matching rules apply first; remaining requests continue through the provider’s native review only when the installation supports it and the running launch enabled it. Other installations and existing sessions without native review return unmatched requests to you. |

Execution **Permissions** in the composer determine sandbox/access options.
Approval mode determines who answers a permission request. The Assistant's Full
Access setting does not automatically approve a worker's request. **Autopilot**
schedules work and wakes the Assistant; it is independent of this approval policy.

Native Auto-review is currently verified for supported Codex installations. Use **Agents → Probe metadata** (native) or **Verify** (web) to check the selected executable. Native review takes effect on a new or restarted launch. Yurherdr sets
an interactive `on-request` approval policy and `workspace-write` sandbox,
preserving an explicit read-only sandbox. It removes bypass/never-ask options.
Claude Code does not currently advertise a supported native review adapter here. A default native intent can apply to mixed-provider spaces; unsupported roles apply saved rules and ask you. The stored mode remains `codex-review` for compatibility. The chosen account and conversation are retained when recovery can verify the exact binding. Native or managed Codex policy
can still deny an action. Native decisions stay in Codex's own flow and are not
copied into Yurherdr's rule history. See the official
[Auto-review documentation](https://learn.chatgpt.com/docs/sandboxing/auto-review).

Tasks can set an explicit override with:

```bash
herdr-task add "Task title" --approval-mode rules
herdr-task edit TASK-ID --approval-mode assistant
```

Accepted values are `inherit`, `manual`, `rules`, `assistant` and `codex-review`.
Inherit uses the configured default/role/space policy. A native review launch
change requires a fresh launch or restart; changing a label does not reconfigure
a running Codex process.

## Remember a command

Execution permission cards provide:

- **Allow once / Deny**: answer just this request.
- **Allow for this task**: remember each component of a supported command
  chain for this task/session for 24 hours and answer when covered.
- **Create rule…**: choose a component command or a named tool, match, scope, lifetime,
  and allow or deny. **Forever** follows **1 year** in the lifetime choices.
- **Delegate decision**: start an independent Reviewer using the original space’s
  Reviewer settings to decide this request once, without changing global defaults.
  The broker can record Allow, Deny, or a specific request for your judgment; a
  chat recommendation alone is not a decision. No running Assistant is needed.
- **Advice**: start a regular worker for an explanation of a redacted
  operation while keeping the permission request waiting. Advice uses your
  Worker settings and does not delegate a decision.

The native **Create rule…** editor captures the source command and its original
account, folder, tool and task/session before opening. It remains usable if that
request is answered, removed or replaced while the editor is open. Saving creates
future policy; it does not answer or rerun the source action. **Allow once** and
**Allow for this task** retain their request-bound behavior.

Captured sources contain bounded, redacted rule evidence, authenticated by the
local approval store's private `rule-source-key.json`. Preview and save verify
that evidence without following the terminal's current account or command. Keep
this key when restoring the approval store; losing it requires reopening a source
editor. Source snapshots do not retain full tool-input payloads.

Operation activity and a Permission Card are different presentations. A verified,
finite rule check or active independent review shows a compact, neutral activity
line (**Checking saved rules…**, **Preparing independent review…**, or **Waiting
for independent review**), not an actionable Needs you card. The original request
remains bound to that activity. Once the policy needs your judgment, the full card
shows **Waiting for your decision** with a yellow attention icon and its reason.
Unknown, stale, expired, unavailable, failed or unsupported status stays visible;
legacy metadata without a verified finite review lease cannot suppress attention.
An active independent review (including an admitted queued start) offers **Decide myself** to reveal guarded manual
controls. This does not cancel the review or change the policy: the first valid
answer wins. **Hide controls** returns to activity. Needs you and notifications
follow the same verified presentation classification. A native Codex handoff
closes the hook card; if Codex later reports that it needs human input without a
verified request, Chat offers Open Terminal rather than inventing operation details.
In native Chat, the permission controls keep their own hit areas and can wrap
onto additional rows in a narrow pane. While the displayed card is being
replaced, the controls are dimmed and its header shows **Updating controls…**.
Wait for the current card rather than clicking a previous request. This is
only the native presentation; the request and the approval rules are unchanged.
Native and web cards acknowledge a press immediately and retain the request,
including its original details and focus, until it closes or changes. While a
decision is being delivered, other decision controls on that request are dimmed;
Advice has its own progress and does not disable the person's decision controls.
A copy in the Assistant's Chat or Needs you shares progress with the original
card in the same app/browser. Changing views or reloading does not resend an
operation. A delivery receipt is not evidence that a command ran successfully;
**Decision recorded** means the request's answer was recorded, not its execution
result. Advice and independent review receipts wait for request-bound status.

If delivery fails, times out, or cannot be confirmed, the card keeps its progress.
It checks the exact original request again before offering a retry. A missing
read is not confirmation; a request that changed or closed cannot inherit an
old result. If a rule save cannot be confirmed, check the saved rules rather
than replaying the save. **Cancel advice** cancels the identified independent
advice attempt, not the permission. A late explanation is discarded. Older
owner-based status can still display **Stop waiting for advice**, which stops
only the local wait. Neither control grants, denies or answers the permission. Progress
is presentation state within the current app/browser, not a new approval policy
or a cross-device delivery guarantee.

Older machines without status metadata say **Approval status unavailable**.
Native Codex handoffs close with **Sent to Codex Auto-review · final result not
reported**; they do not claim Codex allowed or denied the action.

Prefixes match parsed argument tokens. For example, `git status` matches
`git status --short`, not `git statusx`. Literal assignments stay part of the
prefix: `GIT_TERMINAL_PROMPT=0 git` does not match a different value or bare `git`.
You can edit the suggestion down to one literal executable, including `tail`,
`jq`, `rg`, `herdr-browser` or another ordinary command. Its arguments, options
and targets may vary; executable-only rules do not promise read-only behavior.
`tail` does not match `tailx`, `/other/tail` or a different tool namespace.
The editor previews coverage, explains invalid input, and keeps scope and lifetime
visible before saving. Exact command and exact task-payload choices stay separate.

Suggestions retain the executable/subcommand behind literal assignments,
`env` assignments (with optional `--`) and literal timeouts, such as
`timeout 50s hc wait`. These wrappers and their literal values stay in the rule.
A wrapper-only prefix, or a prefix that grants arbitrary shell/interpreter
execution behind a wrapper, is refused. Other wrapper options require an exact
action or a new request with a supported shape; they are not silently stripped.
Matching deny rules take precedence over allow rules. Plans and product-choice
questions never receive execution grants and still need their own answer.

Simple `$NAME` and `${NAME}` references in later arguments do not hide a known
literal executable. For example, `tail "$LOG"` can suggest a `tail` prefix and
`herdr-browser open "$URL"` can suggest `herdr-browser open`. Parsing never runs
or expands the input. Quoted filters, scripts, URLs and escaped or single-quoted
dollar and pipe characters remain literal arguments. A dynamic executable,
dynamic leading assignment or unresolved wrapper has its own rejection reason.
If unknown arguments could match a relevant saved deny, automatic approval and
Assistant delegation stop with an explanation. Unquoted variables may change
argument count, so matching those denies is conservative. A deny for a provably
different executable or outside the original scope does not block the request.

| Scope | Boundary |
| --- | --- |
| This task/session | Original account, working folder and descendants, space, and task or session |
| This space | Original account, working folder and descendants, and space |
| Account in this folder | Original account and working folder and descendants |
| Global / Everywhere | All local accounts, folders, spaces, tasks and sessions, for the exact original tool identity |

Per-space managers label Global rules as **inherited in this space**. These are
single rules, not copies; **Revoke everywhere** removes the shared rule. A scoped
deny still outranks a Global allow. Global does not cross machines, change an
approval mode, or bypass sandbox or managed policy. Existing rules keep their
stored scope; installation never promotes them automatically.

Remembering a rule activates Approved rules in inherited **Ask me** mode only for
the original task/session for at most 24 hours, or the rule's shorter lifetime.
Configured Independent review and Codex Auto-review keep their unmatched-request
fallback: they already check saved rules first. Explicit task/session mode choices
are preserved. A **Forever** rule persists with JSON `expires: 0`; its task/session
activation still expires. Global, space and role modes remain unchanged. After
activation expires, **Ask me** pauses all saved rules, including Global rules.
New sessions use their configured mode.

New remembered-rule activations are distinguished from explicit session mode
choices. Older unmarked temporary overrides retain their stored mode until they
expire or you explicitly clear them; their origin cannot safely be guessed.
An older Rules override can therefore still leave an unmatched request for you,
even when the space default is Independent review. **Delegate decision** reviews that
request once. To explicitly restore inheritance for a currently pending request's
task/session, use the existing helper with that request's ID and original terminal:

```bash
python3 "${HERDR_APP_HOME:-$HOME/.config/herdr-app}/mods/chat/approval-policy.py" override \
  --request "${HERDR_APP_HOME:-$HOME/.config/herdr-app}/data/chat-asks/req/<request-id>.json" \
  --terminal "<requesting-terminal>" --mode inherit
```

This removes only that session's temporary override. It does not edit saved rules,
answer the request, change global/space/role settings, or reconfigure a running
Codex launch. An explicit task mode still takes precedence over inheritance.

Ordinary evaluation and rule-manager reads physically prune expired saved rules
with an atomic write after re-reading under the writers' lock. Expired temporary
mode overrides are pruned during policy reads as well. Valid rules, unexpired
overrides and audit history are retained. Busy or read-only stores keep their
files intact; expired records still cannot match. An unreadable rule/settings
store leaves the request with the person and a policy-error explanation, rather
than delegating around potentially unseen denies.

## Command chains and pipelines

Literal `|` and stderr `|&` pipelines, conditional `&&` and `||` chains,
sequential `;` commands and newline-separated commands are supported. Operators
inside quotes or escaped with a backslash remain argument characters. Blank
lines, a trailing `;` or newline, and a newline between `&&`, `||`, `|` or `|&`
and its next command are valid. A trailing binary operator, empty component or
malformed chain cannot be covered.

Every component command needs an applicable allow before the complete request
can be approved automatically. A deny on any command or conditional branch wins,
even when shell short-circuiting might skip it, or an earlier command has no match.
The parser retains operator order; approval checks every branch rather than
predicting execution or evaluating precedence. Otherwise unmatched commands use
the configured manual, Assistant or native-review fallback. The card identifies
the first unmatched command. **Create rule…** selects a component and saves only
its exact command or prefix. Saving `tail` leaves `curl` uncovered in every chain
form. Allow once and explicit Assistant decisions still concern the whole request.

History records rule creation as **Rule saved**. The complete request gets an
allow/deny entry only after that answer wins the exclusive claim. A task grant
that encounters a matching deny reports the denial rather than an allowed toast.
History-created future rules retain the original command components and operator
order; they never replay the old chain.

Supported literal `sh`, `bash` and `zsh` `-c`/`-lc` wrappers are parsed without
running them. Grouping/subshells, control flow, background `&`, substitutions,
redirections, complex parameter expansion, globs, CR and escaped line
continuations remain explicit unsupported boundaries. Nested multi-command shell
wrappers within an outer chain remain unsupported because they change grouping.
When a complete literal prefix precedes such a boundary, **Save rule for future
requests** can remember it. The editor explains the boundary; that prefix alone
cannot answer the original complex request. Parsing stops at the first unsupported
boundary and does not guess later actions. Saving a partial rule does not start
independent review. Use Allow once or Delegate decision to decide the full request.

A whole-chain allow payload hash, including an older stored hash, cannot bypass
component checks. Exact whole-request denies keep their original scope, tool and
action identity and take precedence over component allows. Existing fully literal exact argument rules still match when
wrapper options prevent offering a reusable prefix, such as `env -u FOO tail file`
or `timeout -k 2s 5s tail file`. Those options are not stripped into a broad grant.
Unrelated exact non-chain payload rules (for example a specific test command with
output redirection) retain their narrow match. Derived arguments are used only
for matching; request payloads, keys, review tickets and the exclusive answer claim
retain the original request.

## Named tools

Non-shell execution tools also offer **Create rule…**, including
`mcp__openmemory__openmemory_store_project`. Choose **This tool · any arguments**
explicitly to allow or deny every input variant of that exact tool identity,
then select any scope and lifetime, including Global and Forever. The form shows
both its readable name and full namespace-qualified identity. Other names and
namespaces do not match. A non-shell tool's `input.command` field is never treated
as Bash. Browser CLI invocations through shell tools keep that shell tool's
identity and parsed CLI prefix. A named browser tool keeps its own namespace;
its command field is displayed as tool data, and its exact payload remains the
default narrow choice. Only an explicit **This tool · any arguments** selection
grants every command/input variant of that named tool. Shell tools cannot receive
a tool-wide grant.

**Exact payload for this task** remains the separate narrow choice: it hashes the
tool and complete input, retains the original task/session/account/folder, and
does not allow argument variants.

Use **Manage rules…** in Agents settings to inspect and revoke saved rules.
**Approval history…** shows recent local decisions, their source and rationale;
Clear history removes the local audit list. Revoking a rule does not cancel an
action already allowed. History retains at most 500 entries and redacts common
credential arguments; do not deliberately put secrets in rule patterns or rationales.

Rules, history and review tickets are local to the machine. The new rule/review
buttons are disabled on remote permission cards; Allow once/Deny remain available.
Install a compatible build on the requesting machine for its local policy hooks.

## Independent review

Choose **Independent review** as a default or role override, or press **Delegate
decision** on a permission card, including in Ask me or Approved rules mode.
The stored mode identifier remains `assistant`, so existing settings keep their
selection without a migration. New requests start a separate, fresh Reviewer
conversation using the original space’s resolved Reviewer settings, including
its supported account, model and effort. They do not start, resume, interrupt or
send a review message to an existing space or Feature Assistant. The requesting
agent continues waiting for the original permission. Plans and product choices
are never delegated as execution reviews.

Saved rules apply first in the configured mode, and an explicit delegation still
checks saved denies and policy. The review-policy field defines what the
reviewer may approve; the supplied default limits delegation to necessary,
reversible project work and asks you about publishing, deployments, credentials,
destructive changes, financial actions, out-of-project changes and unclear intent.
Customize it within your intended scope. A model judgment is not a deterministic
replacement for command rules.

The independent-review adapter can send only supported, bounded, exact safe
request evidence. In this implementation that is a deliberately limited set of
literal conventional read queries with unambiguous inputs and direct reads of
known conventional project filenames (README.md, LICENSE, LICENSE.md and
CHANGELOG.md). Local configuration and task necessity are not independently verified;
private project paths are not disclosed. Unsupported tools,
dynamic, sensitive, ambiguous or oversized evidence remains with you instead of
sending a partial request to a model or guessing an approval. The Reviewer
receives the exact supported input and applicable policy; it does not receive a
permission ticket, original task identity, or a capability to write an answer.
The adapter uses restrictive provider launch settings rather than inheriting
broader task permissions. A valid first-turn reply may only be an allow, deny,
or ask judgment and a bounded rationale; recorded tool use and extra turns are
rejected. Neither reviewer nor broker executes the operation being judged.

Each review has one attempt and a three-minute deadline from admission, including
startup. At most two independent review slots are reserved per machine; records
requiring cleanup can occupy them too. The compact card distinguishes preparing
an admitted attempt from waiting for a confirmed reviewer start. Neither label
asserts a decision. **Decide myself** reveals ordinary manual controls while the
review continues; the first valid answer wins. **Hide controls** restores compact
activity. Unknown/failed launch, capacity, expiry, unusable result, unavailable
configuration or a changed policy returns the full request to you. A valid
reviewer ask returns its bounded redacted explanation. No ambiguous launch is
replayed, and a failed review does not automatically retry. A fresh explicit
review can be requested while the permission is still pending, subject to
admission and capacity.

The broker alone verifies the original request, file identity, context, deadline,
current policy and absence of an earlier decision before attaching the exact
reviewer’s result. It answers only the waiting permission hook, never broadens
the requester’s sandbox, saves a rule or changes approval mode. The history
identifies an accepted independent-review result and rationale. An Allow means
permission was recorded, not that the operation succeeded.

A pre-upgrade ticket already sent to a Feature or space Assistant retains its
original owner binding and deadline until it settles or expires. Its card keeps
the old Assistant-specific progress and its audit history is not relabeled. New
independent attempts do not give those legacy reviewers fresh authority.

## Advice before deciding

**Advice** appears beside the execution permission controls in native Chat and
web/phone cards. It starts a fresh regular worker even when the requesting
conversation and its existing Assistant are busy or blocked. It is separate
from **Delegate decision**, which requests an independent Reviewer’s actual decision on a supported execution request.
The original permission card continues to wait. Advice shows an explanation
and **More advice** with risks, unknowns and a recommendation; the result is
text only, not an allow, deny, saved rule or tool call. Plans and product
choices do not get execution Advice.

### Worker settings and scope

The Advice assignment uses the normal Worker role settings resolved for the
original request's space, including the existing account, model, effort, Fast
setting, permission mode, and provider sandbox. It follows the ordinary fresh
Claude Code or Codex worker launch and low-priority process path. No separate
API key, model provider, account setup or tool-free mode is needed. An arbitrary
custom launch command or a missing configured account cannot be used: the
worker needs a fresh supported conversation whose reply can be read reliably.

The advice-only brief instructs the worker not to execute the operation under
review, use tools, read or edit project files, change rules/settings, answer
permissions, request credentials or start other agents. **That is the worker's
assignment, not an enforced tool-free sandbox.** A normal worker retains its
configured tools and permissions, including any Full Access selection. The app
adds no decision authority: the worker has the ordinary worker role, not the
designated Assistant role, receives no original ticket, and cannot submit an
advisory result as a permission decision. All existing decision and provider
checks, saved denies, managed constraints and human controls remain unchanged.

### What the worker sees

The brief includes only a fixed vocabulary of operation categories, recognizable
bare executable names and selected possible flags/subcommands, counts and
incomplete-structure indicators. It omits paths, URLs, operands, values, scripts,
patches, arbitrary tool names, free-form request text, request IDs and
account/space/Feature/session identifiers from the evidence. Long or unsupported
input is represented as unknown structure. A normal worker starts in the original
folder, with its normal CLI environment and account; the brief is not an
additional privacy or filesystem boundary. The explanation may be incomplete or
wrong and is never a safety verdict. Check the original request before deciding.

### Timing and lifecycle

There are at most two admitted Advice workers per machine and no waiting queue.
The card acknowledges the request immediately. A dedicated scheduler observer
attempts a pass every second outside ordinary scheduler rounds; the ordinary
round also requests a pass. A slow or unavailable scheduler/core can delay
startup and observation. The broker reads the worker's first completed reply
and ends that transient child. Each Advice slot has its own launch admission;
an unconfirmed launch is retained without preventing another admitted slot. The
worker is not a new tracked project task, does not get the requesting task's identity or browser,
and is not kept or automatically resumed after exit. The scheduler is its parent;
it does not send notices to the blocked conversation. Only the original machine's
compatible card can request or cancel Advice; linked-machine cards can display it.

The attempt expires after three minutes from acknowledgment, including startup.
When a verified first turn has ended but no valid reply is attachable, the
broker allows a 15-second recording discovery/flush grace and reports failure
instead of waiting the full lifetime. It reads the complete fresh recording up
to 1 MiB; a larger recording is rejected instead of dropping earlier records.
Cancellation or permission closure prevents a late result from attaching and the
scheduler ends the exact worker on its next pass. An unavailable account, worker
launch failure, blocked worker, missing/malformed reply or expired attempt leaves
the person's decision available; no automatic worker retry or permission replay
occurs. A lost start receipt is not replayed. If the scheduler or core is
unavailable, the card can expire before cleanup is confirmed. An explicit retry
starts a new attempt only while the original request still waits and capacity is
available. Cancellation or timeout can still consume normal account usage.

The broker binds the attempt to the exact original request ID, payload, file
identity and request context. It checks those and the lack of an answer or
closure before publication. It reads only the exact new worker's completed
advice turn without recorded tool calls, accepts four bounded text fields, and
writes only advice metadata; no result field can select a permission action. Legacy completed Advice can
still display, but the previous separate text-API path is no longer used.
The guarded tests simulate worker launch, observation and cleanup; they are not
proof of actual model response, worker compliance or native device interaction.

## Exact actions and feature ownership

Allow for this task remembers a simple command as before. For a script, compound
command or non-shell execution request it can instead remember a hash of the exact
tool and complete input payload, scoped to the original task/session, account and
folder. A different payload is a new request. This does not grant arbitrary scripts.
Create rule offers the exact task payload for non-chain scripts and the
explicit named-tool option for non-shell tools. A prefix covers only its literal
tokens and permitted argument variants, never an uncovered shell action. For
unsupported syntax, a known literal prefix can still be saved for future matches;
the complete action needs its own decision. Dynamic command components cannot use a
whole-chain exact payload to bypass component checks.

Delegate decision does not depend on a reusable prefix or the current owning
Assistant’s availability. It uses the Reviewer settings for the original space,
with the original request identity checked by the broker. Unsupported complete
actions remain manual; a saved partial rule cannot justify delegation or approval
of an uncovered action. Advice remains a separate redacted informational
explanation; neither independent agent executes the requested operation.

## History and future rules

Approval history labels decisions by their source: You (once), You (saved rule),
a matching saved rule, Independent review, or legacy Assistant review. A native Codex Auto-review handoff is
shown as **Sent for review**, with **final result not reported**; it is not recorded
as an allow or deny because Codex owns that final decision.

Use **Create rule…** beside a history entry to review its command, original account
and folder, then choose a component command or named-tool match, scope, lifetime and
allow/deny decision.
**Save rule for future requests** creates only a future rule. It never replays or
answers the old request. Exact script/payload matches keep the original
task/session. Explicit named-tool matches can use broader selected scopes.
Redacted entries and older entries without
their original request context cannot be converted; create a rule from a new
approval instead. Newly recorded entries retain bounded rule context after their
requests close, without storing full tool-input payloads.

## Installation and a later migration

The policy helper, task package, native controls and shared status readers must
be installed together from a compatible build. Old scoped records and dated
expiries remain readable. Older builds do not understand the new Global and
tool-wide match kinds; do not apply them with a mixed-version installation.
The web chat reads command coverage status but rule creation/management remains in the
native Approvals dialog. Linked machines keep their own local rules and hooks.

An explicit inventory migration is separate from installation. Before running
this build's pruning-capable helpers against an existing inventory, preserve a
private byte-identical snapshot, including expired records. Use matching expired
records from that frozen snapshot as inputs before deleting originals. Selected
Global grants must explicitly use Forever, retain their tool identity, and have
duplicate Space grants removed. This implementation does not perform that live
migration or change any saved approval modes.
