<!--
ADR Writing Guidelines (writing-for-agents):
1. Focus on architectural intent, forces, decisions, and invariants.
2. Avoid code dumps that duplicate live code.
3. Keep prose dense, factual, and scannable without parenthetical annotations.
4. If writing in Chinese, ensure all subheadings are <= 4 characters.
-->
# ADR-0043: Host-Visible Input Schema Contract, Single-Source Validation, and Actionable Rejection

- **Status**: Accepted
- **Date**: 2026-11-11
- **Deciders**: Architect, Engineering Team
- **Consulted**: Multi-Agent Orchestrators, Tool Authors
- **Informed**: All Plugin Users, Downstream Subagents

---

## 1. Context and Problem Statement

### 1.1 Background & Problem Context

A live caller invoked `session_call` with `{"targetSessionId": ..., "callType": "task_report", ...}` and received `[InvalidParameter] session_call: undeclared parameter(s) not allowed: targetSessionId, callType.` The rejection was correct under ADR-0039, but the caller had no way to know that. The host SDK generator renders each tool's input type from `tool.parameters` through `jsonSchemaToTs`, which returns the literal `unknown` whenever `assertSupportedJsonSchema` rejects the schema. The host subset admits only `type`, `oneOf`, `properties`, `required`, `additionalProperties`, `items`, `enum`, `const` plus `description`, `title`, `default`, `examples`. Five of six native tools declared length, range, or cardinality keywords outside that subset, so their entire input contract collapsed to `unknown` while every `output.schema` rendered in full. The caller saw the complete output shape and none of the input shape, lifted `targetSessionId` and `callType` from the output document, and passed them back as arguments.

The defect was latent for the life of the plugin. ADR-0016 §5 bounded only `output.schema` against the host subset, and no suite ever rendered an input schema through the host generator, so the collapse produced no failing test and no runtime signal. ADR-0039 made the mismatch visible by converting a silent drop into a hard rejection, and ADR-0039 §5.2 assigned the repair to callers as aligning their invocations with the declared schema contract — a contract that was not, in fact, declared anywhere the caller could read.

### 1.2 Architectural Forces & Constraints

- **Host-Visible Contract**: The host generator is all-or-nothing per schema. One unsupported keyword degrades the whole input type, and the failure is a silent catch returning `unknown`, never a diagnostic.
- **Asymmetric Surface**: Output schemas render in full and carry camelCase field names; an invisible input schema beside a visible output schema actively teaches the caller the wrong parameter names.
- **Constraint Ownership**: Bounds such as `maxItems: 10` are product decisions. Dropping them from the schema is acceptable only if an equivalent runtime check keeps the boundary, otherwise the gate silently widens.
- **Actionability**: A rejection that names only the offending keys forces the caller into another guess. The declared keys are already compiled into a Set at assembly and cost nothing to report.

---

## 2. Decision Drivers

- Driver 1: Every native tool's input contract renders as a real TypeScript type in the host SDK, never `unknown`.
- Driver 2: One source of truth per bound: declared in the schema when the host subset can carry it, enforced in runtime validation when it cannot.
- Driver 3: Every rejection names the declared parameter keys, so a caller corrects its invocation in one attempt.
- Driver 4: A regression test asserts the host rendering itself, so the subset contract cannot drift back to `unknown` unnoticed.

---

## 3. Considered Options

### Option 1: Bounds Stay in the Schema
- **Description**: Keep `minLength`, `maxLength`, `minimum`, `maximum`, and `maxItems` on the input schemas and accept the `unknown` rendering.
- **Pros**: Zero code change; the schema stays the single declaration site for every bound.
- **Cons**: Leaves the caller blind to every input name on five tools, which is exactly the failure being repaired.

### Option 2: Widen the Host Subset
- **Description**: Propose that `assertSupportedJsonSchema` accept the standard constraint keywords.
- **Pros**: Removes the conflict at its source and keeps bounds declared in one place.
- **Cons**: The plugin cannot make its contract depend on unreleased host behavior; ADR-0037 already treats the host's accepted surface as an external, versioned fact. The plugin must be correct on the hosts it claims to support.

### Option 3 (Chosen): Host-Subset Schemas with Runtime-Owned Bounds
- **Description**: Declare input schemas using only keywords the host renders, move every dropped bound into runtime validation beside the existing checks in the tool business layer, and widen the error contract to name declared keys.
- **Pros**: The input contract becomes visible on every host that generates an SDK; each bound has exactly one enforcement site; rejection becomes self-correcting.
- **Cons**: Bounds live in the runtime validators rather than the schema declaration, so a reader of the schema alone no longer sees them; every accepted bound needs a test.

---

## 4. Decision Outcome

**Chosen Option**: Option 3 — Host-Subset Schemas with Runtime-Owned Bounds.

### 4.1 Core Architectural Principles & Invariants
1. **Invariant 1 (Rendered Input Contract)**: Every native tool's `parameters` schema passes `assertSupportedJsonSchema` and renders a structured type through `jsonSchemaToTs`.
2. **Invariant 2 (Single Enforcement Site)**: A bound is enforced at exactly one place, schema-resident when the host subset carries it and runtime-resident otherwise, never both.
3. **Invariant 3 (No Silent Widening)**: Removing a bound from a schema is permitted only in the same change that adds its runtime equivalent and its test.
4. **Invariant 4 (Actionable Rejection)**: Every `[InvalidParameter]` statement for an undeclared key lists the declared keys of that tool.

### 4.2 System Architecture & Topology
```
buildToolDefinitions (lib/tools-registry.mjs)
  |- parameters: host-subset keywords only
  |    `- description restates the bound: 1-128 characters, max 10
  |- output.schema: unchanged, already host-subset (ADR-0016)
  `- wrapper: assertNoUndeclaredProperties
       `- on miss --> [InvalidParameter] naming found keys + declared keys

