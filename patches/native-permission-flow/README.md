# Permission activity, delegation and Advice — retained-pane overlay

The source changes on this branch implement permission-activity presentation,
explicit delegation and conservative review/Advice lifecycle handling for the
published source base. That base does not contain all locally deployed
retained-pane changes. The patch alongside this README preserves the exact
source and test changes for the separately installed retained-pane overlay;
it excludes the machine-local validation report and generated web bundles.
It is an alternative to the branch's source changes, not a patch to apply on
top of this branch.

Verify `mods/chat/main.js` SHA256 on a clean copy of the intended deployed
retained-pane baseline before reviewing and applying the patch:

```
0086fa8cb5051ff7dd0c6f59b71d7b04b6aeb42144b9a074e2c3cfa8354d4588
```

From the verified snapshot root:

```sh
patch --dry-run -p1 < /path/to/retained-pane-overlay.patch
patch -p1 < /path/to/retained-pane-overlay.patch
```

Run the affected policy, dispatch, Advice, native card and web tests. Rebuild
web assets from the resulting source. No new decision authority is granted by
these presentation and lifecycle fixes: deciding yourself exposes the guarded
controls without cancelling review; the first valid decision wins. Unknown or
stale review authority must remain visible and cannot authorize an operation.

The retained-pane candidate was tested in isolated native and desktop/mobile
web sessions with fictional requests, inert provider processes, and no real
operation execution. Native verification observed the compact activity,
manual reveal, expiry and exact-bound synthetic receipt. Browser verification
observed compact and fallback activity, Advice and draft retention, with no
answer requests. These findings are sandbox observations, not guarantees about
real-model decisions or live provider behavior.
