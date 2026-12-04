# Working on Yurherdr

## Fork context

This is Yurherdr, maintained in the unchanged `yurtools/shepherdr` repository and derived from Shepherdr 3.1.35.
The user explicitly prohibited renaming the GitHub repository for now. Preserve internal
`shepherdr` identifiers and data paths. Order public feature descriptions by importance,
not chronology. Use [docs/publishing.md](docs/publishing.md) for the App Gallery; do not
misrepresent it as a Herdr TUI plugin. Read [CONTRIBUTING.md](CONTRIBUTING.md)
and [docs/fork-plan.md](docs/fork-plan.md) for its branch workflow, current status
and acceptance requirements. Keep planned features distinct from implemented behavior
in the README and docs. Preserve upstream attribution and version history.

How to run, build and lay out the code: [docs/develop.md](docs/develop.md).

## Tests

- Run the smallest set of checks relevant to the changed behavior and affected components. Broaden the run only
  when the affected scope, a failure or an unresolved concern justifies it. Reuse passing results while the code,
  dependencies and configuration they cover remain unchanged; repeat checks only when that evidence is invalidated.
- Quick checks are fine here (seconds): `bin/sync-shared --check`, `python3 -m unittest discover -s test` and the
  `node --check` loop in [docs/develop.md](docs/develop.md). The installer tests use throwaway roots only.
- Shell checks: plain `bash -n` is the real one. Dash (`sh -n` here) misses bash-only parse errors that macOS's bash 3.2
  hits, so run `bash -n` on affected scripts. Check all scripts when shell tooling changes justify that scope.
- Installer tests run from `test/`: `cd test && python3 -m unittest test_install`. To run an older installer copy for a
  before-check, export `SHEPHERDR_HANDED_OVER=1` (else it hands over to the source's `bin/shepherdr`), and use a full
  `git archive` of the tree, since `herdr_task` lives beside `bin/`.
- Run full Python installer discovery after the web build finishes: it copies `web/dist`, and Vite replaces
  that directory during builds, so running both at once can break the copy.
- When moving Tasks.watch/close or adjacent source methods, preserve real-loop extraction in `test/fixtures/bounded-waits.mjs`; assert watch/lane disposal as well as falsey watch events.
- For helper sync regression tests, `test/test_machine_sync.py` enforces the serialized stdin ceiling and executes
  the actual `INSTALL` script in isolated scratch homes; build web first to include the real viewer fixture.
- If sandbox-injected `.agents`/`.codex`/`.aws` entries break installer source copies, test a clean `git archive`
  of the tested commit without `node_modules`; do not copy injected entries or weaken home guards.
- For full installer discovery in a clean `git archive`, initialize and populate a disposable Git index in the
  scratch tree (the fresh-clone fixture uses `git ls-files`); copy completed `web/dist`, not `node_modules` or injected entries.
- herdr-browser's library check: `test/test_herdr_browser_libs.py` fakes ldd and agent-browser; a real missing-library
  Chrome needs gcc, linking a library built with `-Wl,-soname` and then deleted.
- herdr-browser's AppArmor case: test with `HERDR_BROWSER_USERNS_SYSCTL` and `HERDR_BROWSER_APPARMOR_D` stand-ins; a real
  refusal: `sudo sysctl user.max_user_namespaces=0`, then restore the old value.
- Read-only sandbox check: `chmod 555` a scratch dir, run herdr-task with `HERDR_TASK_STORE=<dir>`; a read must not
  need the lock file to be writable.
- Approval helper list adds inherited display metadata; use a locked raw `rules.json` read for full ID/content
  equality and compare list rows only by policy fields.
- Never run herdr-app or herdr-task with a changed `HOME` or `HERDR_APP_HOME`, never start a second herdr-app window,
  and never install into the real `~/.config/herdr-app` for a try: use `./install.sh --root <scratch>`. A window or
  scheduler on another home can overwrite every machine's spaces.
- `herdr-app check <mod folder>` runs a mod's `init()` for real: never for `shepherdr-settings` (its init pushes
  settings to other machines).
