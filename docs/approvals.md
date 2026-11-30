# Approval modes and remembered decisions

Approval handling is configured in **Yurherdr settings → Agents → Approvals** or
**Space settings → Agents → Approvals**. The dialog is wider to fit the controls.
Choose a default and optional Assistant, Features, Workers and Reviewer overrides. Space
settings override the global layer; roles set to Default inherit its mode.
The default is **Ask me**, so installing this build does not enable automatic grants.

For example, keep unfamiliar actions on **Ask me**, remember read-only `git status`
requests with a project-scoped rule, and delegate other worker requests to the
owning Feature Assistant. The reviewer decides allow, deny or ask; it does not
execute the requested operation in its own process. If the reviewer is unavailable
or uncertain, the original request remains for you. Rules, review and history
reduce repeated decisions without making the Assistant's access level a blanket
permission grant to every worker.

## Modes

| Mode | Behavior |
| --- | --- |
| Ask me | Permission cards wait for Allow once or Deny. Saved command rules are paused, except for a task/session where you explicitly remembered a grant. |
| Approved rules | Matching unexpired rules answer the request; unmatched requests still ask you. |
| Assistant review | Matching rules apply first; other execution requests go to the owning Feature Assistant, or the space Assistant for work outside a feature, using the review policy. |
| Codex Auto-review | Matching rules apply first; remaining requests continue through Codex's native Auto-review when that agent was launched with it. Other agents, or an existing Codex not restarted with it, keep manual approval. |

Execution **Permissions** in the composer determine sandbox/access options.
Approval mode determines who answers a permission request. The Assistant's Full
Access setting does not automatically approve a worker's request. **Autopilot**
schedules work and wakes the Assistant; it is independent of this approval policy.

Codex Auto-review takes effect on a new or restarted Codex launch. Yurherdr sets
an interactive `on-request` approval policy and `workspace-write` sandbox,
preserving an explicit read-only sandbox. It removes bypass/never-ask options.
The chosen account and conversation are retained. Native or managed Codex policy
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
- **Ask Assistant**: delegate this request once, without changing global defaults.
- **Advice**: ask an independent, tool-free model for an explanation of a
  redacted operation while keeping the permission request waiting. Advice does
  not delegate a decision.

Execution cards show who is handling the request: **Checking saved rules…**,
**Requesting Assistant review…**, **Waiting for Assistant review**, or
**Waiting for your decision**. A known owning reviewer is labeled Feature
Assistant or Space Assistant. A yellow warning sign marks a decision for you;
checking and review have quiet clock and Assistant icons. The text stays visible.
The card briefly explains manual mode, an unmatched rule, an Assistant asking
you, or unavailable/expired review when known. You can still take over manually.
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
result. Advice and Assistant review receipts wait for request-bound status.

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
Configured Assistant review and Codex Auto-review keep their unmatched-request
fallback: they already check saved rules first. Explicit task/session mode choices
are preserved. A **Forever** rule persists with JSON `expires: 0`; its task/session
activation still expires. Global, space and role modes remain unchanged. After
activation expires, **Ask me** pauses all saved rules, including Global rules.
New sessions use their configured mode.

New remembered-rule activations are distinguished from explicit session mode
choices. Older unmarked temporary overrides retain their stored mode until they
expire or you explicitly clear them; their origin cannot safely be guessed.
An older Rules override can therefore still leave an unmatched request for you,
even when the space default is Assistant review. **Ask Assistant** reviews that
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
Assistant review. Use Allow once or Ask Assistant to decide the full request.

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

## Assistant review

Choose **Assistant review** as a default/role override, or press **Ask Assistant**
on a permission card, including in Ask me or Approved rules mode. The running
owning Feature Assistant, or space Assistant outside a feature, receives the
exact request, account/folder/task/feature context and the review policy. Its
existing CLI and model make the judgment; review does not start a new agent.
It may allow, deny or ask you, and must provide a rationale. No saved allow rule
or prefix match is required. It cannot review its own request. If it is not
running, the request remains available for manual approval; review never starts
another Assistant automatically.

The review policy field describes what may be approved. The supplied default
limits delegation to necessary reversible project work and asks you about
publishing, deployments, credentials, destructive changes, financial actions,
out-of-project changes and unclear intent. Customize it to your intended scope.
The Assistant's model still makes a judgment; delegation is an explicit choice,
not a deterministic replacement for command rules.

Each review has a private, ten-minute ticket bound to the exact request and the
designated Assistant. Changed, closed, expired or already-answered requests cannot
reuse its decision. The helper records its rationale and answers only that waiting
permission hook; it does not execute the requested command or broaden the agent's
sandbox. If review is unavailable, uncertain or cannot finish, use the original
permission card to decide. An uncertain review shows its specific, bounded and
redacted explanation on that card, with Allow/Deny and the yellow attention mark.
The card distinguishes finding an owner, sending the request, and waiting for a
review. A distinct eligible Assistant can receive a review while busy or blocked;
the card shows its last reported activity, not a claim that it is reviewing.
A successful send does not confirm the Assistant has started or acknowledged the
review. When the designated Assistant explicitly requests the full review details,
the card can report that access, but that is still not a decision. If activity or
delivery is unknown, the card says so. Assistant allow/deny outcomes identify the
Assistant and its rationale; an allow means permission was sent, not that execution
succeeded. The original card remains the place to make a manual decision.

