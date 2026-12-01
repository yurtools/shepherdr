# Remote Feature Assistants: native fresh-start contract (stage 2)

This is **gated machinery, not an enabled remote Feature workflow**. The
native + and chosen-reply actions still refuse linked spaces before writing
a legacy record. A historical misplaced controller row is shown as a
diagnostic, not an actionable Feature. Native legacy local Features and
ordinary remote Assistants keep their own paths. No change to task dispatch,
worker/news ownership, guarded delivery, remote recovery, web routing or
settings synchronization is implied.

The [machine-owned catalog](feature-catalog.md) remains authoritative. The
new `core/feature-launch.js` controller and `herdr_task/feature_launch.py`
owner operations share its scope, locked atomic JSON map, existing trusted
link and version-1 envelope. `nativeFreshStart:1` describes the fresh-start contract; stage 3a adds
[`nativeSession:1`](feature-session.md);
`remoteLaunch:false` deliberately stays false. The native
`nativeRemoteFeatures()` factory is gated by `REMOTE_FEATURES_ENABLED=false`;
fixtures can supply an isolated IO implementation. **Do not flip the gate
before stages 3 and 4 and final acceptance.**

## Creating from a name or a reply

A caller must supply a scope observed from the selected layout and trusted
link, never infer it from a catalog answer. `linkedFeatureScope(hc, space)`
uses the accepted `remoteConnection` check. Select the same core, route and
bare space; use `featureKey(scope,id)` for per-feature cache/slot keys and
`featureCatalog.key(scope)` (route, immutable owner, bare space) for lists.
For a transitive catalog route the existing adapter passes through its
trusted hops. A native view requires a layout and the exact route/core
visible to the accepted remote-session verifier; if either is unavailable,
it refuses instead of falling back locally.

```js
// Stage 3 integration, not a live entry point today:
const scope = await linkedFeatureScope(hc, selectedSpace);
const controller = nativeRemoteFeatures(injectedIO); // isolated fixture
const intent = newFeatureIntent({ name: "Feature name" });
// or, before any write:
// const handoff = await controller.replyHandoff(scope, exactReplySnapshot);
// const intent = newFeatureIntent(handoff);
const row = await controller.create(scope, intent);
const observed = await controller.start(scope, row.id, intent.request);
if (observed.state === "running") {
  await controller.openPrimary(scope, row.id, intent.request, viewRequestUUID);
}
```

Allocate both UUIDs once at the user action and retain the immutable intent
until resolved. Stage 5 makes native creation use the same durable
`launchIntent` as web: the controller sends the original request in
`create-native` and requires the returned row to retain it before it can
start. Integrated create and fresh-start require `nativeFreshStart:1`,
`nativeSession:1`, `nativeTasks:1` and `webIntent:1`. `replyHandoff` matches exactly one agent reply (ID, side,
current text and logical provider session/account), verifies the source
process on the exact link/space before and after account/log resolution
using SHEP-89's `remoteTerminal`, `expectedStamp` and `sameSession`. It
includes the chosen objective once (18,000 UTF-8 bytes), plus at most twenty
earlier user/agent rows (40,000 bytes total); not later replies, tool calls
or a stale message fallback. The local Chat action now also uses the same
exact reply/byte bounds. A reply must have a known source session and message.
Do not recompute a handoff from unrelated current chat on retry.

The owner resolves the saved `workspace-folders.json` root of the bare
space, else the exact space's saved layout folder. It verifies an existing
absolute directory on that machine. No controller root, cwd, account path,
launch argv or template is accepted from the client. Role configuration
uses owner's Everywhere, own machine (`here` or `local`), bare space,
then Feature override of Assistant. An explicit primary Feature selection
does not inherit the Assistant's named profile. The selected folder and
role snapshot are saved; if they change before claim, refuse the start.
Names, status and self-title follow the catalog lock on the owner; no
migration or copying of misplaced rows.

## Additive owner wire operations

All operations use the existing installed helper, `feature-catalog`.
No automatic sync, helper deploy, policy write or account transfer.

| Operation | Additional fields | Owner result |
| --- | --- | --- |
| `create-native` | `id`, optional `name, context, source, autoName, request` (integrated controllers require `request`) | Owner-resolved folder/role snapshot, `creation` digest, `started:false`, durable `launchIntent` when supplied. Same ID and exact request return the same row, even after rename; different request refuses. |
| `fresh-start` | `id, request` | Preflight and durable once-only claim; reconcile the exact process. Same request observes, different request refuses. |
| `observe-start` | `id, request` | Reconcile only, never invokes run. |
| `view-find` | `id, request, route?` | Verified process and unique `observedView` from owner layout, or null (not an assertion based on saved pane IDs). |
| `view-reserve` | `id, request, revision, token, route?` | Grant an absent primary view once, with durable pending token. A lost response is not permission to open another tab. |
| `view-bind` | `id, request, tab, pane, view, revision, route?` | Bind the uniquely observed view using the owner revision, bare core labels and process rechecks. |
| `view-detach` | `id, request, revision, route?` | Only when no primary view remains and the same process is kept; clear view labels/IDs and keep last view mode. |

The optional `route` is ephemeral context for checking the exact qualified
Chat props in the saved layout (a bare prop also works). It is never stored
in the catalog or owner labels. The explicit `featureBinding` Chat props
hold bare owner, space, Feature, request and terminal IDs. A different
controller alias in stale props is not proof: reconcile the layout before
binding. Views are qualified exactly once in the controller.

### Preflight and the fresh-start claim

