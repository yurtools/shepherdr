# Linked Feature Assistants in the web app (Stage 4)

**Callable, gated machinery — not an enabled remote Feature workflow.**
`REMOTE_FEATURES_ENABLED=false` remains the single live activation gate. The
catalog continues to advertise `remoteLaunch:false`. Existing local native
Features and ordinary linked space Assistants use their existing routes.
Neither Stage 4 nor the [Stage 5 integrated source acceptance](feature-acceptance.md)
installs helpers, starts actual linked agents, or certifies native host actions.
Stage 5 retains the gate on both surfaces; no capability is activated live.

## Selection and owner authority

`service/web-features.ts` uses `service/feature-catalog.ts` and
`RemoteFeatureLaunch` from the accepted [fresh-start](feature-launch.md) and
[session](feature-session.md) contracts. A selected linked space must match the
current existing link's immutable core ID, exact route and bare owner space.
The service's model retains an observed owner document during a disconnect,
not one from a different core subsequently using the same alias. A catalog
reply cannot supply or change the expected owner. An old helper, unknown
layout, offline or changed owner, incompatible policy/hook or absent account
is a refusal. No controller cwd, profile home, provider argv, fallback CLI or
generic template is passed to fresh-start.

A web chat/view key `f:<machine>:<owner-core>:<bare-space>:<feature-id>` has no
terminal, tab, pane, PID, provider generation or folder in it. The service
projects owner-native rows (with a creation digest), including stopped,
never-started, uncertain and completed rows. A failed list retains last known
rows in memory and marks them stale, never authoritative empty. Late list,
owner or role catalog replies cannot replace a newer core's selection. The
URL retains the selected Feature and Chat/Terminal mode. Drafts, scroll
position and outgoing reconciliation are keyed by that route, not by terminal
address. On a service restart offline, the URL remains an unavailable saved
Feature until its owner catalog can be fetched; the in-memory last-known list
is not a new persistent replication store.

## Creation and view mode

The + menu offers **New Feature Assistant** for a selected linked space; an
eligible exact agent text row offers **Create Feature from reply**. The latter
is not Fork. It verifies the selected source session/account, message ID and
text on the original link and space, and uses the accepted `replyHandoff`
bounds (one objective plus preceding context only). Rows whose displayed
text differs from the underlying reply are currently not eligible; select an
exact text reply. No provider-side fork, stale tail, tool call replay, or
local Feature is substituted. A late create response does not select a Feature
in a different space/previously selected view.

Allocate a Feature UUID and launch-request UUID once, before dispatch. The
additive `webIntent:1` owner capability supports `create-native` with optional
`request`; it stores `launchIntent` under the catalog writer lock and includes
it in the creation digest. The same ID and request can reconcile a lost answer;
another request cannot claim that record. The owner helper still reads
historical native rows and accepts legacy wire creates without `request`, but both integrated controllers now require and
verify the same original `request` on create and require `webIntent:1` and
`nativeTasks:1` as well as the launch/session capabilities before creating
or fresh-starting. A missing capability is not a weaker fallback.
`fresh-start` performs all existing owner preflight
and persists its once-only launch claim before the kept terminal starts. A
lost reply is observed with the same request. No expiry or replay. A browser
stores pending request identity before dispatch (not the reply transcript).
If a create reply is lost, the original durable row or in-memory prepared
handoff is reconciled. If both are absent after a restart for a reply-based
request, it refuses rather than recomputing context. An existing never-started
web record can continue its original request deliberately after preflight is
repaired; a previously claimed start cannot start another conversation.

The web view is **service-only**: no native tab, pane, focus, keep/park, name
or close command is emitted. The helper still requires a real saved owner
space and root; a service-only space with no such owner document is unsupported.
A missing owner window is not itself a failure when that saved layout and kept
session exist. The web menu renames the owner catalog row, edits its active or
completed status, explicitly reopens the exact saved conversation, or closes
only the web selection. Native name reconciliation remains native. It neither
claims nor cancels a pending native view (including a dispatched uncertain
claim), so opening or closing a web view cannot duplicate or steal a native
primary or companion. Actual native focus/park/close/name and view CAS remain
the Stage 2/3a contract, not emulated by the browser. The generic web tab
projection refuses native-bound tabs even with the lifecycle gate off;
Feature-bound Chat props are a refusal marker when terminal metadata is
missing, not proof of an actionable owner.

## Chat, Terminal, tasks and role settings

- Automatic list/reconnect observes; `session-check` verifies the already
  captured generation, including foreground, exact provider session and
  account. Explicit reopen invokes `restore` (the existing owner
  `_remote-session` engine and `session-sync` compare-and-capture). A changed or
  ambiguous terminal, stopped record, raw retained Bash, missing log or account
  never authorizes a new session. A newer proved generation on the same kept
  terminal can be followed; a replaced terminal address is not automatically
  adopted without the accepted owner proof. Generic web lost-session/restart
  paths do not reopen native Features.
