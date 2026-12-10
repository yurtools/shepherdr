# Agent installations and accounts

Open **Settings → Agents** to manage the machine-local catalog and pick accounts
for the Assistant, Feature Assistant, Worker, Reviewer and backup roles. The
catalog separates three things:

- **Provider:** a supported managed adapter (Codex or Claude Code).
- **Installation:** a stable ID and display name for an executable; multiple
  installations of a provider can exist.
- **Account:** a stable ID, installation and existing provider configuration home.
  Several accounts can use the same executable.

## Setup

1. Use the built-in installation, or add an installation with an absolute path
   ending in the supported command name (`codex` or `claude`). Other launchers
   remain terminal-only under **+ → Manage…**.
2. Select **Probe metadata** (native) or **Verify** (web). This checks local
   version/capability metadata in a private temporary home. It does not send a
   task or sign in. A custom installation must pass verification for managed use.
3. Add an account using its existing absolute configuration directory. Sign in
   separately through the provider CLI for that directory; Herdr does not collect,
   copy or manage credentials.
4. Choose the account in a role's model menu, at Everywhere or the desired
   space. The space's explicit selection overrides the inherited choice.

The catalog is stored in `~/.config/herdr-app/data/agent-profiles.json` (version
2, with existing named Codex IDs retained). The role setting stores stable
provider, installation and account IDs, not credentials or account paths.
Linked spaces resolve on their owner; web catalog editing is local to the
serving owner. Native settings can manage a connected owner when available.

Editing and disabling entries are non-destructive. Neither action starts or
stops a session or deletes an account home. An unavailable explicit selection
blocks affected new launches instead of silently using another login.
Existing unmarked default launches retain their previous compatibility behavior.

## Approval capabilities

**Native Auto-review** is distinct from **Independent review** and execution
**Permissions**. It is offered for installations with verified native review
capability. Codex verification checks its own generated approval schema for
`auto_review`; a version string alone is insufficient. Claude Code currently
has no verified native review adapter. A general/space default can express
native review intent across mixed providers: unsupported registered installations
apply matching saved rules, then ask the person for unmatched requests. The
effective choice is shown per role. Native review is enabled at launch, not by
changing settings on an already-running provider.

Independent review continues to use the original space's configured Reviewer
with its isolated review policy, not the owning Assistant's running process.
See [approval modes](approvals.md).

## Compatibility and recovery

Registered starts bind the executable and provider configuration home explicitly
(`CODEX_HOME` or `CLAUDE_CONFIG_DIR`). Managed history and recovery require the
original account and session evidence; they do not resume into another account.
A missing or changed binding fails visibly. Old automatic shell-paste recovery
of a marked launch, and new registered linked Feature launches that cannot
verify their binding end-to-end, are refused before dispatch. Legacy supported
linked Feature paths remain unchanged. The Sessions view indexes local Codex and Claude recordings from exact account
homes, including disabled entries whose logs remain available. Closed recordings
open as view-only Chat with Find, without running the provider. Some live account proofs require Linux
process metadata. Unsupported or unverifiable paths remain terminal/manual
rather than silently guessing. This change does not migrate existing processes
or authenticate provider accounts.
