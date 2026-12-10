# Independent review, saved Chat and workspace Artifacts — retained-pane overlay

The source changes on this branch port the sandbox-tested cumulative changes
onto the prior published permission-flow source at
`1f5d0c7453f4803509fccf42e0fe70da77ea44f9`. The branch preserves that
source's native switch, role-launch and local Feature lifecycle contracts;
it does not import unrelated retained-pane host integration or local helper
changes. Generated mod copies follow the branch's canonical modules.

The adjacent patch is instead the **exact cumulative retained-pane overlay**
for the locally installed permission-flow baseline. It includes the independent
review, terminal-name validation, view-only saved Feature/session Chat, and
workspace Artifacts changes, including the candidate's retained-pane-specific
tests and copies. It excludes generated web bundles, machine-local templates
and runtime data. It is an alternative to the branch's source changes, not a
patch to apply on top of this branch.

Verify `mods/chat/main.js` SHA256 on a clean copy of the intended retained-pane
permission-flow baseline:

```
35a27070d2248ec6cbc12fa353c7eb152650f8e852824039eb3ac8d069240c8b
```

The adjacent patch SHA256 is:

```
a1f10680f1a42f0f96de9fdc991453bb796db7c752b3e5d07a915c761023afb7
```

From the verified snapshot root:

```sh
git apply --check /path/to/retained-pane-overlay.patch
git apply /path/to/retained-pane-overlay.patch
```

Run the focused tests for approval policy, independent reviewer lifecycle,
terminal names, saved histories and workspace Artifacts. Verify shared copies
and rebuild web assets from the resulting source. Independent review is
restricted to supported evidence and cannot run the reviewed operation.
Advice remains informational. Viewing saved history is not resuming its
agent. Artifact scope is exact space plus machine, not project folder.

## Distinct sandbox evidence

The exact retained-pane candidate passed 231 focused JS/TS tests, 20 separate
isolated task-Chat tests, and 91 focused Python tests for the workspace-history
changes; web build, TypeScript and all 753 shared-copy checks passed. Prior
permission verification was retained in that cumulative candidate. The
published-source port was separately checked with 171 focused JS/TS tests
in isolated test files, 215 focused Python tests, TypeScript, the web build,
and 741 shared-copy checks. An initial combined Bun run was 148/149 because a
folder-trust fixture shares mocked modules with other suites; it passed in
its own suite (47/47) and as a standalone base-source check.

These are isolated source and synthetic process observations, not guarantees
about real providers or live approvals. The published port is not the exact
retained-pane runtime deployment.