- Chat publication verifies owner and reader session before sending a view to
  the page. A send requires the selected history key and verified session and
  uses `remoteChatIo` and conditional input. A reconnect or generation change
  fences the in-flight operation. Held sends and automatic delivery retries
  are unavailable. Stage 5 fences
  the original reader history and scope generation, and persists the outbox
  request identity in the service-local `feature-sent.json` ledger immediately
  before conditional input. A lost receipt remains uncertain across service
  restart; repeated request IDs do not dispatch again. The web outbox retains
  that ID even when a lost transcript row is checked again. Known refusal before
  dispatch can retry; inspect uncertain input before composing a new message.
  A failed/unreadable ledger refuses rather than guessing. No message body
  is stored in the ledger. Feature attachment sends are refused until an
  exact owner-scoped file transfer can be verified. Raw Terminal attaches only
  through verified Feature/task route; recheck before typing and on generation
  events. A separate socket may observe, but cannot alter native view claims.
  Core input is not a cross-host atomic compare-and-send operation; this is a
  guarded contract, not a new authorization system. Feature live model restart,
  Fork, rewind, voice and copied approval actions are deliberately unavailable.
- Feature-specific task news and Review use the exact verified
  `verifiedFeatureTaskScope`/`featureRows` from [Stage 3b](feature-tasks.md).
  The owner task helper receives the expected durable Feature binding and
  canonical task list key/folder. A stale or missing verified parent refuses
  scoped service actions. The ordinary space Review/news remain aggregate;
  global Tasks lists are independent and can still display other machines.
  A bound worker's copied decision is unavailable here. A task-specific worker
  terminal drill-in checks its recorded machine, canonical key, Feature
  binding, current foreground and owner before attach; no generic Chat action
  or copied request bypass is created. Existing owner-side evidence and
  decision tokens remain authoritative.
- Settings role menus query the selected machine's actual supported CLI and
  named Codex profile IDs. Offline/empty/missing catalogs are distinct; a
  missing assigned profile is not primary. Model-only changes keep the named
  profile; an explicit primary Feature choice does not inherit the Assistant's
  named account. A destination-owned settings file stays read-only from the
  controller. The existing protected settings push sends only a changed
  machine body and checks the target core for a linked role edit. No account
  homes/authentication, policies or credentials are copied. Actual launch
  still uses the owner role snapshot and effective hook/policy preflight, not
  the UI's configured role label. Owner settings synchronization latency and
  provider-managed permission settings remain runtime acceptance concerns.

## Stage 5 enabling acceptance gates

Keep both native and web controls off until all of the following are witnessed
with authorization in independent linked test spaces and separate authenticated
profiles. Stage 5 completed only the authorized synthetic/source checks; see
[the final acceptance matrix and runtime blockers](feature-acceptance.md).
No release, deployment or gate change was made.

1. Verify accepted helper versions and `webIntent`, `nativeFreshStart`,
   `nativeSession`, `nativeTasks`, actual account/CLI and registered compatible
   approval hook/policy on both owners. Missing or old support must refuse.
2. Exercise + and the exact chosen reply from native and web (one bounded
   initial handoff), lost result, duplicate intent and concurrent window/web
   requests. Verify one durable row/one owner-local kept process, no prompt
   replay, no unintended native tab, no borrowed controller account or root.
3. Verify native actual primary and companion binding, title, explicit
   Chat/Terminal/Beside and close, late view propagation, interrupted swaps,
   uncertain dispatched claims, last-tab refusal. Prove owner/window commands
   cannot mutate a stale pane or steal focus; if no proof is available, retain
   the unresolved claim and keep that mode unsupported.
4. Web desktop and phone: compare local and linked A/B twins, offline and
   reconnect, service restart, exact provider recovery/account, retained shell,
   ambiguous or stopped session, explicit refusal, draft/scroll/outgoing
   identity, view selection and raw Terminal against reused addresses. Verify
   actual provider input/receipt boundaries (including interrupted send), no
   implicit replay and no fresh fallback. Confirm no-window saved space works;
   missing owner layout must refuse. Verify ordinary remote Assistant adoption
   and local Features remain unchanged.
5. Start, queue, resume, Fix, Review and send worker/settings/news through the
   exact machine/list/Feature owner. Confirm old/sibling/local twins cannot
   receive it; ordinary space aggregate Review stays available. Verify actual
   designated reviewer/hook and exact worker terminal drill-in without
   copied approvals or bypasses. Check scoped role/profile choices, delayed
   replies, destination-owned settings, and no cross-machine settings drift.

Stage 4's guarded Python/Bun fixtures and built web screenshots with synthetic
owner transports exercise callable paths and presentation. They do not prove
real remote CLI startup/login, recovery after actual reboot, real provider
send/approval behavior, native runtime pixels/host-action atomicity, fleet
helper deployment, or all Stage 5 gate requirements.
