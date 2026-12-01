# Exact linked Feature sessions and views (stage 3a)

This is a **gated, callable native recovery contract**, not enabled remote
Feature support. `REMOTE_FEATURES_ENABLED` in `core/feature-gate.js` is false
and is re-exported from `core/feature-launch.js`; the catalog still advertises
`remoteLaunch:false`. See the accepted [catalog](feature-catalog.md) and
[fresh-start contract](feature-launch.md). Existing local Features and
ordinary remote Assistants keep their separate routes. Stages 3b and 4 are implemented; the [Stage 5 integrated source acceptance](feature-acceptance.md)
retains the live gate because native and provider runtime acceptance is not complete.

## A durable Feature and two different process receipts

The identity is the immutable owner core, bare space and Feature ID, plus the
original native create digest and fresh-start request. A trusted route is
client context, not part of owner data. The original `launch.receipt` remains
immutable (terminal, creation time, root and foreground PIDs, CLI, cwd). It
is **not** proof of a recovered process.

The owner captures `session`, `kind`, `home`, `log`, `argv` and `sessionOwner`
(an independently verified current process identity) in the same catalog row.
The `herdr.resume` label is the accepted machine-local provider record; the
`herdr.resume.remote` label identifies its owner core. The top-level provider
fields describe that owner's original logical session and account, not a
controller account, local pathname or saved slot. A Codex rollout generation
can change without changing the logical session/account. No transcript is
copied to persist the identity; the original bounded create handoff is not
replayed.

`herdr_task/feature_session.py` uses the catalog writer lock, checked core ID,
exact unique local terminal history, launch receipt/request and stable bare
role, Feature, slot, space, cwd and account bindings. It calls the accepted
`revive.capture_remote`, strict provider resolver and `saved_account`. It
rechecks the terminal, core, previous label, process and strict session/log
observation after provider IO and after writing the resume label, before
publishing a new `sessionOwner`. A changed logical session (even on the same
PID), foreign or ambiguous account/history, changed binding, or late
observation cannot replace a saved proof. A subsequent generation must have
the exact preceding provider identity and the accepted recovery record or
in-flight recovery claim, plus a verified live process on that same kept
terminal. Legacy arbitrary session updates of native records still refuse.

The existing owner `herdr-task _remote-session` is the only explicit recovery
engine. Its existing `.tick.lock`, conditional checks, duplicate-session
search, saved-account validation, durable `remote-resume` claim and exact
resume command are reused. For native Feature terminals it now additionally
checks the locked Feature row/launch/provider proof before invoking that
engine and synchronizes the exact resulting foreground afterward. A Feature
with no matching saved proof, an intentionally exited same shell, missing
log/account, finished terminal, completed Feature requiring recovery, wrong
core/slot/Feature/space/cwd/request, uncertain previous resume, or ambiguous
owner does not get another start. Claude recovery binds the verified default
Claude account explicitly; named Codex profiles keep their exact homes.
No new-session or CUT/FRESH message is sent. A late valid result can finish
a previous claim without replay.

The existing machine-local `revive_pass` captures native Feature processes
(including Terminal-first and late exact captures); no automatic shell send
is added. The window tick and service job's machine eligibility include exact
native Feature launch markers before a first provider capture; this only
selects the existing owner tick, not an Assistant, task parent or Autopilot
owner. Generic web lost-session fallback refuses Features, even on the owner
machine. Generic web Chat/reopen/restart paths refuse native Feature rows and
linked Feature terminals while stage 4 is pending.

## Owner API (additive catalog v1)

`capabilities` adds `nativeSession:1` (implementation capability, not live
readiness). Stage 3 requires it and `nativeFreshStart:1` before create, fresh-start and explicit shell recovery; a
missing/old/downgraded helper cannot authorize a view or generic recovery fallback.

