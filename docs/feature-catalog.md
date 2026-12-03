# Machine-owned Feature records (stage 1)

This is the storage and helper contract for Remote Feature Assistants. It
does **not** enable remote Feature Assistants. Stage 2 adds a gated, callable
[owner fresh-start and native view contract](feature-launch.md). The native
`openFeature` local-space guard remains; remote creation, task dispatch,
recovery and web lifecycle are not enabled. Ordinary remote space Assistants
retain their existing path.

## Identity and storage

A Feature is identified by **(owner core ID, bare space ID, bare Feature ID)**.
A Feature ID is unique on its owner, not in the controller's entire fleet.
Two linked cores and the local core can all hold a Feature with the same bare
space and Feature IDs. A folder, name, pane, terminal or provider session is
not the key.

The owner stores the existing JSON map, keyed by Feature ID, at
`<app home>/data/workspace-features.json` (normally
`~/.config/herdr-app/data/workspace-features.json`). The helper-only machine
needs only this data directory, not an installed Herdr App or a window.
`herdr_task/features.py` implements the catalog once; both entry points use
the same `workspace-state.lock` and file-flushed atomic replacement. Reads
take an atomic snapshot and do not create a catalog or require a writable
lock. Invalid/corrupt data is an error, never an empty replacement.

Records retain their original fields. The owner never stores the controller's
route name in the space, Feature, tab, pane or terminal IDs. The expected owner
core ID is compared to the ID in the owner's own default core's `core.json`
under `XDG_STATE_HOME` (or `~/.local/state`); alternate core sessions do not
share this store through the strict API. The create and list operations require
a matching local space in the owner's saved `herdr-app` document
(`docs.json`). A missing document or space is an error, not an empty catalog.
An exact existing record can still be read or edited if its space has since
closed; its space binding cannot be changed. Nothing here creates spaces.

## Shared client contract

Native consumers import `featureCatalog` from their mod's
`workspace-store.js`. Service consumers instantiate `featureCatalog(hub)`
from `service/feature-catalog.ts` once for their catalog consumer. Both use
`core/feature-catalog.js` and the same wire protocol.

Supply a scope observed from the **existing trusted link** (e.g. a machine's
core ID from the reach map or local server status and the selected layout
space). Do not learn the expected core ID from the catalog's own response,
infer it from the alias, or fall back to the controller if it cannot be verified.
Respect the Other machines add-on and existing connection/selection checks in
the caller; the API is not discovery or a new trust boundary.

```js
const scope = { machine: "peer>target", owner: "core-target", space: "peer>target/sp1" };
const capability = await featureCatalog.call(scope, "capabilities");
const listing = await featureCatalog.list(scope);
const record = await featureCatalog.call(scope, "get", { id: "feature-id" });
```

- `machine: null` means here. A direct route can be `peer`; a transitive
  route uses the existing reach-map spelling `peer>target`. Native `exec`
  or service `machine.exec` routes to the first hop; subsequent hops use
  existing `hc exec --on` links. No helper is installed from this request.
- Space and Feature/view IDs can be bare or qualified by **that exact route**.
  The shared adapter unwraps them once and refuses conflicting or double
  prefixes. Wire data and returned records use bare IDs. To render or route a
  view later, qualify the bare ID with the selected route at the client
  boundary; never put that route back into the record.
- `call(scope, op, fields)` returns a bare record for record operations and
  the capability object for capabilities. It throws a `FeatureCatalogError`
  with `status` and `code` on refusal. A malformed response, mismatched
  owner/space/Feature or missing capability is not success.
- `list(scope)` returns `{ status, stale, features, fetchedAt, code?, error? }`.
  `cached(scope)` reads the last such observation without contacting anything.
  The cache is in memory, separately keyed by route, immutable core ID and
  space, so a different core reusing an alias cannot get another owner's rows.
  `ok` with `features: []` means authoritative empty; `unknown` with
  `features: null` means no successful observation. `offline`,
  `unsupported`, and `error` distinguish link failure, missing or old
  helper, and other refusal. A failed refresh retains last successful rows
  and timestamp with `stale: true`; never treat them as live ownership.
  Concurrent late refreshes cannot replace newer ones. Mutations (including
  ambiguous transport failure) mark the affected cached list `stale` and
  invalidate older in-flight reads; explicitly refresh it.
  This is not a durable replication cache: the owner JSON is authoritative.
  Each native mod or service consumer has its own instance.

