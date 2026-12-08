# Native Chat responsiveness — retained-pane overlay

The regular source changes on this branch improve the editor, draft debounce and
conversation replay, and keep read-only ownership checking distinct from full
receipt reconciliation when a verified retained-presentation contract is present.
The older Git base does not ship the retained-pane native host integration.

`retained-pane-overlay.patch` preserves the exact tested code and regression-test
changes for a deployed retained-pane source snapshot. It excludes the
machine-local validation report. This patch is an alternative to the branch's
source changes when updating that particular local overlay; **do not apply it on
top of the already-updated branch**. It does not install or enable a retained-pane
host or alter the older Git base's deployment prerequisites.

Before applying it to a clean copy of the retained-pane snapshot, verify
`mods/chat/main.js` SHA256:

```
3548da7d5a2cc589c82f9bef71afd3a3a452fb5b732d05abe3d541f62cd5fff2
```

Then review and apply from the snapshot root:

```sh
patch --dry-run -p1 < /path/to/retained-pane-overlay.patch
patch -p1 < /path/to/retained-pane-overlay.patch
```

The retained-pane candidate was exercised with fictional transcript data in an
isolated native window. Background samples used the incremental receipt reader;
manual refresh and presentation reveal still performed full receipt verification.
Forty single-character deletions generated one full scripted Chat redraw rather
than forty. The editor expanded/shrank and preserved its draft on reveal. These
are synthetic sandbox observations, not production hardware-key-to-paint claims.