| Operation | Fields beyond version/owner/space/op/id/request | Purpose |
| --- | --- | --- |
| `session-sync` | optional `stamp` (exact `terminalStamp` with **bare** address) | Verified compare/capture/rebind only; owner resolves session/account. Does not start or send. Retains old provider proof on refusal. |
| `session-check` | optional exact bare `stamp` | Read-only verify of the already captured provider generation, no label/catalog write or adoption. |
| `observe-start` | none | Reconcile initial receipt or captured generation. `running` describes last exact owner observation, not an authorization to send. Other states include starting, failed, stopped, retained-unknown. |
| `view-find` | `route?, generation?, checkOnly?` | Verify current provider owner and saved layout; unique `observedView`, absent view, or exactly bound-old and opposite-mode `observedViews` in one tab. Other ambiguous views refuse. `checkOnly:true` verifies only previously captured proof without writing. |
| `view-reserve` | `revision, token, generation, route?, claim:1` | Reserve an absent primary view once. The new claim protocol permits an unused reservation to be canceled by CAS. Older callers' claims are not revocable. |
| `view-dispatch` | `revision, token, generation, route?` | Compare same reservation/absent view; mark it dispatched before the native app call. No second grant. |
| `view-cancel` | `revision, token, generation, route?` | Only an unsubmitted `reserved` claim, with no observed primary view; revokes token and increments revision. Never cancels a dispatched/legacy uncertain claim. |
| `view-bind` / `view-detach` | stage-2 fields and `generation` | Check exact current owner/session and actual layout; bind only unique primary, or detach an absent, kept owner. Preserve durable title, last view mode and original receipt. |

All new operations use the existing installed helper and prior wire scope.
`session-sync` takes no provider session, account, argv or logs from a client.
`generation` is the exact bare `sessionOwner` object, alongside the view revision; mutating native view operations on captured records require it, so stale operations cannot act on a recovered PID. Stale stamps are refusals; they do not write new identity. Owners do not
install another helper as a side effect. An old view binding never authorizes
an operation on a reused pane or tab.

## Consumer API and integration

Use `RemoteFeatureLaunch` from `core/feature-launch.js` with the accepted
`FeatureCatalog`, the trusted link's `hc`, `exec(machine,args)` for the
existing owner `_remote-session`, and (for views only) a native view adapter.
The `nativeRemoteFeatures()` factory in `lib/features.js` refuses live use
while gated; tests inject IO, not a switch to the live gate. No stage-2-only
receipt shortcut is available through the controller.

```js
const scope = await linkedFeatureScope(hc, selectedLayoutSpace);
const controller = new RemoteFeatureLaunch({ hc, catalog, exec, ...viewIO });
const listing = await controller.list(scope); // stale != empty; link checked both sides
const row = listing.features?.find(r => r.id === selectedFeatureId);
// Verify every time prior to routing a task, news, view or guarded delivery:
const live = await controller.verifiedOwner(scope, row.id, row.launch.request);
// {record, state:'running', address, terminal, stamp}; exact session/account
// and current process + labels. Do not infer it from the original receipt.

// Explicit user reopen, not polling and never a fresh start:
await controller.restore(scope, row.id, row.launch.request);
// Reconnect/refresh: observation, bind a late unique view, reconcile title;
// does not recover a shell, open a tab, focus, send, or replay:
await controller.reconcile(scope, row.id, row.launch.request);
```

The stage-3 native entry points use the same controller. The persistent tab
bar consumes scoped requests from +, exact reply, sidebar open/status,
rename, Terminal/Chat switch, Beside and close; the request records its
original selection and the exact qualified pane/tab/terminal where relevant.
A create intent has its original UUIDs and bounded handoff retained until
resolved. An ambiguous create/start is retried only with those UUIDs;
ordinary reopen does not become fresh-start. A linked catalog refresh retains
unavailable rows with a stale flag, never silently treats them as `[]`. The
native cache generation prevents late observations replacing newer ones; only a bounded display/selection summary is shared between mods, not provider log paths, account homes, argv or reply context;
consumer scopes come from the trusted link, not from a row. A new core on the
same machine route cannot act on the old core's selection. The local owner
view of native rows remains diagnostic/guarded, not the legacy local path.

