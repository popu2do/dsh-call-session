<!--
ADR Writing Guidelines (writing-for-agents):
1. Focus on architectural intent, forces, decisions, and invariants.
2. Avoid code dumps that duplicate live code.
3. Keep prose dense, factual, and scannable without parenthetical annotations.
4. If writing in Chinese, ensure all subheadings are <= 4 characters.
-->
# ADR-0044: Naming Convention Disclosure and a Single Session Count Authority

- **Status**: Accepted
- **Date**: 2026-11-11
- **Deciders**: Architect, Engineering Team
- **Consulted**: Multi-Agent Orchestrators, Tool Authors
- **Informed**: All Plugin Users, Downstream Subagents

---

## 1. Context and Problem Statement

### 1.1 Background & Problem Context

ADR-0016 fixed the naming rules on 2026-09-11: inputs are snake_case, outputs are camelCase, no alias exists, and the session identifier root is `session_id` inbound against `sessionId` outbound. ADR-0043 then made every input schema render as a structured type in the host SDK, so a caller can read both ends of the contract. Both decisions were correct and both were implemented. The defect ADR-0044 addresses is narrower: the convention itself was never stated in any surface the model reads.

Three surfaces were silent. Tool `description` fields described behavior only. The usage section injected into the system prompt described routing and call semantics only. The `[InvalidParameter]` rejection named the offending keys and the declared keys (ADR-0039 4.3, ADR-0043 4.3) but said nothing about why `targetSessionId` was not among them. A caller that lifted `targetSessionId` and `callType` from a `session_query` or `session_call` output reached a rejection that listed `target_session_id` and `call_type` side by side with no statement that the two lists describe the same entities at two ends. The correction was one mechanical substitution away, and the model had no way to know it.

The same range of work exposed a second, unrelated defect in the same tool. `session_query` returned `count` and `totalCount` carrying the same value, both required by ADR-0016 §契约. Two names for one number is two authorities for one fact: a caller had to decide which to read, the renderer read only `totalCount`, and the type declarations carried both. ADR-0016 listed both because `count` was meant to report the rows actually returned after `limit` while `totalCount` reported the whole match set; the implementation never had a second number to report, so the pair degenerated into a duplicate.

### 1.2 Architectural Forces & Constraints

- **One Sentence, Three Surfaces**: The rule must appear in tool descriptions, the usage prompt, and the rejection. Three hand-written copies drift; one exported string cannot.
- **Zero Aliases Stands**: ADR-0016 rejected bidirectional aliasing because accepting `targetSessionId` as an input hides the asymmetry instead of teaching it. Naming disclosure teaches; aliasing conceals. The correction hint is text, never a resolver.
- **Locale Symmetry**: `zh` and `en` catalogs are key-for-key symmetric (ADR-0023), so the convention text lives in both.
- **README Surface Is Fixed**: The tool descriptions are generated metadata (ADR-0005). Appending a shared tail is compatible with that decision as long as the tail comes from one source.
- **Provider Parity**: ADR-0016 §5 requires every contract to survive host schema generation; a rendered convention sentence travels through both input and output paths without introducing a schema keyword.

---

## 2. Decision Drivers

- Driver 1: A caller that has never read the ADRs can derive the correct input name from a rejected output name.
- Driver 2: The convention text has exactly one source, so a wording change cannot land in one surface and miss another.
- Driver 3: One number, one name. Where two output names carry one value, the redundant one is removed rather than documented.
- Driver 4: No alias is introduced, and no previously valid invocation is broken except the redundant `session_query.count`.

---

## 3. Considered Options

### Option 1: Document the Convention in the README Only

Cheapest, and worth nothing to this defect. The caller that produced the failure never reads repository documentation; it reads the tool catalog and the error it just received.

### Option 2: Accept Both Spellings in the Guard

A normalization layer that maps `targetSessionId` to `target_session_id` would make the failing call succeed. ADR-0016 rejected this on two grounds still in force: the alias doubles the surface every future parameter has to satisfy, and it teaches the model that either spelling may work, which fails again on the next tool that does not carry the alias. It also contradicts ADR-0039, whose whole point is that an undeclared key is a hard rejection.

### Option 3 (Chosen): One Exported Sentence, Three Surfaces, and a Correction Hint

The convention text lives in a single module that exports a short note and a per-key rejection tail. Tool assembly appends the note to all six descriptions, both usage prompts embed the same note, and the strict guard appends the rejection tail after the declared-key list. The tail is corrective and conditional: for a key that differs from its snake_case form it names the substitution explicitly, and for a key already in snake_case it only restates the convention so the caller is not nudged toward an unrelated legal near-miss.

The second defect is resolved by deletion. `session_query` keeps `totalCount` and drops `count` from the runtime payload, the output schema, the type declarations, and every assertion that read it. `totalCount` already meant the whole match set, is the name ADR-0005 lists, and is the one the renderer consumed, so it is the authority that survives.

