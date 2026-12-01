# Remote Feature Assistants: Stage 5 acceptance and activation decision

**Keep remote Feature activation off.** This is integrated source and
isolated-fixture acceptance, not certification of a real linked lifecycle.
The accepted starting tree was `5b0b15b5` (SHEP-96), with SHEP-89, 90, 91,
93 and 94 already included. The restrictions on Stage 5 explicitly excluded
real remote agent startup, prompts, approval exercises, native structural
actions, deployment and changes to trust, credentials, settings or provider
permissions. There is no release or activation here.

## Live capability boundaries

| Surface | Actual entry point | Decision |
| --- | --- | --- |
| Native linked + and chosen reply | `startFeature`, launcher dialog save, Chat `featureFrom`, `queueNativeFeature`, tab-bar Feature controller | Disabled by `REMOTE_FEATURES_ENABLED=false`; no legacy create or launch on a linked space. |
| Native linked list / open / view changes | `nativeRemoteFeatures`, sidebar refresh, `nativeFeatureRef`, Chat's exact Feature verifier | Gated; a scope/record is not an actionable primary or companion. Owner-local windows with native-created records remain guarded, not the legacy local launch path. |
| Web linked Feature lifecycle | `webFeatures` production factory, `requireWebFeatures`, dedicated `feature-*` and durable `f:` routes | Disabled; the factory returns no controller. No client option activates it; generic Chat/restart/task/Terminal paths must not become Feature fallbacks. |
| Catalog and owner helper | Versioned `feature-catalog` and machine-local recovery/task commands | Contracts are callable with explicit scope, not an activation switch. `remoteLaunch:false` is unchanged. Capability flags describe wire operations, not compatible accounts, policy, window behavior or real readiness. |
| Local legacy Features and ordinary linked Assistants | Existing local Feature store/launch/view path; existing ordinary Assistant owner selection and SHEP-89 recovery | Unchanged; do not use Feature start/intent or Feature task guards to route ordinary Assistants. |

The shared live gate lives in [core/feature-gate.js](../core/feature-gate.js)
and is copied into mods; it is not a settings key. Do not toggle it based
on green tests. The service-only web view avoids *all* native structural
operations but is still unverified at the provider input and owner worker
boundaries. No mode has completed its full required live lifecycle.

## Integrated refinements

- **One create identity on both surfaces.** Native + and exact reply now
  pass the immutable launch-request UUID in the owner create, just as web
  does. The same owner row contains the request before any claim. Both
  controllers require the full create/start capability set: `nativeFreshStart`,
  `nativeSession`, `nativeTasks`, `webIntent` at version 1. Missing or
  downgraded capabilities refuse before creating or claiming. The legacy
  wire contract remains readable; do not retrofit an unbound old row by
  guessing its original intent. Web's deliberate start of a never-started
  row uses the persisted request; ordinary reopen is not a fresh-start.
- **No generic native-tab fallback.** The saved owner document retains a
  refusal-only marker for native Feature Chat props. The web projection
  suppresses such tabs even when the global gate is off, a process is
  parked, or the service runs on the owner. Terminal-first marked Features
  are also excluded. Generic native tab mutations refuse these known
  protected views; local unmarked Features and ordinary linked Assistants
  retain their existing paths. A marker is never proof to open a view.
- **Failure is not empty.** In the service, an unsupported/failed listing
  without the catalog's own cached result retains the service's prior
  owner-scoped rows, marks them stale, and clears verified availability.
  Only an authoritative successful list can remove rows.
- **Exact outgoing request.** Service Feature delivery fences the selected
  reader history/epoch and observed scope connection generation throughout
  preflight, including a disconnect/reconnect to the same core. A service
  dispatch requires a bounded original outbox ID and writes its claim to a
  separate service-local receipt ledger before calling conditional input.
  A receipt can confirm success, but an error or lost reply after dispatch
  leaves the ID spent and uncertain, including across service restart.
  Concurrent duplicates observe the same request; a later duplicate cannot
  send it again. The browser's lost-transcript Retry retains that ID; it
  checks the receipt rather than automatically composing a new message. A failed preflight before dispatch can retry. The ledger
  retains only route/request, time and result/uncertainty (not text, provider
  logs or credentials); it does not age a spent ID into a new send. Invalid
  or unwritable storage refuses input. It is a single-service-process
  receipt fence, not proof of provider receipt or of filesystem durability
  across actual power loss. Feature attachments are refused because the
  existing generic file transfer is not atomic with exact owner validation.
  Ordinary Chat's send cache and attachment handling stay separate.

