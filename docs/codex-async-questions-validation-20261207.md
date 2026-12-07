# Codex async questions

Implemented in source on 2026-12-07. The initial validation below preceded installation and publication. Installation evidence is retained with the local deployment receipt. It changes the shared JavaScript, native Chat mod and existing Bun/task services. No native binary, role prompt, skill, model setting or Claude transport changes are required.

## Result

Codex `request_user_input_async` calls become independent structured questions with stable call/index identities. String choices and free-text questions work while the agent is working. The immediate `accepted:true` receipt and an ordinary chat message do not answer a question. A recognized Codex reply envelope with the exact question identity and matching question text records an answer. Terminal-origin replies with `user.answered_question` metadata use Codex's UTF-8 question framing.

Native worker and verified owning Assistant views use the same service-owned request and delivery state. Open questions support explicit replies, navigation and local Herdr dismissal. Sent and uncertain replies remain distinct from transcript-confirmed answers. The existing numbered Codex modal and Claude hook transport remain separate.

The service observes local live Codex sessions even when their Chat views are closed. It reuses bounded Chat readers, limits background read concurrency to two, throttles background-only observations and excludes them from start-screen recovery. Native inventory requests are scoped to the displayed agent. Permission requests are never answered by this transport.

A private question store under the established Shepherdr state root (`codex-questions.json`) preserves delivery claims across service restart. Serialized payloads stay below 4 MiB. Large payloads can be omitted from the owner-news snapshot while their compact delivery claims remain durable. The current session must be reobserved before such a claim becomes actionable. No reply body is copied into this state store.

The existing task-news pass independently notifies the verified task owner about each new live question, including its full text, choices and original question identity. A question does not require a task-status transition. Caller-free source reads, source lifetime checks, observation freshness and durable dispatch claims protect routing and prevent automatic replay after uncertain delivery. Historical questions do not generate fresh notifications. The existing routing policy for Feature and space owners is retained; remote and gated provider integrations are outside this change.

## Source map

- `core/codex-questions.js`, `core/chat-log.js`: question identities, reply envelopes, transcript extraction and exact answer reconciliation.
- `service/codex-questions.ts`: background observation, request state, bounded persistence and guarded single reply dispatch.
- `service/chats.ts`: shared background subscriptions, serialization, bounded concurrent reads and observation heartbeat.
- `lib/codex-questions.js`: authenticated local service client, view-scoped inventories, timeout and stale-response handling.
- `mods/chat/main.js`, `mods/chat/cards.js`: native cards, stable drafts, explicit delivery state and question input/keyboard focus protection.
- `service/main.ts`, `service/actions.ts`, `service/compat.ts`, `web/shared/types.ts`: authenticated API and existing web question-card integration.
- `mods/tasks/bin/herdr_task/news.py`: verified full-question owner notices independent of task status.
- `lib/COPIES`: regenerated native shared modules.

## Verification

155 focused Bun tests passed across 11 files. They cover real LOG projection, exact IDs and duplicate titles, terminal reply metadata/framing, legacy questions, delivery claims/restart, large-payload persistence, source invalidation/recovery, observation heartbeat, queued background versus forced read serialization, native controller/cards, stale views, native input focus state and web card preparation. The targeted set is recorded in the proof bundle's `final-tests.txt`.

34 focused Python tests passed across the question-news, caller-free core reads and Chat refocus modules. Existing Feature-owner recovery and helper-status tests also passed during the news change's focused verification.

TypeScript checking and the web build passed. JavaScript syntax, shared-copy synchronization and whitespace checks are recorded with the final source patch. Existing passing results were reused until their inputs changed.

The installed Codex CLI 0.174.0 ran inside the existing isolated sandbox against a credential-free scripted loopback Responses provider. It emitted an async question and receipt, accepted the exact reply envelope through private `hc send`, rendered the answer and included the envelope in its next provider request. Replaying the actual rollout through the changed parser produced an answered question. The disposable CLI exited successfully. This exercises the actual CLI transport against a scripted provider, without claiming real-model behavior.

An inert pane in the existing isolated native IDE rendered production question cards and exercised the production Submit callback with programmatic free-text updates across renders. It reached the explicit sent state with the expected answer and an empty composer. Native status reported no errors. The proof tab was closed afterward. This native fixture and the CLI transport proof are separate checks; they do not constitute a complete native-click-to-provider end-to-end test.

The inactive sandbox window did not emit InputState focus events. Physical-key focus is therefore unverified. Focus/blur handling and composer refocus protection passed the targeted controller tests. No physical keyboard injection was used.

During the initial validation, no main-IDE actions, live agent answers, task state changes, main-service restarts or deployment occurred. The pre-existing pending secret-input changes in the checkout were preserved.

## Retained evidence and installation

A compact proof bundle is retained under the existing local evidence root:
`~/.local/share/shepherdr/local-evidence/codex-async-questions-20261207-wcpfl13t/proof.tgz`.
It includes the exact incremental patch, preimage hashes, targeted test/build results, synthetic CLI records, native screenshots and fixture results. Scratch copies are not the archive.

A live installation must apply this incremental patch to the currently installed source baseline, preserving other prepared or uninstalled changes. In particular, do not deploy the entire dirty checkout. No settings or manual question configuration are needed after a compatible service/mod installation. Running agents do not need to be restarted.

## Publication checkpoint

The focused branch is based on `4b2b18fd3f347d832dd67406f8920d6b245f9ad0`.
It includes the async-title normalization and caller-free read helpers needed
by this feature, plus existing diagnostic type and test-harness corrections.
It excludes the retained-pane, broader performance, restoration and secret-input
changes still pending in the working checkout.

Following the project's targeted-verification preference, the isolated publication
tree passed 124 focused Bun tests, 32 Python tests, TypeScript checking, web build,
shared-copy synchronization and whitespace checks. The deployment overlay retains
the locally installed baseline and received its own focused question checks.
Exact commit, dependency hashes and installation/lifetime receipts are retained
in the local installation proof rather than inferred from the source version.