## Owner wire operation (version 1)

The existing protected helper bundle installs `~/.local/bin/herdr-task` on
helper-only machines. The new command is:
```sh
herdr-task feature-catalog '{"version":1,"owner":"core-target","space":"sp1","op":"list"}'
```

Send it as a single JSON argument on the owner, not as a shell-interpolated
command. The client adapter uses the owner's installed helper path (no
`herdr-task --on` auto-copy; that form is explicitly refused). The owner supports a request of at most
96,000 serialized UTF-8 bytes. The versioned operation is handled before
general task dispatch or task-data migration, and does not call another
machine. Successful answers echo `version: 1`, `owner` and `space`, and
contain `features`, `feature`, or `capabilities`. Errors exit nonzero with
`{"version":1,"error":{"code":"…","message":"…"}}`.

| `op` | Additional fields | Result |
| --- | --- | --- |
| `capabilities` | none | `{catalog:1, featureTemplatePresent, approvalHelperPresent, nativeFreshStart:1, nativeSession:1, nativeTasks:1, webIntent:1, remoteLaunch:false}` |
| `list` | none | All records for this bare space; no foreign rows |
| `create` | `id`, optional `name`, `folder`, `settings`, `context`, `source`, `autoName` | New row: `status:"active"`, creation time, `started:false` |
| `get` | `id` | Exact existing row |
| `rename` | `id`, `name` | Manual title, trimmed, 1–80 characters; disables auto-title |
| `status` | `id`, `status` | `active` or `completed` |
| `session` | `id` and one or more of `session, kind, home, argv, terminal, tab, pane, view, model, effort, started` | Patch existing metadata; only `started:true` is accepted |

Generate a new random UUID for a new create action, keep it across a lost
reply, and **get the same ID** when the result is uncertain. Duplicate creates
fail with `already-exists`: they neither overwrite the row nor create another
one. Verify its exact scope before adoption. Do not automatically retry with a
fresh ID. Writes reread under one lock; disjoint patches do not replace one
another's fields. These are record operations, not a launch claim, a session
identity verification, or a compare-and-swap across provider generations.

The caller must resolve the intended folder on the owner, not use a
controller's cwd or home. `folder` is an absolute-path snapshot;
`settings` is a role-selection snapshot; `source` holds the optional parent
`session` and `message` reference. Pass only bounded context and metadata,
not credentials. Role settings are not effective policy; this command cannot
change policy files or approval modes, or execute launch arguments. The strict session
operation does not accept `approval`, `sandbox`, `settings`, or an identity
change. Treat saved argv/account/session metadata as input to later verified
recovery, never as authorization to launch.

### Self-title

A Feature may issue only its own automatic title through:
```sh
python3 /absolute/owner/home/.local/bin/herdr-task feature-name '{"id":"feature-id","space":"sp1","name":"A short title"}'
```
Use the actual owner helper's absolute path in a later Feature prompt.
This narrow operation checks its local terminal's Feature role, exact bare
space and Feature labels, absence of a worker task, and the durable record's
space. The approval exception likewise recognizes only the exact local
helper/path, operation and three JSON fields, with the verified request's
own Feature and space; no general catalog mutation is auto-approved. An
automatic title only applies while `autoName` is true. A first automatic
title or any manual rename clears that flag under the record lock, so a late
automatic title cannot overwrite a manual title. The same OS user and
trusted links still have their existing file/command authority: this is not a
new authentication mechanism or an agent sandbox.

## Compatibility and migration