host SDK generation
  `- jsonSchemaToTs(parameters) --> structured type, never "unknown"
       `- tests/sdk-surface.test.mjs asserts it per tool

runtime validators (lib/session-call.mjs, lib/session-create.mjs,
                    lib/board-tools-adapter.mjs)
  `- enforce only the bounds the schema no longer carries
```

### 4.3 Interface & Protocol Contracts
```
[InvalidParameter] <tool>: undeclared parameter(s): <keys>. Declared parameters: <declared, ...>.
```
The declared list reads `none` when the tool declares no keys (ADR-0039 4.3). The guard is the last
assembly step, `applyStrictArgumentGuard`; it returns new definitions rather than rewriting the
ones it was given, so a sender that derives a definition after assembly still passes the guard.
A tool whose input schema declares a keyword outside the host subset renders as `unknown` and is a contract violation, not a degraded state.

---

## 5. Consequences

### 5.1 Positive Consequences (Benefits)
- Callers read the real input contract from the SDK and stop imitating output field names.
- The undeclared-key rejection becomes self-correcting; the caller retries correctly instead of guessing again.
- Bounds retain a single enforcement site each, so no check exists in two places with drifting semantics.
- The schema-to-SDK path has an automated guard where it previously had none.

### 5.2 Negative Consequences (Tradeoffs & Mitigations)
- **Disclosure split**: bounds no longer appear in the schema, so a schema reader sees only prose.
  - *Mitigation*: the bound is restated in the parameter description, which the host renders as a doc comment above the field, and both catalogs read the number from the constant that enforces it (`POST_BOUNDS`, `CLAMP_BOUNDS`, `TARGET_SESSION_ID_BOUNDS`, `PEER_SESSION_CONSTANTS`), so a changed limit reaches the reader without a second edit.
- **Runtime validation grows**: validators must cover what the schema used to express.
  - *Mitigation*: one test per bound, colocated with the existing `session_call` message-length and `ttl` checks.
- **Clamped bounds read as no bound**: `wait_ms`, `board_post.ttl`, and `board_list.limit` are clamped rather than rejected, so the schema and the description cannot promise a range the caller would see enforced.
  - *Mitigation*: clamp ceilings live in one frozen constant each — `CLAMP_BOUNDS` in `lib/board-bounds.mjs` for list capacity and TTL, `PEER_SESSION_CONSTANTS.MAX_MESSAGE_LENGTH` for the message cap — and a test pins the value and the clamping behaviour, not the rejection.
- **Host coupling**: the accepted keyword subset is an external fact that may move.
  - *Mitigation*: the rendering test calls the host generator directly, so a host update that breaks rendering fails the suite rather than production.

### 5.3 Neutral & Operational Shifts
- Error text changes shape; readers of `[InvalidParameter]` logs see declared keys appended.
- ADR-0039 no longer needs to assign repair work to callers.

---

## 6. Compliance, Validation & Verification

### 6.1 Automated Verification Suite
- **Unit / Contract Tests**: `tests/sdk-surface.test.mjs` renders every native tool's `parameters` through the host `jsonSchemaToTs` and asserts a structured type for all six, asserts the rejection names every declared key of every tool, asserts each runtime-owned bound at its edge and one step past it, and asserts that every bound removed from a schema is restated in the parameter description.
- **Integration / Smoke Tests**: `npm test` runs the full suite against the assembly-time wrappers, so a bound that lost both its schema and its runtime check fails there.
- **Clamped Bounds**: `board_post/ttl` is asserted on its own, not folded into the rejected-cap case. Zero and negative values must land on `CLAMP_BOUNDS.DEFAULT_TTL_SECONDS`, a value ten times the ceiling must land on `CLAMP_BOUNDS.MAX_TTL_SECONDS`, and none of the three may reject; the effective lifetime is read back from the returned `expiresAt` minus `createdAt`, so the assertion follows the value the store actually wrote.
- **Empty Argument Object**: no native tool declares `required`, so `{}` is a legal call. The suite asserts that none of the six tools rejects it as an undeclared parameter — the guard rejects only keys that were never declared, and an empty object declares none.
- **Fault Injection / Boundary Tests**: a fixture schema carrying `minLength` must render as `unknown` while the same shape without it renders structured, so the rendering assertion is proven red-capable in-suite; it is also observed red whenever a real bound keyword returns to a schema.
- **Host Renderer Availability**: the render tests need the host generator. They resolve it from `DSH_HOST_PTC_ENTRY`, then the installed `@deepseek-ai/dsh-tool-executor-ptc`, then the host package's own dependency tree. When none resolves, the rendering tests skip rather than pass silently, so a machine without a host shows two skips instead of a green suite.

### 6.2 Code Review & Maintenance Checklist
- [ ] No input schema keyword outside the host subset.
- [ ] Every removed bound has a runtime check and a test.
- [ ] Rejection messages list declared keys.
- [ ] Rendering suite covers all six tools.
- [ ] Clamp ceilings are single-sourced and pinned by a test.
- [ ] Every bound restated in a description is interpolated from its constant, not typed as a literal.

---

## 7. Status History & Related Artifacts

- **2026-11-09**: Diagnosed on a live `session_call` failure; the collapsed input contract was reproduced in the host SDK.
- **2026-11-11**: Accepted following the maintainer decision to repair the plugin rather than change caller behavior.
- **Related ADRs**:
  - Related to: ADR-0016
  - Related to: ADR-0039
  - Related to: ADR-0037
- **Implementation Artifacts**:
  - Primary source: `lib/tools-registry.mjs`
  - Test suites: `tests/sdk-surface.test.mjs`, `tests/strict-tool-args.test.mjs`