## Regression matrix: authorized evidence

Each row describes what the tests actually exercise, not a claim about
an installed or linked provider. Native host commands, core transport, and
provider observations below are injected fixtures. Python owner tests use
real scratch catalog/file locks and writes; task-dispatch tests use real
throwaway Git repositories and mock transport. The service-only web fixture
uses the built UI and real controller/Compat projection with synthetic owner
transport. It does not connect to a remote machine.

| Area | Verified fixture / source boundary | Still not proven |
| --- | --- | --- |
| SHEP-90 catalog | Local/A/B with identical IDs, scope, authority, atomic concurrent writers, self-title, corrupt/misplaced record refusal, helper downgrade, stale vs empty and transitive catalog hop construction. `test_feature_catalog`, `core/feature-catalog.test`, `service/feature-catalog.test`. | Real trusted routes, owner identity after route replacement, installed helper versions. |
| SHEP-91 launch | Exact owner saved layout and root, effective owner role/CLI/profile/template/hook/policy, explicit primary account, missing/malformed capability refusal, chosen reply context exactly once, concurrent and lost-result one row/claim. `test_feature_launch`, `test_feature_reply`, `core/feature-launch.test`. Actual native +/dialog/reply gate exercised with inert host adapters. | Owner-local CLI launch/account login, actual first-message receipt and trust prompt. Lost run receipt does not prove first message arrived. |
| SHEP-89 / 93 recovery and views | Immutable launch receipt vs current capture, original account/log/session, retained shell, deliberate stop, wrong kind/owner/folder/account or stale generation refusal, no fresh fallback. Primary view scope/layout binding, name, Chat/Terminal, companion, reservation before/after dispatch, interrupted swaps and last-tab refusals. `test_remote_session_recovery`, `test_feature_session`, `core/feature-launch.test`, `test/native/feature-titles.test`. | Actual owner document propagation, native pixels, conditional pane operations, keep/park/show behavior, actual recovered provider process. |
| SHEP-94 tasks | Real scratch task worktree, queue/start/resume/Fix, owner binding, exact canonical list/folder, old/sibling/local twins, worker/reviewer settings, old helper refusal; scoped Review/news, unavailable owner holds, uncertain settings/news receipt, hash-bound delegation with no real approval; exact worker drill-in. `test_feature_task_dispatch`, `core/task-owner.test`, `service/task-routing.test`, native task-routing fixtures. | Actual worker/reviewer process, designated reviewer receiving real request, owner hook behavior, delayed settings/news on real core/provider. |
| SHEP-96 web | Durable selected route, saved service-only space with no native window call, missing saved owner layout refusal, exact reply and name create, lost create/start, stale owner/reader, explicit reopen same session, task and aggregate Review, exact worker terminal, no generic copied decision. Browser fixtures at desktop and phone widths and role/profile/selection/draft/outbox unit tests. `service/web-features.test`, `service/send-once.test`, `web/src/feature-route.test`, `web/src/chat-state.test`, role-choice/settings tests. | Real browser-to-service-to-linked-core send and raw-Terminal input/receipt, cross-host account selection, destination-owned settings propagation and stale route during dispatch. |

## Specific remaining runtime gates

1. **Host action atomicity.** Native `view-find` checks the owner's saved
   layout and `primaryFeatureView` verifies qualified native selections,
   followed by exact process and generation rechecks. There is no host
   conditional pane/tab mutation that atomically compares that owner,
   pane and generation. A race between the last preflight and
   `tab.new`, `terminal.keep`, `pane.split`, `pane.close`,
   `tab.rename`, `tab.select` or focus can change the target. No safe
   timeout proves a dispatched view action did not execute: leave its
   reservation uncertain until an exact unique view appears. An unused
   reservation can be canceled by revision and generation CAS.
   `terminal.park` followed by `keep` is not atomic; a crash between them
   could leave the original process not kept. A companion's shown terminal
   and ownership cannot be independently verified from PaneInfo alone;
   `terminal.show` semantics and interrupted companion replacement are
   not proven. Last-tab closure must refuse because it can remove a space.
   These are structural-action blockers, even if fixture UI succeeds.
