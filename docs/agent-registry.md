# Agent profiles and adapters

Open **Agents** in the bottom-left sidebar (between Settings and Shepherdr)
or the web sidebar footer. This is the machine-local catalog. The desktop
manager can select a connected owner machine. **Shepherdr → Agents** and
**Space settings → Agents** choose profiles for each managed role. The top-left
`+` menu uses the same profile catalog.

## one profile, one selection

A profile combines a stable ID, display name, explicit provider adapter,
executable, optional configuration home, literal arguments and enabled state.
There is no separate installation or account form. Copy prepares a new draft
with a new ID; change the executable, home or arguments before saving. The
catalog rejects duplicate canonical definitions and names. Verify does not
start a working agent. Remove retires a profile ID and does not delete the
executable, account home, credentials or conversation files. Built-ins may be
disabled but not removed. Copy/Import/Export are available in the manager
(native JSON export goes to the clipboard, web export also offers a file).

Example native profile (the absolute folder must exist and be signed in
separately through the provider):

```json
{
  "id": "codex-work",
  "name": "Codex Work",
  "adapter": "codex-native",
  "executable": "codex",
  "home": "/path/to/codex-work",
  "args": [],
  "enabled": true
}
```

Native adapters do not accept arbitrary extra arguments: use the role model,
reasoning and permission settings instead. Multiple distinct executable paths
can use the same account home; distinct homes can share one executable.

| Adapter | Availability in this slice |
| --- | --- |
| Codex (native) | Existing managed Chat, account, review, permissions and recovery paths |
| Claude Code (native) | Existing managed Chat, account, hook and recovery paths |
| ACP (generic) | Save a profile; Verify may negotiate protocol metadata in offline isolation. Managed runtime launch is not yet available. |
| Terminal | Literal executable and argument vector; no managed question, account or review claims |

Generic terminal profiles need no home. ACP profiles can record an existing
home but this does not prove a provider-specific binding. Example:

```json
{
  "id": "goose-local",
  "name": "Goose Local",
  "adapter": "acp",
  "executable": "goose",
  "home": "/path/to/goose-config",
  "args": ["acp"],
  "enabled": true
}
```

ACP is one adapter, not the maximum native feature set. Profile feature requests
are metadata; the actual implemented and negotiated provider capabilities remain
authoritative. No JSON flag grants native Auto-review or changes permissions.
Verify of ACP runs only the exact standard ACP metadata invocation in a private
offline environment where supported. An ACP handshake does not establish that a
real managed session, questions or permission routing work. See
[ACP question pilot](acp-question-pilot.md).

A proprietary agent can use the Terminal adapter immediately (home null) or a
verified compatible adapter once supported. Native and web + resolve the
selected profile from the workspace owner; unavailable profiles do not launch.
Do not put credentials into exported JSON or arguments.

## Legacy compatibility and approval capability

The v3 *public* profile API bridges the existing owner-local
`~/.config/herdr-app/data/agent-profiles.json` version 2 representation. It
preserves legacy native profile IDs and exact installation bindings internally,
and projects previous custom launcher manifests without rewriting their source
files on read. New role choices reference a stable profile ID. An earlier role
that specified an installation retains its exact historical constraint; if it
changes, explicitly select the profile again. A running process retains its
original launch identity, home and executable. No automatic cross-account or
cross-executable resume. Old linked owners can still supply their v2 catalog.

**Native Auto-review** remains separate from Independent review and execution
Permissions. Verified native Codex metadata must advertise native review;
Claude and generic adapters do not infer that capability. A general or space
native intent for an unsupported registered launch checks saved rules and
returns unmatched requests to the person. Changing a setting does not change
a running agent. Existing pre-registry compatibility behavior is retained.
See [approval modes](approvals.md).

Managed history and recovery continue to require exact native session evidence.
Closed Codex and Claude recordings open read-only with Find. Disabled accounts
can retain indexed history; removed accounts may no longer be indexed, but logs
remain on disk. Recovery without proof fails visibly.
