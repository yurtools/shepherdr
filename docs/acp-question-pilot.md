# ACP metadata and question pilot

ACP is a distinct adapter from an interactive terminal and the native
Codex/Claude adapters. A successful ACP initialization does not establish an
agent's tool permissions, model/account behavior, session ownership, or
Chat/Terminal continuity.

## Explicit metadata verification

The registry can call `acp_metadata.probe(executable, ["acp"])` for a
selected, fingerprint-checked executable. It sends only ACP v1 initialization
with empty client capabilities in a private, bounded Linux sandbox: no host
home or model credentials, no network sockets, no session creation, prompt,
authentication or provider/tool interaction. Unavailable isolation, a mismatch,
an unexpected message, or an unready standalone server fails verification.

The returned receipt includes only the negotiated protocol version, bounded
agent name/version, recognized advertised session/prompt/transport flags and
auth-method count. It contains no authentication method payload. The
`agentFormVerified` field is always false: even an agent advertising ACP v1
has not yet demonstrated an actual human question.

## Typed question boundary

`core/acp-questions.js` is a protocol pilot tested against an inert JSON-RPC
peer. It has no process launcher, session/new, session/prompt, auth or
arbitrary RPC sender. A future trusted owner of an **exact ACP connection and
verified session** supplies the opaque owner/session identity and a write
callback to `AcpQuestionChannel`. The callback must synchronously accept the
whole framed reply and return true; errors and uncertain/partial enqueue
close the question channel rather than replay a response.

The pilot advertises only v1 form elicitation, accepts bounded UTF-8 JSON-RPC
newline frames, and exposes provider-neutral `pending()` question DTOs. A
presented question is bound to the connection nonce, session, original
type-tagged request ID and revision. The trusted UI can submit an exact
complete answer through `answer()`, or an explicit `decline()` or `cancel()`
with the exact identity. Schema option IDs map to original literal wire
values. It rejects stale, duplicate, wrong-owner/session and malformed
responses and consumes each request before writing once.

Supported forms are a deliberately limited, required flat object with one to
four fields: bounded nonempty text, literal/titled string enums, and
nonempty multiple-choice arrays. Unsupported constraints/types, optional
fields, URLs, request-scoped/auth and known sensitive/secret questions are
refused. No secrets should be entered; sensitive-input detection is only a
conservative refuse-only heuristic, not a guarantee against obfuscation.
No raw schema, question/answer history or credential data is persisted or
logged by this pilot. Permission requests return only cancellation; it
implements no tool authorization, filesystem, terminal or other side-effect
method.

The session owner must call `disconnect()` when the actual transport closes,
changes identity or becomes unverified; outstanding cards vanish. IDs are
not reused; the bounded request inventory closes rather than evicting old
authority. Call `sweep()` to expire unanswered questions; expiration sends
only request cancellation, never a default answer.

## Scope and limits

The implementation is not attached to the existing native or web Chat's
terminal lifecycle. A future owner must prove how an ACP process, exact
session and terminal presentation refer to the same live conversation before
enabling a managed or Chat role. Do not infer this from the profile,
initialization metadata, process name, or synthetic question proof. The
current ACP profile can be selected/configured and checked for metadata, but
does not grant managed launch capability.

Protocol references: [v1 initialization](https://agentclientprotocol.com/protocol/v1/initialization),
[v1 elicitation](https://agentclientprotocol.com/protocol/v1/elicitation),
[stdio](https://agentclientprotocol.com/protocol/v1/transports), and
[cancellation](https://agentclientprotocol.com/protocol/v1/cancellation).