Existing local `workspaceCall("features" | "feature-create" | "feature-get" |
"feature-update" | "feature-name", payload)` stays local and preserves the old
result shapes; existing browser and launcher commands are unchanged. Legacy
ID-only local calls are supported, while a supplied space must match. Local
creation still generates the UUID; old records lacking `started` remain
unchanged (absence of session is not proof of a never-started Feature).
Existing legacy self-title prompts with ID and name remain eligible for their
narrow permission only when the record belongs to the request's exact
space. The native legacy launch and capture remain local-only. A stage-2 native
row (identified by its immutable `creation` digest) is not eligible for the
legacy fresh-start path, even from a window on its owner. Its name and status
can still be edited via the scoped catalog; arbitrary legacy/session patches
are refused; [stage 3a](feature-session.md) supplies the separate verified session compare-and-update contract.

Historical controller-side records with qualified spaces are **misplaced**.
Legacy list replies include a separate `misplaced` summary and flag those
rows; the strict list excludes them. Get/update/name refuses those records
with an explicit error. The old creation entry refuses a qualified space
before writing a row. Do not strip the alias, silently move the record to a
peer, treat it as new, or launch it. The next UI can expose the diagnostic
and a deliberate reconciliation decision; this stage changes no such
records on disk.

The existing sync manifest includes `feature.md` as a protected role
template along with the updated `herdr-task` zipapp. Normal hashing, staged
size-limited/chunk transfer, stamp checks, source-machine and local-template
protection apply, including a helper-only machine passing its bundle onward.
No Feature record, settings policy, authentication file, or account home is
part of this addition. The catalog capability reports template and approval hook **presence only**;
`nativeFreshStart:1` advertises the stage-2 wire contract, not an effective
policy or live readiness. Preflight checks actual owner capabilities before
a fresh-start claim. Missing/old helper is unsupported, never a reason to use
the controller's local catalog. Even present files are not proof of a
compatible effective policy; `remoteLaunch:false` is intentional.

## Handoff to later stages

1. **Stage 2 – native launch and views (gated machinery):** use the versioned API and the exact
   route/owner/space/Feature tuple for lists, selections, creation, titles and
   status. Distinguish offline/stale from empty and expose misplaced rows.
   Resolve owner-side saved folder and role settings. Use the target's
   installed Feature template and absolute self-title helper. Verify the
   target's actual effective approval policy and hook capability (the synced
   hook path on a helper-only host is `~/.local/share/herdr/ask`); a missing,
   old, incompatible or unreadable policy/helper is a refusal, not a fallback
   to weaker settings. Do not weaken the existing ordinary Assistant contract.
   Bind bare labels on the owner and qualify view IDs only on the client.
   See [stage 2](feature-launch.md) for the callable operations and their remaining gates. Remote launch remains guarded until the recovery and ownership prerequisites are satisfied.
2. **Stage 3 – recovery and task ownership:** [stage 3a](feature-session.md) adds gated provider capture, verified owner/restore and native views. [Stage 3b](feature-tasks.md) adds the gated owner-machine task/news/worker contract. Use the exact identity,
   guarded delivery and machine-local `herdr.resume`/revive contract from
   SHEP-89. Do not duplicate it. Update record metadata from a verified
   owner process/session/account, reject late observations and uncertain or
   ambiguous ownership, and keep task parent/news scoped to machine, space
   and Feature. A saved row or shell with a Feature label is not a running
   Assistant. No integration checkout or fresh-session fallback is implied.
3. **Stage 4 – web:** use the service adapter and the same durable scope
   for list/open/rename/status, including stopped/offline Features, rather
   than an incidental terminal, tab or local workspace-state file. Reuse
   the verified native/owner launch/recovery and task ownership contracts;
   keep existing ordinary Assistant routes separate. Explicitly refuse
   unsupported capability or unavailable view/launch; do not imply desktop
   parity based on this catalog alone.

See [Stage 4 web lifecycle and final enabling gates](feature-web.md) for the
callable service-only web view and its remaining acceptance boundary.

The [Stage 5 integrated acceptance](feature-acceptance.md) keeps
`remoteLaunch:false` and the native/service live gate disabled. The
integrated controllers both use the later durable create-intent capability.