The original `featureBinding` props retain bare owner/space/Feature/request/
terminal; qualification happens only at the native boundary. A verified
primary tab keeps its owner title (including a late self-title), same kept
terminal and mode across exact recovery. Chat verifies the exact owner and
primary/companion view before reading that machine's log, and composes
`remoteChatIo` with the additional Feature session check for delivery. Drafts
are keyed by durable owner/space/Feature (companions have separate views),
not by bare slot or process PID. An unavailable or changed process retains
queued text as pending explicit retries, and does not send it automatically.
Reconciliation never steals focus. The accepted SHEP-92 Refresh button uses `session-check` and `view-find` with `checkOnly:true` to check only the already captured generation; it cannot recover/adopt or change a draft, label or catalog. Late read results are fenced by Chat’s existing read epoch. Explicit open/swap/Beside checks the
original selection again before structural/focus commands. Close parks/keeps
or closes only the view, and refuses the space's final tab/pane. Beside
registers a separate scoped companion; it cannot claim the primary name or
label; changing its view cannot follow an unrelated same-slot agent.

## Gates, native runtime limits, and next stages

- A two-phase view reservation permits safe cancellation *before* dispatch.
  If the host action may have been dispatched but no view is visible, keep the
  claim uncertain. The native command API does not expose a durable action
  receipt/fence proving a timed-out `tab.new` / `terminal.keep` did **not**
  execute. Clearing such a claim using elapsed time or layout absence alone
  would allow a delayed duplicate. A later exact unique view can bind it;
  old unknown claims remain retained. An interrupted swap with exactly the
  old bound view and opposite mode in the same tab can be finished by an
  explicit mode choice using the already existing panes; not by auto-opening
  a third pane or guessing which to close.
- The native `PaneInfo` snapshot exposes pane/tab/mod/terminal IDs, not arbitrary
  Chat props or a companion's complete shown-terminal identity. Primary Chat
  proof therefore also reads the owner's saved layout; injected fixtures
  exercise the exact binding. Cross-window conditional pane mutation, native
  layout propagation after helper results, companion `terminal.show` semantics,
  and whether an interrupted `terminal.park` can lose the kept bit before
  `keep` is repaired need acceptance on the actual native runtime. There is no
  atomic park-and-keep or focus/owner compare-and-set contract in the current
  adapter. Refuse ambiguity rather than asserting native pixel/interaction
  proof. A local owner window or transitive route without the accepted
  `remoteConnection`/qualified layout contract must stay guarded; never use
  local legacy resume or strip a route to guess an owner.
- [Stage 3b](feature-tasks.md) provides the gated worker parent/news/settings,
  remote worker availability and task approval routing contract. Use `verifiedOwner` / machine-local `feature_session.sync`
  (exact owner, space, Feature, launch request) before routing; neither a
  cache's `running`, a local slot, a generic `herdr.role=feature` label nor
  original launch receipt is availability. Do not use this tick eligibility
  for Autopilot or widen ordinary ownership.
- Stage 4 owns web creation and lifecycle. Reuse scoped catalog, verified
  owner, explicit restore and no-replay view contract; the generic web
  refusal should only be replaced by dedicated Feature routing. General
  session history indexing, account menu redesign and task approval changes
  were not added here.
- Synthetic guarded Python/Bun tests exercise actual owner catalog writes,
  accepted recovery algorithm with fake core/process observations, and
  controller/native-command fixtures. They do not prove real remote agent launch,
  provider login, prompt delivery, actual native pixels, native host action
  atomicity, real reboot, linked fleet deployment, or worker/task/news policy.
  No such live action was attempted in stage 3a.

See [Stage 4 web lifecycle and final enabling gates](feature-web.md) for the
callable service-only web view and its remaining acceptance boundary.