---

## 4. Decision Outcome

### 4.1 Core Architectural Principles & Invariants

- **Invariant 1** — The naming convention has one textual source. Tool descriptions, usage prompts, and rejections all read it from `lib/locales/naming.mjs`; no surface restates it by hand.
- **Invariant 2** — Every native tool description ends with the convention note, in both locales, exactly once.
- **Invariant 3** — Every undeclared-key rejection keeps the ADR-0043 4.3 sentence shape and appends a naming correction as the final sentence. The correction names the snake_case input when the rejected key differs from it.
- **Invariant 4** — The correction is advisory text. No execution path maps an output-style key onto an input key, and no alias exists.
- **Invariant 5** — `session_query` exposes one session count, `totalCount`. No code path returns `count`, and no schema declares it.
- **Invariant 6** — The `board_list` `count` and the workspace inspection `count` are unrelated outputs and keep their names; the removal is scoped to `session_query`.

### 4.2 System Architecture & Topology

```
lib/locales/naming.mjs  ── describeNamingNote(locale) ──┬─> lib/tools-registry.mjs  六条 description 尾注
         │                                              ├─> lib/locales/{zh,en}.mjs usageSection「参数命名」节
         │                                              └─> 测试断言三处同一句话（tests/naming-contract.test.mjs）
         └── describeRejectionNote(locale, key) ── assertNoUndeclaredProperties 报错尾注
```

```
session_query 出参: { totalCount, activeCount, idleCount, errorCount?, scope, sessions }
session_call  入参:   { target_session_id, call_type, message, context_post_ids?, wait_ms? }
                      被拒 targetSessionId → 纠偏句点名 target_session_id
```

### 4.3 Interface & Protocol Contracts

- **Description tail** — `\n\nNaming convention (ADR-0016): <locale sentence>`, computed once per assembly and memoised per description string.
- **Rejection tail** — appended after `Declared parameters: <list>.`, so the sentence reads `[InvalidParameter] <tool>: undeclared parameter(s): <keys>. Declared parameters: <list>. Naming convention (ADR-0016): ...`. `Declared parameters: none.` keeps its form for a tool that declares no keys.
- **Key correction** — a rejected key is lowercased and split on the lower-to-upper boundary; when the candidate differs from the rejected key, the tail names it as the input spelling.
- **Usage prompt** — a `参数命名` / `Parameter naming` subsection closing the collaboration section, carrying the same note plus one sentence on how to recover from a rejection.
- **Output contract** — `session_query` returns `totalCount`; `count` is removed from the runtime object, `output.schema`, and `SessionQueryResult`.

---

## 5. Consequences

### 5.1 Positive Consequences (Benefits)

- A caller rejected for `targetSessionId` is told, in the same message, that the input is `target_session_id`. The screenshot failure becomes a one-attempt correction.
- The convention reaches the model before the first call through the tool catalog, not only after a failure.
- `session_query` has one session count, so the renderer, the type declaration, and the caller all read the same field.

### 5.2 Negative Consequences (Tradeoffs & Mitigations)

- **Description length** — every tool description grows by one sentence. Mitigated by keeping the note to a single line and memoising the concatenation.
- **BREAKING** — a caller that read `session_query.count` now reads `undefined`; it must read `totalCount`, which the renderer already used. Called out in the changelog.
- **Correction quality depends on the split** — an acronym boundary such as `postID` maps to `post_i_d`. The tail only offers the candidate as a hint and always restates the convention; it never executes the substitution.

### 5.3 Neutral & Operational Shifts

- The naming module becomes the place to edit when the convention text changes, and the test suite fails if any surface drifts from it.

---

## 6. Compliance, Validation & Verification

### 6.1 Automated Verification Suite

`tests/naming-contract.test.mjs` asserts that all six descriptions carry the note once in both locales, that the usage prompts embed the same sentence, that a rejected output-style key is corrected by name while a snake_case key is not, that the rejection keeps its ADR-0043 shape, and that `session_query` declares `totalCount` without `count`.

### 6.2 Code Review & Maintenance Checklist

- A new native tool must appear in `NATIVE_TOOL_NAMES`; its description tail is asserted by the suite.
- A new output name must not duplicate an existing one under a second spelling.
- A change to the convention wording edits `lib/locales/naming.mjs` only.

---

## 7. Status History & Related Artifacts

- **ADR-0016** — the naming rules this decision discloses.
- **ADR-0039** — strict rejection of undeclared arguments; the surface the correction is appended to.
- **ADR-0043** — host-visible input schemas; made the input names readable, which the correction now explains.
- **ADR-0005** — English camelCase output metadata; `totalCount` is the name it lists.
- Code: `lib/locales/naming.mjs`, `lib/tools-registry.mjs`, `lib/locales/zh.mjs`, `lib/locales/en.mjs`, `lib/session-directory.mjs`, `types/session-query.d.ts`.