Preflight runs on the owner: installed Feature template with a usable
command/body, selected CLI and account directory, resolved profile, actual
permission hook registration for that account and policy helper capability.
The manifest's helper-only `~/.local/share/herdr/ask` is supported, as is
the full app hook location. The chosen account must register that compatible
hook; merely copying a file there is insufficient. Missing, old, unreadable,
disabled, incompatible or unavailable support refuses. No trust prompt is
automatically answered; non-manual policy needs known non-bypassing CLI
permissions, native Codex review uses the existing launch transformation,
and unimplemented machine-level approval policy refuses. The helper checks
effective settings and rule/override store shapes without pruning them.
No policy or authentication file is copied or changed. Provider-managed
policies/trust dialogs remain the provider's responsibility; this is not
a new authentication or permission boundary.

Under the same writer lock, recheck core and prior terminal history; record
`launch:{version, request, state, kind, home, folder, mode}` and
`started:true` **before** invoking exactly one owner-local kept `hc run`.
Release the record lock before the run so automatic naming and concurrent
observations cannot deadlock. The one-off template uses the owner's
`feature.md`, owner space-specific instructions, and the absolute owner
`herdr-task feature-name` operation with exact bare space/Feature fields.
No prompt replay is done by the controller or on uncertain failure.

Reconcile via local core server ID, exact role/Feature/space/slot/request,
remote resume marker, unique terminal history, foreground kind, core
terminal and foreground PIDs, creation time, both cwd values, and strict
process-account/log resolution. Recheck full binding before publishing
`launch.receipt` (bare address, creation/PIDs/kind/cwd). A run response
must agree with the observed terminal; retained shells, reused terminal IDs,
unverified account and ambiguous process history are not running owners.
A successful core first-message receipt is saved as `initialSent:true`;
a negative receipt is failed and a lost receipt leaves delivery unknown.
An exact process may still be visible after a lost result, but unknown
initial delivery never authorizes replay.

An already-claimed or historical record cannot fresh-start again, including
when no exact history can be found. A claim does not expire. Preflight
refusals before the claim do not start an agent or mark it started. After
claim, known pre-invocation failure or negative initial receipt is
`failed`; an incomplete observation is `starting`; a verified finished
receipt is `stopped`; a retained shell, ambiguous/missing history after an
uncertain run, inconsistent receipt, or a changed process is
`retained-unknown`. `running` in the stage-2 initial receipt contract is only the exact initial
process (not recovered ownership); stage 3a adds the separate verified
`sessionOwner` current-generation proof. Link/transport errors and unsupported
capability are distinct. List cache retains the last successful rows with a
stale flag; `ok: features:[]` is authoritative empty, not offline or unknown.

### View binding

The injected native adapter checks the current layout and the accepted
remote process identity before native commands. It opens a tab only after
owner reservation and checks the actual owner layout before binding it.
Reconciliation rechecks the owner process and current native pane, tab and
space; it never names or focuses the saved tab ID alone. One primary tab
keeps the durable name (call `reconcileName(scope,id,request)` after owner
rename or self-title without focusing it), Chat/Terminal switches use the same kept terminal,
Beside gets a companion binding but not the primary label/name. Closing a
view parks/keeps (or closes only the Chat pane) rather than killing; it
refuses removing the last tab/pane of a space. Recheck the owner layout
before clearing view labels. A delayed layout may require explicit
reconciliation of the same reservation. It does not authorize a replacement.

## Exact stage-3 handoff and remaining gates

- Preserve `(owner core, bare space, Feature ID)`, the trusted route, create
  intent, launch request and receipt. Use the scoped catalog/cached listing,
  not `workspace.features` ID-only local lookups. A local window on the
  owner must not send a stage-2 native row through legacy start/capture.
- Stage 3 attaches provider-session persistence and verified recovery:
  use SHEP-89 `bindingOf`, `terminalStamp/expectedStamp`, `sameSession`,
  `remoteTerminal`, `remoteChatIo`, `reopenRemote` and owner
  `_remote-session`/`herdr.resume.remote`. The owner start writes the
  remote marker; [stage 3a](feature-session.md) now adds a separate verified
  provider capture and current-generation proof, explicit exact recovery and
  observation-only reconnect reconciliation. It also splits the view claim
  into reserved/dispatched phases; no expiry/replay or fresh session on lost
  history. The initial launch receipt stays immutable and unverified legacy
  session patches of native rows still refuse.
- Stage 3a attaches the native entry points behind the disabled gate. [Stage 3b](feature-tasks.md) supplies the gated
  exact task ownership, news and worker approval routing contract. Enable
  only after stage 4 and final acceptance. The shared local slot/role receipt is not
  the remote start authority. Recheck CLI hook trust, managed policy and
  native layout behavior on the accepted machines with permission; stage-2
  tests do not launch any real agent.
- Stage 4 reuses this contract in the service and web UI, with explicit
  availability/refusal and the same owner/session identity rather than
  terminal/tab IDs. Web creation, routing, ownership and role controls
  remain out of scope.

The stage-2 regression tests run actual scratch catalog writes and installed
helper-only policy entry with injected core metadata/launch result, plus
native-command fixtures and a stale-reply before/after check. They do not
prove native pixels, live remote links, prompts, actual provider login,
permissions, resumed conversations or worker/news dispatch.

See [Stage 4 web lifecycle and final enabling gates](feature-web.md) for the
callable service-only web view and its remaining acceptance boundary.

[Stage 5 integrated acceptance](feature-acceptance.md) records the remaining
native host and service/provider runtime gates. Both controls remain off.