A poll already in flight cannot replace a newer Assistant hand-back with a
waiting-for-review message. The specific explanation stays with the original
request through card refresh and reopen in native Chat and the web app.
Review timeout, unavailable Assistant, unconfirmed delivery, changed policy and unreadable policy have
separate explanations; none claims the Assistant made a decision it did not make.

Requests too large to inline are read in full through a private ticket-bound
helper available only to the designated reviewer while the original request
is pending. Review never silently truncates the action it asks the Assistant to
judge. Saved denies and unreadable policy block delegation or approval; a policy
change during review returns the choice to you. Review never creates a saved
rule or changes an approval mode.

## Advice before deciding

**Advice** appears beside the execution permission controls in native Chat and
the web/phone card. It requests a fresh, independent explanation even when both
the requesting conversation and its existing Assistant are blocked or busy.
It is separate from **Ask Assistant**, which retains its existing delegated
decision workflow. Advice shows a short explanation and **More advice** with
risks, unknowns and a recommendation on the original card. It never runs the
pending action, grants or denies it, saves rules, changes settings, answers
permission cards or reads project files. Allow/Deny remain available according
to the existing policy; plans and product choices do not get execution Advice.

### Provider and opt-in

Independent Advice uses OpenAI's text-only [Chat Completions API](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create)
with the fixed [GPT-5.4 mini snapshot](https://developers.openai.com/api/docs/models/gpt-5.4-mini).
The provider documents that `tool_choice: none` allows only a generated message.
The request supplies no tools or functions, search, attachments, credentials in
messages, session/history, or ability to call the local app. It uses strict
structured output with four text fields; malformed, refused, incomplete,
wrong-model or tool-call responses are discarded. There is no local agent,
shell, MCP server, permission capability or tool dispatch loop, and there is
no fallback to an existing conversation or a less isolated CLI.

This is optional, separately billed API use, not a use of your Claude/Codex
login or subscription. The machine operator must opt in by securely provisioning
a dedicated OpenAI API key in the machine-local Herdr App secrets folder as
`advice-openai.key` (normally `~/.config/herdr-app/secrets/advice-openai.key`).
It must be owned by the app's user, a regular nonsymlink file readable only by
that user (mode 0600 or 0400). Use trusted secret-management tooling; do not put
a key in a project, chat, agent environment, shell command or saved rule. There
is not yet a provisioning UI. The trusted helper reads only this dedicated key
and uses it solely in the HTTPS authentication header. This protects the key
from the independent model, not from existing processes with access to the
same local user’s private files. It does not read CLI
authentication or the shared vault. Missing, invalid or too-permissive key
files produce **Independent Advice is not configured** without sending anything.
Network, account, model availability and API errors leave the card waiting for
a human decision. Use the original machine's compatible card; linked-machine
cards can show advice but cannot request or cancel it from here.

### What leaves the machine

Only a fixed vocabulary of operation categories, recognizable bare executable
names and selected possible flags/subcommands, counts and incomplete-structure
indicators are sent. All paths, URLs, operands, values, scripts, patches,
arbitrary tool names, free-form text, task/account/space/Feature/session IDs and
other request metadata are withheld. Long or unsupported input is represented
as unknown structure. Even recognizable words are untrusted evidence, not
instructions; the model cannot inspect the actual executable, shell environment,
files, or network state. Advice is intentionally less specific than the original
card, may be wrong, and is never a safety verdict. Check the full request before
deciding. The HTTPS endpoint is fixed; requests set `store: false`, but provider
[data retention rules](https://developers.openai.com/api/docs/guides/your-data)
still apply. No raw request, prompt, provider error, API key or provider receipt
is added to local advice logs.

### Timing and lifecycle

There are at most two concurrent local attempts per machine, no queue, no
automatic retries, and no warm session or connection pooling. Each fresh
attempt sends one text request, with a 14-second provider wall-clock deadline,
600 output tokens and a 16 KiB response cap. The helper is also subject to
the existing 20-second execution bound. A killed helper's pending metadata
expires after 19 seconds from acknowledgment; native/web watches or their
fallback reads refresh the card. A capacity limit, failure, timeout or
cancellation does not replay the request or answer it. A cancelled network
request may already have reached the provider and incurred cost; it cannot
attach a late result locally. The same pending or completed attempt is
deduplicated. An explicit retry after failure/cancellation starts a new
attempt only for a still-open permission.

The trusted helper binds advice to the exact request ID, payload, original
file identity, request context and random attempt ID. It rechecks these and
the absence of an answer or closure before publishing; stale and unrelated
results cannot attach to a successor. The model receives none of these
identifiers. There is no helper for a model to submit or authorize anything.
Existing permissions, provider enforcement, rules and the human's decision
path are unchanged. Actual provider latency, billing and cancellation on the
provider's side depend on the account and network; measurements with synthetic
transport are not live provider performance. Reuse may be considered only
after measuring this fresh-request path.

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

Ask Assistant reviews the complete request independently of whether it can become
a command-prefix rule. Workers belonging to a named feature route that review to
its Feature Assistant. Ask Assistant finds the running owner by the original
space and durable feature ID if its terminal address has changed. A restored
shell is not an Assistant. Ask Assistant does not start a new agent or send the
request to another feature; reopen the feature to resume its conversation
before retrying. Independent Advice does not look up this owner. An expired or unavailable reviewer leaves the decision with the
person; approval never executes the requested operation as the reviewer.

## History and future rules

Approval history labels decisions by their source: You (once), You (saved rule),
a matching saved rule, or Assistant review. A native Codex Auto-review handoff is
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