2. **Link and window topology.** The catalog's trusted-hop transport supports
   building a transitive route; it does not establish live native or recovery
   addressing. The lifecycle requires an exact route/core from
   `remoteConnection` and a matching saved owner layout. An unsupported
   transitive native/recovery route, an absent saved owner space, or an owner
   alias/core mismatch must refuse; never flatten a route or use the local
   legacy slot. A helper-only owner needs its protected helper/template/hook,
   effective settings and saved owner document, not a running window. The
   service-only web view can project such a saved space in fixtures. Native
   owner-window routing for its own native records is intentionally guarded.
3. **Conditional input is not a provider transaction.** SHEP-89's exact
   before/after link, terminal, account and provider proof plus conditional
   `terminal.send` is the existing preflight boundary. It does not atomically
   tie the foreground generation to actual provider input. A retained Bash,
   replaced session, denied policy or stale/ambiguous account cannot authorize
   fallback. A service input receipt fence prevents same-ID replay; it cannot
   prove the prompt reached the provider or remove partially typed input.
   The service Feature IO only exposes machine/get metadata and conditional
   send; Claude's additional read/Enter confirmation cannot be assumed
   available (a core confirmed start receipt is distinct from a successful
   transport). No held sends, auto replay, generic copied approvals, Feature
   forks, model restart, rewind, voice or attachment transfer are certified.
   Raw Terminal and worker drill-in require their exact routes and guarded
   foreground checks; they are not an alternate approval surface.
4. **Owner task and policy readiness.** A wire capability or a profile
   label is not proof of effective launch policy. Live test evidence is
   needed for registered compatible hook and assigned account, role settings,
   designated worker/reviewer and task/news/settings delivery. A denied,
   ambiguous, offline or stale owner retains its work/news rather than
   redirecting to the ordinary space Assistant or sibling. No worker
   decision may be copied or approved merely because a list row is visible.

## Minimum next acceptance (separate authorization)

Obtain a separate task with explicit permission for the following, not a
reinterpretation of Stage 5's restrictions. Use disposable spaces in the
existing trusted direct links and already independently authenticated
profiles; no credential transfer, broad discovery or weakened policy.
Keep existing people's spaces, drafts, records and processes untouched.

- Verify the owner helper versions/capabilities, saved root/document and
  compatible effective hook/policy/profile on each test owner. If an
  approved targeted helper deployment is needed, separately authorize it
  first. Do not deploy fleet-wide merely to test.
- With permission for test-agent startup and bounded test prompts, exercise
  native and web +/selected-reply from two distinct owners with colliding
  bare IDs/folders and ordinary/local controls. Check one persisted request,
  claim and kept process for lost and concurrent results; verify the actual
  provider initial handoff once. Check exact original-account recovery on a
  retained test shell/missing or stopped session, not a new conversation.
- Before authorizing native structural mutations, obtain a conditional
  host operation or a proven equivalent owner/generation fence and durable
  host-action receipt for the operations above, including kept-bit and
  companion semantics. With explicit native action permission, exercise
  the existing window's disposable test spaces, late layout, focus,
  interrupted swaps/close, companion show, and last-tab refusal. Do not
  start another native window or use production spaces for these tests.
- With explicit test-message and Terminal input authorization, verify the
  exact provider foreground at actual send/receipt, including interrupted
  mid-turn input, reconnect and both supported providers; never replay the
  lost prompt. Verify desktop/phone actual service view, preserved drafts,
  no-window saved owner layout, local/peer twins, old helper, offline and
  replaced core. A route or input mode lacking a safe runtime fence stays
  unsupported irrespective of unrelated green tests.
- With separately authorized test worker/reviewer starts and inert test
  permission requests, verify exact owner worktree/start/queue/resume/Fix,
  setting/profile resolution, news holds and recovery, request-hash-bound
  designated reviewer/hook and worker terminal drill-in. Observe decisions
  without granting a broader rule, copying unseen approval, or accepting
  work. Validate destination-owned settings and no cross-machine drift.

Re-evaluate activation only with that evidence. If only a narrower mode
satisfies every relevant lifecycle and exact-target prerequisite, propose
a capability-scoped gate for that mode; native unresolved structural
operations, unsupported topology or unverified delivery must stay off.
Do not change the shared global gate or claim full parity until justified.
