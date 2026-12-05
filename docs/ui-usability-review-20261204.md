# Native UI usability review and repair

## Current outcome

The user accepted typing/usability on the installed Cycle 18 revision. Stopped
the tuning loop at that point. The user-added Assistant and permission follow-up
is also implemented. All code was merged to main in [PR #107](https://github.com/yurtools/shepherdr/pull/107),
commit `d11bcc417e8f880337a41e653015ab9805864697`, and installed locally.
Final verification is recorded at the end. Native app/core binaries are unchanged.

Retained fixes: scheduler handoff for merge/accept; verified append replay;
bounded native preparation scheduling; callback-local inventory snapshots;
correct obsolete virtual-list row counts; deferred bounded height publication;
one guarded retry for explicit unavailable metadata reads; Assistant hide/restore guards;
and immediate permission-editor feedback. The
input-child isolation, larger cold replay chunks and parallel switch reads
were unsuccessful trials and were reverted. Cycle 19 was never installed.

Remaining limits: Chat/Terminal still uses the host's split/render/retire flow;
physical switch latency varies. Persistent core failures remain visible and
unknown mutation receipts remain unresolved. Idle CPU remains elevated; a lower
warm sample after batching does not establish complete CPU remediation. User
acceptance concerns common interaction, not a claim that all host limits are
fixed. Native follow-up proposals appear below for review only.

## Assignment and baseline

Review the recent responsiveness changes and their interaction with Herdr App,
repair verified regressions, and exercise the native application in the existing
`yurherdr` space. Preserve running agents, owner identities, approval authority,
drafts, and durable unresolved-operation receipts. No release or fleet install.

Source baseline: `c00940c69af2b313db5c2c11a892f6470d35cd99`, initially clean.
Working branch: `fix/ui-usability-20261204`. Installed Herdr App: 0.1.20;
local herdr-core: 0.1.23. Review focuses on admission changes since SHEP-99,
native Chat refresh/preparation/switching, Tasks snapshots/presentation, and
machine-link refresh. Trace unchanged host contracts where necessary.

## Acceptance and iteration procedure

Before each cycle, record its issues, targets and checks. Review the actual
implementation and callers, add focused regression coverage, make the smallest
coherent fix, and validate in the installed QuickJS interpreter as well as the
appropriate guarded unit tests. Launch/restart only the normal UI; keep core
and agents alive. Test Chat/Terminal round trips, opening, transcript progress,
retained input/scroll, task list refresh, and repeated idle refreshes.

Desired common-user behavior: readable Chat without repeated opening flashes;
messages follow recorded transcript progress promptly; no persistent spurious
read errors; responsive input and switching; healthy scheduler contention does
not immediately reject manual completion. Real source/owner uncertainty must
remain visible and must never authorize a repeated unknown dispatch.

Continue while material usability defects remain. Stop when common-user checks
are acceptable, or after five consecutive cycles without measured improvement.
Synthetic timing and native description checks do not prove native pixels or
provider latency. Record those limits explicitly.

Scratch fixtures, logs and screenshots: private task directory on the second
SSD, `/Library/temp/shepherdr/ui-usability-20261204/`; use it for TMPDIR/TEMP/TMP.
Retain compact conclusions here, not indefinite source/build copies.

## Cycle 1 — scheduler contention and manual completion

Issues and evidence:

- `admission.TASK_HANDOFF` covers add/start only. `cmd_merge` has no wait;
  `cmd_accept` has a five-second execution-lock wait without the scheduler
  handoff gate. A healthy active scheduler can therefore reject completion.
- Live read-only journal observations show normally settled task-tick and
  scheduler-pass claims, including roughly 5–25 second durations. This is
  evidence of contention, not proof of a permanently orphaned claim.

Target: extend the existing exact scheduler handoff to merge/accept; preserve
hold/epoch/owner checks, dispatch uncertainty, real task validation and the
20-second bound. Regression checks must cover real command entry points and
live competing processes without touching the person's tasks.

Baseline application: no local UI was running; launched one normal-home window
while preserving core. Baseline status reported no host errors. The first
diagnostic screenshot immediately after a toggle still showed Terminal;
later screenshots showed Chat opening. Measure asynchronous completion rather
than interpreting command admission as view completion.

Implemented: add merge/accept to the existing handoff set, without changing
claim settlement or task decisions. A new real-process/parser regression stops
at the first task-store access, proving admission order without performing a
completion. Copied to a pristine baseline, it fails for both commands with the
reported BUSY refusal; it passes with the change. Existing admission regression
suite also passes (see compact final verification below).

## Cycle 2 — bounded Chat append reconstruction

Issues: native `Chat.rebuild` reconstructs all retained records for each appended
message and yields every eight records. This duplicates already accepted source
work and scales every update with history length. The service already uses the
canonical `Conversation.fork()` to preserve published data while feeding a
verified new suffix.

Target: reuse that existing immutable append transaction for native Chat.
Rewrites, dropped prefixes, earlier history and cold opens must still replay;
append publication must retain the existing byte/owner checks. Verify exact
result equality, unchanged published prefixes, reset/close cancellation, and
reduced record visits/yields. Then measure native opening/refresh separately.

Result: the new regression fails on the baseline with 200 reconstruction yields
for a 1,600-record prefix plus one appended record, and passes with zero yields.
Installed QuickJS inert extraction (awaits replaced by a counting stub) measured
28 ms synchronous reconstruction before and 1 ms after; old messages remained
immutable. This is interpreter work, not native paint latency. The focused Chat
suite passed 57 tests. Shared transcript transaction/receipt checks passed after
rerunning two subprocess-pipe tests outside the restricting sandbox with guards
intact. A full-module inert native refresh check passed.

Activated only `mods/chat/main.js` and the admission helper after verifying the
installed copies exactly matched the baseline; saved per-file rollback copies.
The ordinary installed UI hot-reloaded, leaving agents/core alive. No full
installer, templates, settings, layout, or remote helper deployment was used.

## Cycle 3 — native refresh failures and cold opening

Twenty read-only real machine-link/local-task observations all succeeded. The
task snapshot was about 3.36 MB; the same parser with a synthetic 3.1 MB store
took 22 ms in installed QuickJS. After hot reload, the real native window showed
a retained-data Machine links error while host status still reported no errors.
This reproduces the user's caught-error presentation independently of the host
error strip; standalone reader health does not establish native reader health.

Targets: identify the exact native failure stage without logging transcripts or
credentials; repair its cause, preserve honest stale status, and repeat actual
Chat/Terminal switching and refresh. Do not infer host interruption from payload
size without evidence or silence an unresolved read failure.

The synthetic native view reproduced virtual-list renderer interruptions in
Herdr's log. Automated OCR initially lacked language data; discard those timing
runs. After installing the public English model in scratch, validated captures
still showed delayed messages. Temporary, synthetic-only native tracing found
that the cold read completed in about 0.5 s but its 4,832-row history committed
about 11 s later. This separates source transport from preparation.

## Cycle 4 — preparation scheduling overhead

Issue: every 32 generator steps requires another host timer callback and fresh
scope observations, even for cheap metadata/index steps. Thousands of rows incur
hundreds of scheduling transitions. The existing three-millisecond clock target
already limits cooperative work between expensive steps.

Target: permit up to 256 steps within that same time target; retain all context,
identity, permission, cancellation and publication checks. Prove fewer callbacks
on a 1,600-message transcript, bounded work per callback, and existing correctness
regressions. Then repeat native preparation and append-to-pixel observations.

Result: 555 callbacks became 70 in the deterministic fixture. The real native
cold trace changed from roughly 11 seconds after the read to about 0.8 seconds
(read completed 22:22:15.771, history committed 22:22:16.558). The three-ms target
is unchanged and a focused clock test verifies early yielding under the larger
ceiling. 42 preparation/flicker/core tests and native module validation passed.

## Cycle 5 — native bridge reads during deferred work

Issues: `lib/live.js` caches full host inventories only inside `inRender`.
The deferred virtual-row callback and scheduled retained-Markdown work were
outside it. Freshness/row helpers can therefore marshal terminal and pane
inventories repeatedly within a single synchronous callback, despite their
contents being unchanged for that callback.

Target: enter the existing cache wrapper once for each of these two synchronous
read/description callbacks. Keep current owner/permission checks and existing
event-time authority guards. Verify one inventory read per callback, a fresh
read on the next callback and no retained cache for a later action; then repeat
native append, Tasks and machine-link observations.

## Cross-cutting review targets

1. Chat read/reconstruction: full-prefix replay after appends, watcher gaps,
   source verification failures, lifecycle work delaying transcript reads.
2. Chat preparation/switching: cold opening latency, source progress,
   cancellation/visibility, QuickJS budgets, retained controls and actual pixels.
3. Tasks and machine links: strict read contracts, recurring failures, retained
   last-good data, quiet healthy reads and recoverability.

OpenMemory and RAG were unavailable during setup. Local source, generated
installed API contracts and live read-only observations supply the evidence.

Cycle 5 checks: the baseline deferred row fixture made 43 inventory copies;
retained-Markdown callback made five. Both now make one per callback and release
that cache before the next callback/action. 79 focused tests and installed
QuickJS full-module validation pass. Full-screen 4K tests with normal panes
still fail the 25-second append visibility target; do not infer usability from
unit throughput. One initial 4K OCR run cropped out the Chat text and is invalid;
its corrected run reproduced the delay. All temporary tracing was removed
before that corrected run.

## Cycle 6 — clean native lifecycle and source-to-paint tracing

Issue: repeated hot reloads strand host promises; a renderer interruption also
occurred before clean activation. The current window continues to lag despite
bounded preparation and callback inventory reuse.

Target: restart only the normal UI on tested source, restore full screen on
HDMI-A-2 and all ordinary panes, then distinguish a stalled follower from slow
preparation with temporary synthetic-only stage timestamps. Trace any native
Machine links failure without transcripts or raw command output. Remove tracing
and repeat final checks on clean production source. Preserve every real agent.

Cycle 6: a clean restart reproduces lag. The synthetic appended record was read
in roughly one second, but its prepared successor did not publish for about
32 seconds. Cold preparation remains about one second. Thus the lag also exists
without abandoned reload promises; do not blame it on reload alone. No context
invalidation appeared in temporary step tracing. A later corrected pixel sample
was about 18 seconds, still unacceptable.

## Cycle 7 — deferred measurement and frame contention

Issue to investigate: offscreen measurement callbacks run after the render's
inventory cache closes. They validate a whole live history context even for an
unchanged height, and those checks run for each of eight measured rows on each
frame. Newly prepared history competes with this repeated work.

Target: measure those guards, avoid redundant read-only work for unchanged
heights, and share inventory copies within each synchronous measurement callback.
Preserve context/generation/revision validation before every geometry write,
width/zoom behavior, and all permission action guards. Verify stale measurements
cannot publish, then repeat native full-screen opening and append measurements.

Cycle 7: native guards were measured at 14–17 ms each, eight per frame.
Regression coverage fails without measurement caching and passes with it;
85 focused tests and native module validation pass. The first corrected native
sample improves to about 18 seconds, but remains unacceptable. Geometry updates
still validate current context, generation and revision; equal heights do no work.

## Cycle 8 — amortize wakeups within the existing time target

Issue: native tracing repeatedly reaches the 256-step ceiling. Once a long
history is displayed, many small callbacks compete with complete native window
layout. A time-bounded pass that is cheap in JS still incurs many host wakeups.

Target: raise the emergency count ceiling to 4096 while preserving the existing
three-ms check between every generator step. Verify yielding under an advancing
clock, bounded visits under a fixed clock, cancellation and publication parity;
repeat full-screen append samples and actual Assistant switching. This changes
scheduling granularity, not source/permission authority or render work.

Cycle 8: 99 focused tests pass; the first 4K append sample is about 14.5 s.
The preparation clock still yields correctly. This improves scheduling but does
not meet responsiveness acceptance for long histories.

## Cycle 9 — prioritize the successor over obsolete hidden work

Issue: while a new timeline prepares, the retained old snapshot continues to
mount eight hidden measurement rows each frame and to prepare retained Markdown
for the old index. That work competes with publication of the successor.

Target: defer hidden measurement construction and new Markdown reconciliation
while history preparation is busy. Keep the readable published rows, geometry,
existing child handles and permission authority checks; continue bounded retired
handle cleanup. Resume deferred work from the commit's existing notification.
Test no obsolete hidden construction, handle retention, cleanup and resumption,
then repeat native full-screen append samples with all normal panes.

Cycle 9 result: the same 1,600-message native probe at 3840×2160 with Spaces,
Features/Sessions, Chat and Tasks visible measured 3,279 / 3,480 / 4,220 ms from
producer flush to first OCR-confirmed capture. The capture loop contributes
polling/OCR overhead; these are upper-bound observations, not frame timestamps.
The two added regressions fail before deferral and pass afterward. 86 focused
checks plus the new link catch-up check pass; 70 permission, presentation,
switching and machine-link interaction checks pass. All 698 shared copies match.
Common-use acceptance still requires clean-source real Assistant checks below.

## Final production-source checks

Removed every temporary `UI-DIAG` trace. Installed Chat, admission helper and
unchanged Machine links source match the working tree; no release, fleet
installation, core restart, real task completion or agent message was performed.
Final native captures use HDMI-A-2, the 3840×2160 monitor at 125% scale, true full
screen, ordinary Spaces, Features/Sessions, Assistant/Chat and Tasks panes.
Required side panes were restored after isolated diagnostic measurements.

The clean-source 1,600-message append probe measured **2,627 / 2,147 / 4,256 ms**
producer-flush to OCR-confirmed native capture. Earlier corrected runs exceeded
25 seconds. No provider was contacted: a clearly named disposable terminal
produced a structurally valid local session log. This measures native transcript
transport and presentation, with capture/poll overhead; it does not measure
provider response latency or every rich Markdown/media path.

Real Assistant round trips preserve address t1fy, PID 62856 and creation time
1796391455458 throughout. The first visual samples were 1.9 s Chat / 1.0 s
Terminal. A too-rapid automation attempt sent the next toggle while the previous
transaction still owned both transitional panes; that request was intentionally
ignored. The corrected script waits for the original journal entry to settle.
Its Chat/Terminal/Chat/Terminal/Chat visual samples were 9.36 / 8.22 / 4.47 / 2.84 /
4.27 s; settlement was 13.54 / 9.09 / 4.79 / 3.67 / 4.81 s. Startup/initial
switches remain slower than later warm switches. No ownership checks were
relaxed to improve these figures. The native-switch suite passes 30 tests.

Final focused Chat/preparation/geometry/transaction suites: **101 passed**.
Permission/presentation/switching/machine-link interaction suite: **70 passed**.
Admission process/parser suite: **24 passed**. These groups overlap in some
imported fixtures; do not sum them as a distinct-test total. Shared copies (698),
JavaScript syntax and whitespace checks pass. Installed QuickJS validation used
only the inert fixture, without Chat.init or settings initialization.

## Review conclusions and architecture

| Finding | Consequence and evidence | Resolution |
| --- | --- | --- |
| P2 — completion excluded from scheduler handoff (`mods/tasks/bin/herdr_task/admission.py:36`, `db449d7f`) | Healthy admitted scheduler work immediately refuses merge/accept. Actual entry-point regressions reproduce BUSY before the change. | Reuse the existing owner/epoch/token-pinned handoff for both commands. Unknown/dispatching/crashed claims remain unresolved. |
| P2 — native replay repeats the entire prefix (`mods/chat/main.js:1951`, `5fc13f485`) | A one-record append to 1,600 records yields 200 times before presentation preparation even starts. | Reuse canonical `Conversation.fork()` and feed the identical-prefix suffix. Keep native own-word settlement private; replay replacements and trimmed/earlier history. |
| P2 — deferred description/measurement escapes the inventory cache (`mods/chat/main.js:5437`, `:7128`, `:7212`) | Regression fixture makes 43 inventory copies for one row callback; native measurement guards cost about 15 ms each. Copies consume the QuickJS/GPUI callback budget. | One existing synchronous cache scope per deferred callback; unchanged measurements skip context work. No cache survives normal callback completion. |
| P2 — old hidden work competes with successor publication (`mods/chat/main.js:4697`, `:5449`, `:7212`) | Native source read is prompt but prepared messages lag by tens of seconds. | Preserve the displayed snapshot, defer hidden layouts/new Markdown work until commit, retain cleanup and immutable source ownership, amortize wakeups within the three-ms time target. |

The UI is QuickJS describing native GPUI elements, not a browser DOM or Node
runtime. Host IO may be asynchronous, but record replay, JSON parsing, metadata
planning and description construction still execute on the script thread.
Moving them to timers alone does not remove their cost: each host wakeup may
compete with native layout. Validation therefore separates source reads,
preparation commits and observed pixels. No unsupported Worker, DOM timer or
Node runtime facility was added to production modules.

The structural pass favors the existing canonical Conversation transaction,
Preparation lifecycle, inventory cache and admission journal rather than another
parallel cache/state machine. The large Chat module still combines source,
request, lifecycle and presentation concerns; a future extraction should retain
these ownership boundaries and characterize its actual callers. A broad rewrite
was not required for the verified fixes. Remaining atomic string/media operations
and host layout are not covered by a hard three-ms guarantee.

Machine links: one caught native sidebar error was reproduced during the early
overloaded/hot-reload session. Twenty standalone observations succeeded; no
native diagnostic captured its underlying exception. Later normal-window checks
showed healthy machine links, Tasks and Chat, without suppressing or changing
those error contracts. **The intermittent Machine links root cause is not
independently established.** Healthy later observations support recovery, not a
claim that every transport/host failure has been fixed.

Do not clear existing unresolved admission or switch journals to make the screen
quiet. The admission handoff intentionally remains bounded at twenty seconds;
a longer scheduler pass or uncertain dispatch can still refuse completion.
No real merge/accept operation was used as a destructive integration fixture.

Persistent-context decision: no new memory written because OpenMemory/RAG tools
were unavailable; experimental results and current limits are recorded in this
repository document instead.

After removing the heavy probe, three more real Assistant round trips produced
Terminal visual samples **1.89 / 1.63 / 1.08 s**, and Chat **2.56 / 2.67 / 2.58 s**.
Most settlements took 2.31–3.58 s; one Terminal settlement took **9.64 s** after
its pixels appeared. The persistent controller's owner/placement/retirement
verification remains a latency limit; visual readiness is not transaction
completion. No further command was issued until the original receipt settled.

Eight final full-screen normal-layout captures over **81.8 seconds** contain
actual Tasks rows (no preparing-only frames), the sidebar and real Chat, with no
host errors or OCR-observed Machine links, Tasks or Chat read warnings. This
covers several recurring polling intervals, not an indefinite soak or every
possible linked-machine outage. Brief preparation states can still occur during
layout transitions. The early Machine links exception remains unlocalized.

Provisional stopping decision (superseded by Cycle 10 below): the then-observed common-use presentation checks appeared acceptable:
normal panes remain present, warm Chat opens around 2.6 s, transcript updates
are visible in 2.1–4.3 s for the large fixture, and recurring healthy reads stay
quiet. Record the slower settlement outlier and intermittent-error uncertainty
rather than changing authority checks or hiding errors to force acceptance.
The five-consecutive-no-improvement stop was not reached; successive fixes
produced measured improvements.

Cleanup: stopped the exact disposable producer and removed only its test tab.
Every pre-existing tab in the before/after inventory remains, and the original
Assistant process/lifetime is unchanged. Left Herdr open on that Assistant in
true full screen on the 4K monitor, with ordinary side panes. All temporary
tracing and compositor scripts are removed. Changes remain uncommitted on
`fix/ui-usability-20261204`; no push, release, or remote deployment was made.


## Cycle 10 — real transcript readiness and cold reconstruction

Final visual inspection caught the real Assistant still showing Opening after
its composer had appeared. The round-trip script's Chat predicate only required
the composer, so its Chat timing figures above are **composer timings, not
transcript readiness**. Their completion interpretation is withdrawn. Terminal
pixel checks, agent identity checks, stress-probe message timings and archived
health captures retain their stated scope. Do not stop on that predicate.

Target: require an actual recorded message in the real Assistant, trace cold
source/reconstruction/preparation stages with numeric-only diagnostics, and
amortize cold record yields within a time target if scheduling dominates. Keep
source identity, cancellation and immutable commit checks. Repeat actual
transcript-ready full-screen round trips, then remove tracing again.

Cycle 10 diagnosis: `org.freedesktop.ScreenSaver.GetActive` returned true.
The lock greeter started at **17:47:33 local**. While locked, native rendering is
occluded/suspended while the numeric-only trace confirms the real read completes
(1,004 projected records, 147 items; reconstruction about 0.26–0.38 s). There is
no evidence that cold reconstruction needs another source change. All temporary
traces were removed again without changing production behavior.

**Discard visual/latency acceptance after 17:47:33**, including the last common
round-trip run and any frozen Opening captures. Earlier real Chat switch numbers
still describe the composer, not recorded-message readiness. The final explicit
message append probe ran before locking and remains valid. The earlier health
frames before locking contain actual task rows; later frames may be cached.

Final scripts now reject a locked desktop and require an actual recorded
Assistant message as well as the composer. Awaiting the person's normal desktop
unlock for those final visible checks; no attempt was made to bypass locking or
change its policy. Source review and guarded tests remain valid while locked.

### Resumable state while desktop unlock is pending

Production changes and test evidence are complete through Cycle 9. Cycle 10
added diagnostics only; they have been removed. Do not change cold decoding on
that hypothesis: the numeric trace measured it as prompt. Herdr is still running
with its ordinary home, all original tabs and the original Assistant process.
Do not start a second UI or alter lock policy.

After the person unlocks, check ScreenSaver.GetActive is false. Run the guarded
scratch `measure-common-switch.py` from a Chat starting state; it now requires
`Accepted SHEP-152` plus the composer and waits for receipt settlement. Then run
the guarded `health-final.py` (8 full-screen captures). Inspect the final image
visually, verify task rows and source-byte equality, and update the conclusions.
The disposable producer/test tab have already been removed. No further code
change is authorized by the locked-screen observations alone.

### Unlocked large-monitor verification and corrected window requirement

The user clarified that “full screen” means **maximized in the desktop work area,
with the monitor taskbar visible**. Herdr was changed from exclusive full screen
to maximized on HDMI-A-2 (3840×2160 physical). The native content capture is
3840×2105; an independent desktop capture visibly includes the bottom taskbar.
Spaces, Features/Sessions, the actual conversation and Tasks are present.
No task acceptance card was operated. The existing Assistant remains the same
live process. The old unlock-pending instructions above are historical.

The first resumed run reached Terminal pixels but exceeded its 15-second receipt
settlement allowance. My initial commentary attributed that stop to an old OCR
line; that was incorrect: its log reports settlement timeout. A later harness
revision did have an OCR false negative (`Ask Codex` was omitted by OCR); the
visible `Accepted SHEP-152` plus `Coordinate worker tasks` is now used for
Terminal. Chat still requires its actual recorded message and composer.
A redundant `pane.focus` immediately before a module command was also removed;
requests during the previous unsettled transaction are not fresh switch tests.
These failures are retained as harness/transaction evidence, not successful
latency samples.

A direct maximized run recorded Chat transcript pixels at 9.194 seconds and
Terminal at 5.462 seconds, then a subsequent metadata identity read (`hc get`)
timed out after 15 seconds after Chat pixels appeared. One first Terminal sample
(13.145 seconds) overlapped the preceding initial Chat transition and is not a
clean warm-switch baseline. No receipt was cleared or replayed. A later separate
`hc get` completed in two milliseconds with the original PID/lifetime. The slow
read remains an observed transient, not a diagnosed permanent core failure.

## Cycle 11 — cold reconstruction under visible native layout

Issues: unlocked, maximized transitions still take several seconds and can show
Opening during reconstruction. The fixed eight-record replay yield may multiply
native layout wakeups for a cold conversation, even though append replay and
preparation were improved. The locked-screen trace cannot establish this cost
under a visible native layout. Some backend identity reads also stall transiently;
do not bypass them or weaken ownership verification.

Targets and plan: finish the recurring-refresh captures, then add temporary
numeric-only read/rebuild/preparation timestamps to isolate cold reconstruction
while unlocked. If reconstruction wakeups dominate, amortize cheap records within
a three-millisecond time target and a bounded count ceiling; preserve every
cancellation/publication guard. Verify exact replay, mutation isolation and
cancellation with deterministic clocks, repeat real maximized Chat/Terminal
checks from a fully settled initial state, then remove tracing. Keep the desktop
taskbar and all normal panes visible throughout. No native/core restart or real
task operation is part of the experiment.

Cycle 11 result: no demonstrated improvement. Unlocked numeric traces measured
1,004-record reconstruction at 1.049 s before and 1.147 s for the candidate;
total cold read-to-prepared was 3.993 versus 4.557 s. A deterministic 128-record /
three-ms candidate passed 103 focused tests (two new count/time tests fail on
before code), but the native switch did not improve. **Reverted that candidate
and its extra tests**, retaining its compact proof in the private scratch area.
The preceding production fixes remain intact.

Eight maximized refresh frames over 81.5 seconds showed actual sidebar and task
rows and no visible refresh warnings or host errors. The first OCR pass used the
old full-screen crop height and falsely marked sidebar absence; recropping all
eight original frames to their actual 2105-pixel height recognizes Spaces and
Features and both actual Tasks rows. Direct visual inspection agrees.

## Cycle 12 — user-observed switch refusal and read-only metadata failures

The person saw “View didn't switch” during testing. The captured journal is
`uncertain`, Chat → Terminal, placement acknowledged, retirement not issued.
Both views survive, and the original Assistant process remains live. The harness
also observed `hc get` exit 5, following a separate earlier 15-second timeout.
UI status still reports errors=[], so status alone cannot certify success.
The automated switch driver has stopped; no uncertain receipt was cleared.

Plan and targets: add temporary numeric/contract-error diagnostics to the
persistent controller, retry observation of the **existing** exact transaction
from its surviving view, and capture the failing stage and core error kind.
If failures are transient read-only transport errors, consider one bounded
observation retry with all identity/selection checks preserved. Do not retry a
structural dispatch with unknown completion, cache authority across callbacks,
or remove a surviving pane to make the screen look complete. Validate the actual
controller with injected read failures before activation, then repeat maximized
visual checks and remove diagnostics.

Cycle 12 diagnosis: the persistent controller's full metadata lookup actually
returned exit **5**, structured error kind **`unavailable`**, before retirement.
A normal shell lookup of the same live owner and machine registry succeeded in
2–4 ms. A later explicit reconciliation of the original receipt settled without
another placement. The core is the same long-running 0.1.23 process with 98 live
terminals; no core restart occurred. These observations establish a failed
metadata read and recoverability, not the underlying cause of every core stall.
The person also observed “Recorded messages — decisions unavailable”; that
consumer's owner lookup uses the same read contract, though that exact warning's
underlying response was not captured.

Implementation: one shared **metadata-only** unavailable observation retry,
restricted to three exact read shapes and guarded by the current lane/controller.
Integrated at native switch full metadata reads, Chat locate/manual publication
verification and Machine links registry/login inventory reads. It returns the
second failure normally, so persistent unavailability and invalid data remain
visible. It does not retry source-log scripts, task effects, login, keep, label,
placement or retirement. All existing receipt/owner/foreground/account/session
and publication checks remain in their callers.

The added controller regressions fail on the previous code (30 pass, 2 fail),
including the reproduced single failure after acknowledged placement. After the
fix, **58 tests pass** across the observation, actual native-controller,
Machine links and native Chat refresh suites, including persistent failure,
changed owner, manual refresh during locate/publication, preserved drafts and
approval inventory, and refusal of mutation queries.

Cycle 12 native validation: the trace caught one actual `get` unavailable response
recovering to code 0 on its second observation, with no switch-refusal toast in
those completed transitions. A later Terminal → Chat transition still became
uncertain after acknowledged placement and before retirement. Its exact error
was not retained before the toast expired; it is **not counted as fixed**.
Reconciliation from the original surviving Terminal settled the existing pair
without another placement. Before retrying an unlinked new Chat, use the original
Terminal: the new Chat's header cannot yet find its owner through the unset link.
This is another recovery UX limitation worth addressing with native staging.
All temporary diagnostic logging has now been removed from installed sources.

Additional verification: 138 render/presentation/permission-interaction tests
pass. The repository guard has 32 passes and one **pre-existing false positive**:
`test_core_is_plain` regex matches Node imports inside the unchanged embedded
`FAST_APPEND` script in `core/chat-log.js:637`, also present at c00940c6. No new
runtime Node import was added to a core module. Do not claim this guard passed.

## Cycle 13 — clean runtime and fixed-size native staging assessment

The user observed the actual split → render → retire → re-render sequence and
asked about an invisible replacement at the proper final size. The installed
0.1.20 command inventory has split, keep, park, zoom and projection, but no staged
or atomic pane replacement operation. A hidden/zero-size ordinary pane would not
provide a correctly measured final-width render. The older retained 0.1.18 source
also skips hidden blocks in `visible_blocks()`; it is supporting architecture
context, **not proof of the current installed source implementation**.

Targets and plan: first restart only the UI with exact production sources and
repeat the maximized 4K checks, taskbar visible, original agent alive. Keep all
uncertain receipts intact. In parallel with read-only review, locate the actual
0.1.20 host source/contracts and determine whether a staged replacement can retain
the old visible view, prepare at the final content bounds and atomically reveal
one replacement without intermediate sibling layout. A host change needs an
exact-owner/slot/generation fence, cancellation and a final-frame receipt; cached
rendering must never supply approval or dispatch authority. No split/park receipt
may be bypassed merely to reduce flicker.

Cycle 13 outcome: a clean normal-home UI was restarted, core and agents retained.
New UI PID 2471367 was restored to maximized HDMI-A-2, with taskbar visible.
Three complete round trips succeeded with no host errors or switch-refusal
toasts. Terminal pixels: 2.307 / 2.380 / 4.636 s. Actual recorded Chat pixels:
11.147 / 6.533 / 4.827 s; settlements 12.113 / 7.546 / 5.934 s. The original
Assistant PID 62856 and creation identity are unchanged. Warm presentation is
better than the earlier stressed run, but first Chat opening and split/re-layout
remain slow. These are actual recorded-message checks, not composer-only checks.

**Scope clarification:** the user requires staying within Shepherdr changes.
Do not implement/build/install a native app patch in this task. Review native
staging/replacement proposals at the end. The native 0.1.20 binary and 0.1.23 core
remain unchanged.

## Cycle 14 — virtual-list stale-frame contract

Issues: the clean native log reported item renderers returning zero elements for
requested ranges (including 611..666) during a switch. The installed typings
require exactly one element per requested item. Shepherdr's deferred callback
returns [] when a session/pane identity changes, contradicting that host contract
and its own nearby comment. Existing synthetic tests explicitly expect [] and
therefore missed the native warning.

Targets/plan: return empty, correctly sized placeholders for that obsolete
requested range. Never paint stale conversation text, controls or permission
handlers; never update scroll or geometry from that frame. Update the real
callback test to enforce row count, height and absence of contents/handlers.
Run the focused suites and the inert installed-engine check, activate only the
Chat module, and repeat maximized visible checks, including native warnings.
No native code or binary change is part of this cycle.

Cycle 14 result: the updated callback regression fails on before code (38 pass,
1 fail) and passes after; all 138 focused interaction tests and the inert
QuickJS check pass. Three actual maximized round trips preserve the same agent
with no switch-refusal toasts or host errors. New native log interval has **zero
zero-element list warnings and zero script interruptions**. Chat transcript
pixels took 6.993 / 6.487 / 5.780 s. Terminal took 9.409 / 3.143 / 3.434 s;
one settlement lagged pixels by 7.405 s. Warning removal is established; fast
switching is not yet established. No native binary was changed.

## Cycle 15 — overlap independent read-only switch verification

Issue: the persistent controller serially awaits tab-geometry metadata and full
agent metadata at two stages, even though neither read mutates the agent, layout
or dispatch receipts. Each native asynchronous continuation competes with layout.

Targets/plan: characterize the actual controller's fork/join barrier using a
blocked geometry reader. Overlap only these independent reads after acknowledged
placement and immediately before retirement. Join both, then retain the final
fresh model/selection/owner checks before any mutation. Do not change the number
or strength of checks, bypass a failure, cache authority, or parallelize a
structural mutation. Verify failures, races and one-placement invariants with the
actual controller tests; compare real maximized timings. Revert if no measured
benefit. Stay entirely within Shepherdr.


Cycle 15 result: all structural tests and the inert native check passed, but
three actual maximized round trips did not improve speed. Terminal pixels took
4.458 / 13.857 / 3.612 s; actual recorded Chat pixels took 8.428 / 6.699 /
22.484 s. No switch-refusal toast or host error appeared and the agent identity
was preserved. Reverted the overlapping-read candidate and its dedicated test;
the bounded read-only unavailable retry remains. This cycle has no retained
production change.

## Cycle 16 — typing responsiveness

Issue: the user reports scrolling is acceptable but typing is sluggish. Every
textarea change currently notifies the entire Chat and schedules another draft
save timer; the composer repeatedly crosses the native input-state bridge and
rebuilds toolbar/history elements. These are observations of the path, not yet
a measured root cause.

Targets/plan: inspect and characterize the actual input callback, render path,
auto-height measurement and draft debounce. Reduce redundant work on ordinary
keystrokes while keeping slash suggestions, attachments, recall, Send enablement,
auto-height and durable draft flushing correct. Exercise the real callback and
relevant interactions with inert native-engine checks, then verify the live
maximized window on the largest monitor with the taskbar and normal panes
visible. Preserve any user draft and never send a test prompt to a real agent.
The user additionally authorized committing, integrating and pushing the final
changes to main, and verifying the local installation. No native patch/release.


Cycle 16 design refinement before implementation: the installed 0.1.20 typings
expose retained nested View entities (`cx.new`) and owner-scoped AsyncContext
notifications. Isolate only the textarea and height probes in such a child;
keep the original parent-owned input subscription/actions and root props/grant.
Ordinary non-empty edits invalidate the child; empty, suggestion, recall,
attachment and measured-height transitions still invalidate Chat. Keep placeholder,
toolbar, Send and permission authority in the parent. Cancel the replaced draft
debounce rather than accumulating one live timer per keystroke. Native host and
core binaries remain unchanged.


Cycle 16 evidence: 239 focused tests pass, including real input callback tests
showing 120 ordinary keystrokes cause 120 child invalidations and one parent
invalidation instead of a parent invalidation for every key; one draft timer
remains active. Suggestions/recall/attachments, restored/cleared input, height,
close-flush and permission interactions pass. Installed-engine child creation
checks and TypeScript/web builds pass. The user reports **no perceived typing
improvement**; do not count the synthetic notification reduction as a successful
usability fix. The user selected focused regression checks plus targeted CI.

## Cycle 17 — attribute remaining input delay

Issue: fewer Chat invalidations have not improved perceived typing. Targets/plan:
record a short, content-free live timing trace of the actual change callback,
parent render and input-child render, plus event-loop delay, and compare with
idle process load. Preserve the user's draft; never inject/send text to the
real agent. Determine whether parent redraws persist or delays are outside
this subtree. Remove diagnostics after the observation; retain an implementation
only with useful evidence, otherwise revert the extra input isolation. Keep
native binaries unchanged and finish main integration with targeted CI.


Cycle 17 result: the brief content-free trace observed repeated row-measurement
notifications and 10–30 ms typical parent renders, including a 67 ms outlier.
No typing events arrived during the trace, so it does not measure key-to-pixel
latency. The user additionally reports sustained approximately one-core CPU use.
This is unacceptable idle behavior. Removed all trace instrumentation. Reverted
the Cycle 16 retained-input isolation and its dedicated fixtures/tests because
the user found no perceived improvement; kept its compact failed-trial evidence
in private scratch. No input-isolation production change remains.

## Cycle 18 — batch native geometry observations and idle CPU

Issue: each changed hidden row measurement independently validates current
history through the native inventory bridge, then invalidates Chat. A single
layout batch can therefore repeat expensive metadata copies and notifications
for many rows before input runs.

Targets/plan: collect plain numeric row measurements without changing displayed
geometry, then process at most 64 in a deferred batch under one fresh inventory
scope. Recheck session/snapshot, width generation and row revision before writes;
never reuse this presentation check as action/permission authority. Notify once
per changed batch, cancel pending work on history disposal, and keep scroll and
anchor behavior. Test supersession, equal heights, close and multi-batch bounds.
Compare actual native idle CPU and measurement workload before/after, then repeat
maximized normal-pane checks with taskbar visible. Retain only with improvement.


Cycle 18 result: before-code regressions fail (38 pass/2 fail); after-code
237 focused tests pass. The installed QuickJS fixture publishes 130 synthetic
measurements in three guarded batches of at most 64, and the actual eight-row
callback fixture uses one inventory observation and one notification for the
whole burst. Stale snapshots, row revisions, widths, close, equal heights and
latest-height replacement are covered. Native runtime interval has no new
errors, zero-element warnings or script interruptions. Before warm-window CPU
was 109%; after activation it gradually fell from 108% to 44–74% at 40–60 s.
These unequal warm-up windows do not establish the batching change as the sole
cause. Remaining main-thread CPU is still too high. No typing acceptance yet.

## Cycle 19 — measure the viewport rather than all retained history

Issue: even a virtualized timeline continually creates hidden measuring views
for eight unmeasured rows anywhere in the retained history. After the visible
rows settle, it walks through distant offscreen messages, competing with input.

Targets/plan: limit hidden measurement selection to the current viewport plus
eight rows of overscan, or a conservative viewport-sized neighborhood around
the initial tail/explicit anchor before a native visible range exists. Keep all
source rows, estimates, indexes, Find and actions; scrolling into another range
must request its measurements. Use the existing pure selector on that bounded
slice rather than changing shared preparation semantics. Check settled-window
idleness, scrolling and anchor selection, then compare warm CPU and maximized
native switch/health checks. Revert if no usability/work reduction is shown.


Cycle 19 stopped before activation: the new selector test had not passed when
the user reported typing was acceptable on the installed Cycle 18 revision.
Discarded the uninstalled viewport-selection candidate and its test, preserving
only private trial evidence. No viewport-selection change is retained. The
user's common-use acceptance stops the usability loop; remaining work is final
maximized visual verification and main integration/installation, not more tuning.


## Final review and verification

Retained production scope is limited to Shepherdr. Correctness review followed
append publication/outbox ownership, cancellation, exact scheduler handoff,
metadata failure classification and switch retirement. Structural review kept
shared observation logic in core with generated mod copies, and kept geometry
batching in Chat, where the native callbacks and lifecycle are owned. No cached
geometry observation grants permission or dispatch authority. No real task
merge/accept, permission response or agent test prompt was issued.

Validation of the accepted code: 237 focused Bun regressions passed across
16 files; the updated zoom timer fixture additionally passed all 19 tests after
a TypeScript annotation correction. TypeScript and the web/viewer build pass.
The 24-process/owner admission checks from Cycle 1 remain valid for unchanged
admission code. All 701 shared copies match and whitespace checks pass. Native
QuickJS materialized the actual bounded publisher with 130 inert observations
in three guarded batches. The pre-existing repository-regex false positive
recorded in Cycle 12 is still outside this fix; it is not a passing check.

The final switch driver initially rejected a readable Chat because the user's
unsent draft hid its placeholder; corrected the pixel validator to recognize
the toolbar without clearing that draft. A subsequent run stopped when the
user changed to another space. It left no unresolved switch or refusal toast.
This interrupted run is not counted as a completed final switch sequence.
Earlier three-round-trip maximized proofs remain recorded above; final visual
health/installation evidence is recorded below when complete.

## Native follow-up proposals — review only

1. Add a host-owned staged pane replacement: retain the old visible view, render
   the candidate at the final content bounds, then reveal the replacement in one
   original slot after a frame acknowledgement. Fence it by exact owner/slot/
   generation, cancel on source or bounds changes, and retain recovery receipts.
   Offscreen preparation still needs a bounded main-thread layout budget.
2. Profile the installed host/core versions with many retained terminals before
   changing metadata APIs. Consider narrower owner/session observations rather
   than repeatedly copying complete terminal inventories. An unavailable read
   must remain distinguishable from not-found and an unknown mutation receipt.
3. Profile native Markdown/layout and cleanup separately from QuickJS work.
   Async callbacks run on the foreground executor; splitting JavaScript into
   timers alone does not move native layout or bridge marshaling off that thread.

These are proposals requiring a separate native review, not implemented changes.
The retained older 0.1.18 source does not certify installed 0.1.20 internals.


## Additional requirement — closing Assistant preserves its space

The user added this after accepting usability, before main integration. Current
native closeTab routes a last Assistant tab to Close space; worker-confirmed
close.sh and the web tab endpoint use confirmed tab.close, which can also remove
the last space. Pane-close paths can bypass the tab helper.

Plan/targets before implementation: retain worker stop/keep choices, but create
and verify a plain Terminal replacement in the exact space when its last
Assistant tab is closed. Never confirm a last-tab deletion. Use one guarded
close helper for confirmed Assistant closure and web tab closure. Route native
last-Assistant-pane close buttons, menu and default shortcut through that policy,
while ordinary split-pane closure keeps its existing scope. Cover lazy/live
Assistant, existing sibling tabs, failed/uncertain replacement, delayed placement,
changed source and worker choices with inert commands. Do not close a real live
Assistant for proof. Verify the ordinary maximized layout remains intact.


Clarification before activation: the user wants closing Assistant to **hide the
view, retain the exact running agent and its workers**, and Show Assistant to
restore that existing session. The initial end-agent/worker-choice sketch above
is superseded and has never been installed or used on a real agent. Hide must
protect the parked agent from sweep, detach a shown Terminal before closing its
tab, preserve the space, and clear the hidden marker only after verified restore.
Unknown park/close receipts must not cause an automatic repeated structural
operation. Explicit end/delete controls remain separate.

Additional pending scope: review permission action latency and correctness for
Allow once, Create rule, Ask Assistant and Advice; run controlled request tests
and installed-engine checks while preserving live work. Main integration is
held until these additional requests are handled. Commit 7433040d is pushed only
to fix/ui-usability-20261204, not main; no PR has yet been opened.


## Cycle 20 — hide and restore Assistant (user-added scope)

Target: closing an Assistant view preserves its space, the exact running agent,
conversation slot/origin, and workers. Show Assistant adopts that same agent.
Issues: last-tab deletion, terminal-pane closure ending its process, the parked
agent sweeper ending a deliberately hidden Chat agent, and ambiguous adoption.
The earlier end-agent sketch was never activated.

Implemented a space-preserving close primitive and an exact-owner hide helper.
The last view first creates and verifies an ordinary Terminal sibling. A durable
`shepherdr.assistant.hidden` space label protects its agent before either view is
removed; Terminal mode parks the exact terminal and restores core keep. Chat
mode closes only the view. Split-pane closure preserves the other programs.
The sweeper retains hidden agents while their owning space exists (or its layout
is unavailable), and still cleans them up after explicit space deletion.
Show Assistant uses the same terminal, slot and conversation origin. Local and
remote ambiguous ownership refuses; a changed session or uncertain attachment
cannot trigger a fresh agent or an automatic attachment replay. The marker is
cleared only after the native attachment is observed. Alt+Escape and header/menu
close paths use the same policy. Explicit End agent and Close space remain
separate consequential operations.

Verification: 12 Python close/hide tests, including the actual helper process with
inert hc/herdr-app executables and a retained worker; focused native source-method
and sweeper tests exercise hide routing, exact adoption, changed identity,
uncertain receipts, linked/local ownership, unavailable layouts and explicit
space deletion. The real native host refused a fixture attachment with
`no running terminal t1hr` while read-only hc confirmed that exact inert process
was live in the same core session. A preceding tab.new returned no reply from
core; a later inventory confirmed no matching process/tab. Neither operation
was blindly replayed. The named inert fixture was cleaned up only after exact
name/argv/PID verification. Consequently the complete live native hide/Show
Assistant round trip is **not proven**; the host attachment limitation is recorded
for the native-app review, rather than represented as a successful UI test.

## Cycle 21 — permission control feedback and focused regression

Target: immediate visible response to Allow once, Deny, Create rule, Ask Assistant,
Advice and Cancel advice without weakening exact-request/owner verification.
Issues: Create rule previously awaited its verification RPCs with no feedback;
independent Cancel advice ran the same verification twice.

Create rule now paints `Opening…` immediately, disables repeated activations
while the original verification runs, and opens only after that verification.
Independent Cancel advice goes directly through its existing verified-dispatch
route rather than an extra preliminary verification. Allow once, Deny, Ask
Assistant and Advice already synchronously publish request-journal feedback
before scheduling helper work; tests now explicitly cover all four and duplicate
clicks. No decision authority or policy matcher was loosened.

Verification: 163 isolated policy/rules/Advice/observation Python tests passed,
including original request binding, Ask Assistant hand-back, Advice admission,
modern Codex reply attachment, cancellations and stale/lost receipts. The 81-test
focused Bun pass covered permission UI/history, actual request collectors,
manager refresh, Assistant/sweeper/pane interactions. A further 33-test pass
covered synchronous feedback and the new Create rule path. Synthetic permission
cards materialized successfully in installed QuickJS with no live policy helper
or real request execution. These are callback/engine checks, **not native pointer
click or paint-latency measurements**. No real permission was granted and no real
worker was started for a permission test.

Activation: 25 native mod files installed after all installed bytes matched
7433040d; only the existing Alt+Escape key was patched, preserving other personal
keys. Service actions and the completed web build were installed; the service
was restarted after confirming zero voice calls. Native binaries, templates,
settings and layout files were not changed. Per-file hot reload produced
stranded-task warnings, so only the UI was restarted cleanly. Eight post-install
health frames on the maximized HDMI-A-2 monitor showed normal panes and actual
task rows, no host errors and no Machine links, Chat-read or Tasks-read warnings.
The desktop taskbar remains visible (exclusive full screen is disabled).

Integration to main and final artifact/digest checks remain pending at this
checkpoint. Existing high CPU and multi-second host view switching remain native
profiling/transaction candidates; the user accepted the installed typing behavior.
Persistent memory tools remain unavailable; durable conclusions and preferences
are retained here instead of inventing an OpenMemory write.


Final post-install switch regression completed: three Chat/Terminal round trips
on the maximized 3840×2105 native content area, with the large monitor's desktop
taskbar visible. All six views were verified by captured pixels/OCR; each switch
settled with no host errors or "View didn't switch" toast. The original Assistant
remained PID 62856, created_ms 1796391455458, live. Timing upper bounds are in the
private post-install-switch log; these include capture/OCR overhead and are not
pure paint measurements. The 4K health interval and switch test used real retained
conversation/task rows; no test prompts or decisions were sent to live agents.
Additional behavioral tests execute the actual web close function and service
hide branch, including qualified linked owner IDs and absence of worker-end args.

The post-restart native log is not completely clean: the fixture attachment
refusal is present, and one switch teardown logged an interrupted
`disposeLinkedMarkdown` promise continuation plus host stranded-task warnings.
These did not appear as status errors or visible error cards in the six-view
regression. They remain evidence for native cleanup/runtime profiling; this report
does not equate a clean status array with an error-free host log.


## Completed integration and installation

[PR #107](https://github.com/yurtools/shepherdr/pull/107) merged the exact reviewed
head `a1e04b9a1551c9956fc5d71c6e97b70d6f73d20c` into main as
`d11bcc417e8f880337a41e653015ab9805864697`. Its required
[targeted Check](https://github.com/yurtools/shepherdr/actions/runs/47476224799)
passed: 502 guarded Python tests and 405 Bun tests across 33 files, together with
targeted syntax/configuration checks, TypeScript and production builds. This
certifies the selected scope, not a full repository suite. The native/deployed
production tree is identical to that tested head; the merge introduced no source
difference. The additional automatic main-push check is tracked in
[its run](https://github.com/yurtools/shepherdr/actions/runs/47476454444).

Installation verification compared all 25 newly activated mod files, the
installed service action module and every built web asset byte-for-byte with the
checked source/build. The previously installed Chat/admission fixes remain in
place. Only the old Alt+Escape binding was changed; every other personal key was
preserved. No release, remote fleet installation or native binary change occurred.
The original live Assistant was still PID 62856 / created_ms 1796391455458 after
three final Chat/Terminal round trips. Desktop screenshots directly verify the
maximized large-monitor window, desktop taskbar and normal pane arrangement.

| Fix | Practical effect | Verification / remaining limit |
| --- | --- | --- |
| Managed merge/accept handoff | Healthy scheduler passes no longer immediately reject completion operations | 24 exact-owner/process cases; unknown ownership still refuses |
| Verified Chat append replay | Append processing reuses the verified conversation prefix | Focused replay/ownership tests; actual native append upper bound improved from >25 s to 2.1–4.3 s in controlled fixtures |
| Bounded preparation and height batching | Less repeated main-thread scheduling, metadata copying and layout publication | 130 inert native measurements in three guarded batches; user accepted typing |
| Stale virtual-list rows | Correct placeholder count avoids zero-row host warnings | Native and virtual-list regression checks |
| Transient unavailable observations | One guarded retry reduces momentary Chat, Tasks and Machine links failures | Failure-classification tests; eight final health frames without those warnings |
| Assistant view lifecycle | Hide preserves space/agent/workers; Show Assistant adopts the same session | Helper/process/source-method tests pass; full native hide/restore blocked by host attachment refusal |
| Permission feedback | Create rule shows Opening immediately; Allow once/Ask Assistant/Advice feedback verified; Cancel advice avoids a duplicate check | Isolated policies, callbacks and QuickJS materialization; actual native pointer latency remains unmeasured |

TL;DR: the accepted Shepherdr fixes are on main and installed. The maximized 4K
common-use layout and six Chat/Terminal transitions passed final visual checks.
Native work remains for atomic view replacement, elevated CPU/Markdown cleanup,
and the observed attachment refusal. A native binary change requires a separate
review; none was made here.


## Cycle 22 — close-origin lifetime correction

Final lifecycle review target: a hide requested by a menu or pane header must
outlive that originating view. Issue: the first hide implementation awaited its
helper in the closing mod's context, unlike the existing persistent opening
handoff. Moved hide dispatch to the persistent tab bar's existing coordinator
watch. A short-lived view now writes a keyed request; the tab bar consumes it
before starting one helper. Duplicate clicks coalesce, running/uncertain work is
never replayed automatically, and helper failures remain visible as toasts.
No extra polling timer or full inventory read was introduced.

Verification: 20 focused Assistant lifecycle/sweeper tests pass, including an
actual extracted dispatch test proving no helper runs in the originating callback,
one helper starts from the persistent controller, duplicates coalesce, and an
uncertain receipt remains fenced. This follow-up changes only coordinator shared
copies and their tests/report; earlier Chat geometry, permission, backend and web
build evidence remains valid. It is submitted in PR #108 after PR #107; the
required Check must pass on the follow-up head before merging it.