- `workspace-approvals` runs the rule-list helper from `init()`, which can prune live rules. Native checks need a
  scratch form with `load()` overridden and an `approvalCall` stub that throws.
- For approvals refresh native proof, use `test/fixtures/approval-refresh-native.js` in scratch with manager props
  and approval/progress/keyholder stubs; `check --print-spec` only. Never run live approvals init: grant setup
  can still maintain policy.
- Window-mod methods (e.g. chat's `refocus()`) can be tested by extracting the method text from `mods/chat/main.js`
  and running it in node with stubs (see `test/test_chat_refocus.py`).
- For native Chat/Terminal proof, focus the verified target terminal, use `herdr-app do pane-chat.toggle`, and
  re-resolve pane IDs after each switch.
- `herdr-app ls` exposes pane IDs at `spaces[].tabs[].terminals[].pane`; route to a recorded owner's pane
  explicitly instead of relying on whichever pane currently has focus.
- `herdr-app ls` lists terminal panes only and omits `TabInfo.named`; use native `spaces()`/`panes()` (including
  `tab.panes`) to verify single-artifact tabs, and verify the installed `artifact.js` identity before repairing names.
- For missing linked spaces, compare redacted `herdr-app ls` and machine-scoped `doc.get` counts; failed
  `workspace.role.starts` receipts and finished shell records distinguish Assistant-start cleanup from discovery.
  Never confirm a disposable first-tab close: last-tab close deletes its space.
- For linked Assistant failures, compare the target's redacted `machines.stats.agents` and `workspace.role.starts`
  in app `shared.json` with `command -v` and profile metadata through the existing hc link; a missing named
  account is not a missing CLI.
- After reboot, a kept Feature terminal can retain `state=live` and its role/chat labels while its foreground is Bash;
  inspect bounded core metadata and the saved Feature session before treating it as an available Assistant.
- For a restored native Feature test, `herdr-app do tab.select --id <verified-tab>` selects its space and tab directly,
  avoiding activation of the space's unrelated selected tab.
- Mark up (`mods/artifacts/markup.js`) imports must be listed in `MARKUP_HELPERS` in `mods/artifacts/bin/herdr-artifact`
  so each published artifact carries them; `test_every_installed_import_resolves` checks the imports.
- Header layout checks: the web app keeps its pinned-lists and sidebar state across page loads, so a stub page can
  start with leftovers; set localStorage then reload, or use a new port. Never `pkill -f` a stub: it matches your own
  shell.
- Ordinary code tasks build the affected components and run targeted unit tests against accepted prerequisites.
  Reuse valid results for unchanged inputs. Documentation-only changes need document checks without runtime builds.
- GitHub reports the required Check status on pull requests and pushes to main (`.github/workflows/check.yml`).
  Automatic runs select targeted checks; they do not certify the full suite. At a feature push/PR checkpoint,
  offer existing targeted evidence, `full-unit` (full build and automated tests), or `extended` (also all syntax,
  shared-copy and configuration checks). Record the choice, tested head/base, dependency identities and result.
  Do not repeat the question or checks for unchanged tested inputs.
- `.github/check_scope.py` selects changed scope; `.github/targeted_checks.py` builds changed components and runs
  identifiable related tests. Missing scope/evidence requires a focused follow-up, never an implicit full run.
  If a Check is missing, inspect the exact head's check runs and trigger configuration. Dispatch only the chosen
  level: `gh workflow run check.yml --ref <branch> -f verification=<level> -f base=<comparison-branch>`.
  Merging still waits for required checks. A failed log is `gh run view <run> --log-failed`.
- Add or update tests when changed behavior or regression risk is not adequately covered by existing tests.
  The installer's in `test/test_install.py`, the repo's rules in
  `test/test_repo.py`, herdr-task's in `test/test_herdr_task.py`. herdr-task's can use a real throwaway git repo
  (tempfile) for git logic and mock only hc and gh.
- For the opt-in real Linux task-owned systemd scope test, use a working user systemd manager and run
  `SHEP_TEST_SYSTEMD_SCOPE=1 PYTHONPATH=test python3 -m unittest test_task_usage.RealTree.test_real_systemd_scope`
  with `home_guard` enabled.

## Trying a change

- A fresh worktree: `bun install && bun web/build-plugins.ts` before `bunx tsc` or a build (else missing types and
  `web/generated`).
- A branch's web app on the machine that serves it: build it (`bun run build`), then send `bin/shepherdr`'s
  `pack(<worktree>)` to `INSTALL_THERE` over `hc exec --on <machine> --stdin` (what `cmd_web_install_on` does from
  the installed copy). Browser pages can't use the local service on 127.0.0.1.
- `herdr-browser screenshot` takes an absolute path (a relative one lands in the repo). Headless agent-browser has no
  hover: restart its session with
  `--args "--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4"`.
- Claude Code may log an agent's message only as a thinking block: replay a real log through `core/chat-log.js`
  before blaming the reader.
- Codex 0.172.0 paginated revert creates rollouts with logical thread and physical generation UUIDs and exact
  parent byte/ordinal prefixes. Use the logical thread ID for resume and never concatenate discarded tails.
- Real Codex Advice verification must cover marked `response_item/message/user` records as well as legacy
  `event_msg/user_message` fixtures. A completed provider turn alone does not prove that the installed
  Advice reader attached its reply to the original card.
  A bounded transcript tail can omit `task_started`; bind native user and assistant turn IDs to `task_complete`.
  Verify attachment with an exact scratch attempt's observer result and `core/asks.js` `permissionAdvice`,
  without creating a live permission request.
- A branch's web app with live data, the installed one untouched: `vite preview` of its build behind
  `tailscale serve --set-path`, proxying `/api` (changeOrigin, origin header) to the serving machine's `/shepherdr`
  (`shepherdr web status` says which). Put the Mac mini back on the release the same way from
  `~/.local/share/shepherdr`.
- A test space's Assistant without the window: `hc run` it with the chat slot labels from the newest
  `data/backups/*/sidebar.json` (`coordinator.slots`), as `service/actions.ts` does; answer the folder-trust prompt
  with `hc keys <t> down enter`.
- Check the existing local service (`shepherdr web status`) before planning activation or UI proof; the dev VM can
  have one running. For isolated web-dialog screenshots, serve `web/dist` with a tiny Bun stub answering only the APIs
  it needs, never a second full service: upgrade `/api/ws` and send
  `{type:'snapshot',snapshot:{places,machines,tasks,...}}`; 404 other `/api`. A later pushed `chat` event (setTimeout) makes
  replies arrive while scrolled up (the Latest pill's count). Run the stub in the background, or it dies with the shell call. Each
  place in the snapshot needs a `chat` field (else a blank crash); open a viewer with `?artifact=<id>`, a task with
  `?task=<id>`. Answer the client's `watch` message with `{type:'chat',chat}` per key; `sections: []` lists places
  under their machine in the sidebar. A stub chat message can carry any Message field (brief, activity, news) to
  screenshot quiet rows without a real log.
- Two throwaway cores on one VM: `herdr-task --on <it>` installs its bundle into the real `~/.local/bin/herdr-task` unless
  `$HERDR_TASK_STORE/.remote/<machine>` already says `source`; write that first.
- A cross-machine send without ssh: two throwaway cores (`HC_SESSION=a`/`b`, clean `env -i`) and
  `hc machine add --via 'sh -c' --name vmb --session b` on a; the wrap only shows with a real agent (e.g.
  `claude --model haiku`) as the target.
- Web dictation on the dev VM: agent-browser's fake-mic flags don't apply; override
  `navigator.mediaDevices.getUserMedia` with an oscillator `MediaStreamDestination` via eval.
- Headless clipboard checks: agent-browser's `clipboard read` is blocked; focus a textarea and `press Control+v` to
  read what was copied. Phone long-press: CDP `Emulation.setTouchEmulationEnabled` + `Input.dispatchTouchEvent`.
- For native Chat clipboard proof, verify the OS reader is installed (`wl-paste` on Wayland, `xclip` on X11);
  byte-backed clipboard fixtures do not prove real OS paste gestures or native previews.
- Another machine in herdr-task tests: run herdr-task as a subprocess with `HERDR_TASK_STORE=<tmp>` and a fake hc first on
  PATH (see AutomationFromAnotherMachine).
- Python tests: each `test/test_*.py` imports `home_guard` first (a throwaway HOME for the run; touching the real home
  fails the test). Run them with `discover -s test` or from `test/`; one class from `test/` with
  `cd test && python3 -m unittest test_herdr_task.ClassName` (from the repo root the module import fails).
- If full Python discovery prints `OK` but its tool session exits 143, run the suite through
  `subprocess.run(..., start_new_session=True)` and record its actual return code; `OK` alone does not verify a clean exit.
- If the tool session ends before long guarded Python discovery completes, use a detached `setsid` wrapper with
  `subprocess.run(..., start_new_session=True)` and a scratch exit-code file; keep `home_guard` enabled.
- If spawn-heavy Bun tests time out or the tool session exits 143, rerun the guarded root suite in a detached
  subprocess with `start_new_session=True` and record its actual exit code, as for Python.
- If a restricted Codex sandbox blocks isolated loopback or Unix socket test fixtures, request access for the
  guarded rerun; keep `home_guard` enabled rather than weakening fixture isolation.
- herdr-task tests that need a real task list on disk plus a faked `begin()`: reuse Scheduled's setUp/run_cmd/tick_at as class
  attributes (see DoubleStart) instead of subclassing, which reruns Scheduled's tests.
- Before-checks against main: `git archive origin/main | tar -x -C <scratch>`, copy the branch's new tests in, run there
  (installer: `SHEPHERDR_HANDED_OVER=1`; a git worktree of main fails, it's checked out in ~/dev/shepherdr). Patch new names
  with `mock.patch.object(..., create=True)` so the same test runs on both.
- Tests that run accept or merge with the real `finish()` must stub `github.live_agents` and `live_helpers` (hc is
  refused under test).
- Bun.spawn ignores a PATH changed inside a test: point the service at fakes with `SHEPHERDR_HERDR_APP` / `SHEPHERDR_HC`.
- `bun test` from service/ alone skips bunfig's preload (2 false failures): run `bun test service core web` from the repo root.
- When `workspace-store.js` imports copied `./core` helpers, test the regenerated mod copy rather than `lib/workspace-store.js`; `lib/` has no `core/` folder.
- Window-mod methods that need `cx.spawn`'s result in a bun test: give the stub cx a spawn that keeps the promise (see the
  #1010 tests in service/spaces-sidebar.test.ts). ShepherdrSettings menus go through `mods/shepherdr-settings/over.js`.
- Window-mod render tests: `bun test` in service/ with `mock.module` for gpui-kit/gpui-base and herdr via
  service/fake-herdr.ts (bun's mocks are per process, so every herdr stand-in needs every name); see
  service/spaces-sidebar.test.ts.
- Native render fixtures that import tabs-tasks should run in a separate Bun process: dirs/local/bridge cache fake
  paths across test suites under the CI-pinned Bun version (see service/feature-titles.test.ts).
- If the preloaded root Bun suite fails only in the `lib/local.js` and `lib/bridge.js` fixtures, run
  `service/local.test.ts` alone and `bun test --isolate service core web`. Record the original and isolated results;
  do not change accepted source merely to hide fixture interference.
- For the mocked `service/approval-delivery.test.ts` fixture only, use a disposable test HOME and point
  `SHEPHERDR_HOME`, `SHEPHERDR_DATA`, `HERDR_TASK_SETTINGS` and `HERDR_APP_HOME` at scratch paths; use
  `bun test --isolate service core web` for cross-file mock interference. Never change HOME for live Herdr commands.
- Retained native `InputState.new()` cannot run during render; allocate it in init, load or event callbacks.
  A scratch loaded-state `herdr-app check --print-spec` exercises eager materialization, not pixels.
- For safe native permission strip checks, use `test/fixtures/chat-permission-native.js` in a scratch mod
  with its mod-local imports and `core/asks.js`. It materializes inert callbacks without loading Chat
  or a policy helper; it does not exercise actual pointer events.
- Native `herdr.exec` uses milliseconds (installed `herdr.d.ts`); `service/model.ts` takes helper seconds and
  converts its RPC margin to milliseconds. Run `bun test test/native/reboot-ui.test.ts` for inert native reboot transport proof.
- Reboot controls proof: use `test/fixtures/reboot-ui-web.ts` against built `web/dist` with fake owners; for native
  proof copy spaces-chat into scratch, use `reboot-ui-native.js` as main.js and generate `fixture-view.js` with
  `reboot-ui-native-view.ts` before `herdr-app check --print-spec` (inert materialization, not live stopping or pixels).
- For the permission browser fixture, poll its loopback `/fixture/state` JSON and confirm the WebSocket
  connection count on reconnect; an async `waitForFunction` predicate alone did not reliably establish the transition.
- For isolated Chat Refresh proof, `test/fixtures/chat-refresh-web.ts` serves built `web/dist` through real
  Chats, Live, Compat, FIND and LOG against a synthetic Claude registry; only the read-only refresh action is accepted.
- Task helper status: `test/fixtures/task-helper-web.ts` serves built `web/dist` through inert Model/Compat;
  `test/test_task_helper_status.py` and `service/task-helper-status.test.ts` share synthetic cases. Native terminal
  summaries can omit foreground; program/status can be retained reports.
- For native task timeline proof, copy `mods/chat` into scratch, rename `main.js` to `chat.js`, copy
  `test/fixtures/chat-task-timeline-native.js` as `main.js` and run `herdr-app check --print-spec`; it
  materializes synthetic history/news, not pixels or live events.
- For editable Document timing proof, copy `mods/workspace-document` to scratch, rename `main.js` to `document.js`,
  use `test/fixtures/document-preparation-native.js` as `main.js` with a synthetic `config.js`, then
  `herdr-app check --print-spec` only; never run live Document.init or claim paint proof.
- For Chat footer proof, copy `mods/chat` into scratch, rename its `main.js` to `chat.js`, copy
  `test/fixtures/chat-footer-native.js` as `main.js`, and run `herdr-app check --print-spec`.
  Count labels and clocks from the materialized description, not as evidence of native pixels or pointer events.
- Check `herdr-app status` before deciding native UI proof is unavailable; `herdr-app shot <absolute path>` captures an
  existing window. Never start another window for a test. No ImageMagick here: crop proof screenshots with python3 PIL.
  Stop a background stub with `kill $(lsof -t -i:<port>)`, never
  `pkill -f` on its path (it matches the calling shell).
- Autopilot wake replay: print `herdr_task.autopilot.message()` (patch `heartbeat_of`/`direction_of`), then
  `claude -p --append-system-prompt templates/assistant.md` in a scratch repo with fake herdr-task/hc on PATH.
- Web stub: a place's `chat` is its chat key string (the chat object goes only in the watch reply). Headless screenshots
  never show native `title=` tooltips: check with `document.querySelectorAll('[title]')`.
- Scratch web proof on Linux: detach the stub with `setsid -f`, await each fixture update and confirm the expected
  DOM text before screenshots; a disconnected page can retain stale content.
- `herdr-artifact preview` with a branch's viewer: copy mods/artifacts into a scratch folder with `web/dist/artifact-viewer.html`
  beside it as viewer.html, and run that copy with `HOME=<scratch>` so it uses a throwaway store.
- Viewer CSS: `web/src/styles.css` must list `./screens` (`@source`) or the artifact viewer build drops `Recipe.tsx`
  classes such as `@lg:`.
- Before/after web screenshots: build main's version of the changed files into a scratch dist (`git checkout main --
  <files>`, `bun run build`, copy `web/dist`, `git checkout HEAD -- web`) and run one stub per dist on different ports.
- Real Codex in a throwaway hc session: `env -i HOME PATH TERM HC_SESSION=x CODEX_HOME=<scratch with auth.json symlinked> hc run --bg ...`;
  herdr-task's own code refuses hc under a changed HC_SESSION, so feed it saved `hc ls`/`hc get` JSON instead.
- Crash recovery for real: a throwaway core, `HC_SESSION=<name> hc ...` with `HC_TERMINAL_SOCKET` and Claude's
  `CLAUDE_*` env unset (`CLAUDE_CODE_CHILD_SESSION` turns off transcripts).
- Service code against a throwaway core (`HC_SESSION=x`): Hub ignores `HC_SESSION`, so pass `new Hub(<wrapper script
  that exports HC_SESSION and execs hc>)` and set `SHEPHERDR_HC` to it; start that core from `env -i` or its agents
  inherit `CLAUDE_CODE_CHILD_SESSION` (no transcripts).
- A real `herdr-task switch` test without touching people's tasks: a fake hc on PATH exporting `HC_SESSION=<name>`,
  `HERDR_TASK_STORE=<tmp>`, a scratch git repo with `add --here` and `start --space <any>`; answer the trust prompt with
  `hc keys <t> down enter`. Claude refuses a plain sleep, so give the brief a busy step.
- Web stub: localStorage `shepherdr.lists` = `{pinned:true,chips:[],at:null}` opens `?task=<id>` in the middle column
  (same width as the Assistant's) instead of the side.

## Other machines

- `herdr-task --on <machine>` copies its bundle there, and a hub (the Mac mini) copies it on: running a branch's
  herdr-task against other machines spreads that branch fleet-wide until the next update. Prefer local tests.
- herdr-task's scheduler re-execs itself within 15 s when its code changes. Its live code is either the zipapp
  `mods/tasks/bin/herdr-task` or the `herdr_task/` folder beside it (`zipfile.is_zipfile` says which).
- Reach map tests: `test/test_reach.py` puts logging fake ssh/tailscale/hc on PATH and runs the real probe; reuse it for
  anything that might contact other hosts.

## Add-ons

- New web screens must be listed in `lib/features.json`; installed service relative runtime imports need explicit `.ts`/`.js` extensions (`test_service_unit_and_files` checks installed imports).
- `test_no_hover_tooltips` in `test/test_repo.py` enforces the existing no-hover-popup convention:
  no native `.tooltip()` or web `title=` hover tooltips. Retain accessible labels for icon-only controls.
- `lib/addons.json` lists every mod by add-on; a new mod goes in one (the tests check). Shared modules have one
  source in `lib/`: edit it, run `bin/sync-shared`. The add-ons' switches and how they work: [docs/addons.md](docs/addons.md).
- Mod names, the layout's node ids and `keys.json` contexts are what people's state and keys hang on: change them
  with care and say so in your done summary.

## README

- `README.md` is the project's landing page, and its design is the human's. Never change its design, layout, structure,
  hero or length, in a release or any other task, without the human's explicit yes.
- Only fix facts that became false, in place, in the same voice. Detailed docs go in `docs/`, not the README.
- "The previous README" means the one on main just before (`git log main -- README.md`), never a tag's.

## Releases

- Never cut a new release (version bump, tag, GitHub release, publish) without asking the human first and getting a
  yes.
- Version bumps are patch only (2.0.0 → 2.0.1) unless the human explicitly asks for a minor or major one.
