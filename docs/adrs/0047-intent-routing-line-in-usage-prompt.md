# ADR-0047: Intent Routing Line in the Usage Prompt

- **Status**: Accepted
- **Date**: 2026-11-12
- **Deciders**: Core Contributors
- **Consulted**: QA
- **Informed**: All Plugin Users, Downstream Subagents

---

## 1. Context and Problem Statement

### 1.1 Background & Problem Context

A live session asked a peer to review its work and sent the request as `task_report`. The semantic call-type descriptions were all present and accurate at the time: `task_report` was documented as delivering a conclusion, `task_hard` as a dispatch that obliges a report. The picker still chose the wrong type, because nothing in the prompt stated the correspondence between what the caller wants to happen and which type carries it. Reading semantics and inferring the routing are two different acts, and only the first was supported.

Issue #54 records the fix. The routing line landed in the usage section of both locales before this ADR was written; the decision it encodes was taken without a record, so the failure mode behind it was invisible to anyone reading the prompt later.

### 1.2 Architectural Forces & Constraints

- **Agent Usability**: the prompt is token-budgeted. A routing line has to earn its place by making a wrong pick visible on a scan, not by restating the list above it.
- **Bilingual Parity**: zh-CN and en-US usage sections are maintained as pairs; a rule in one locale only is a defect.
- **Prompt Stability**: the list of call types and its semantic wording are pinned by existing assertions. The routing addition must leave them byte-identical.

---

## 2. Decision Drivers

- A wrong call type is silent: the peer session archives a dispatch it reads as a report, and no error surfaces.
- The pairing of intent to call type is short and enumerable, so it belongs in one scannable line rather than being re-derived from prose.
- Review requests are dispatches and were the observed failure, so they are named explicitly instead of left to inference.

---

## 3. Considered Options

### Option 1: Extend each call-type bullet with example intents
- **Description**: add "used when the caller wants X" to `task_hard`, `task_soft`, and `task_report`.
- **Pros**: keeps one place per type.
- **Cons**: splits one decision across three bullets, and each bullet grows in the region that is already the most quoted.

### Option 2: Rely on the existing "choosing a route" guidance
- **Description**: the `session_create` / `session_call` / `subagent` guidance already mentions report-back selection.
- **Pros**: no new line.
- **Cons**: it answers a different question, namely which tool to call. It sits among tool-selection guidance, so a caller resolving a call type does not read it as the call-type rule.

### Option 3 (Chosen): One routing line after the call-type list
- **Description**: a single line maps intent to call type — asking someone to do work is a dispatch, with report obligation deciding `task_hard` or `task_soft`, and delivering your own finished work is a report under `task_report`. Asking for review is stated as a dispatch.
- **Pros**: the pairing is enumerable at a glance, adjacent to the list it disambiguates, and identical in shape across locales.
- **Cons**: the report-back rule appears in two adjacent places within the section.

---

## 4. Decision Outcome

**Chosen Option**: Option 3 — one routing line after the call-type list.

### 4.1 Core Architectural Principles & Invariants

1. **Semantics unchanged**: the call-type list above the routing line keeps its wording; routing adds a mapping, and editing a semantic description never requires editing the routing line.
2. **Review is a dispatch**: a request for another session to review work is stated as a dispatch, not as a report.
3. **Bilingual symmetry**: `lib/locales/zh.mjs` and `lib/locales/en.mjs` carry the same three-part mapping in the same position and the same section order; a change to one voice is a change to the other in the same commit, each with its own assertion.
4. **Adjacent duplication stays**: the tool-selection guidance below the routing line repeats the report-back half. Issue #54 puts that guidance out of scope, so the duplication is accepted rather than resolved here; a later change that removes it must re-check the routing line still carries the decision.

### 4.2 Prompt Section Order & Boundaries

偏离 `template.md` 的「System Architecture & Topology」：这项决策没有运行时组件，唯一的制品是 `usageSectionText` 拼出的字符串，所以本节画段落顺序与读取边界，不画模块拓扑。

数据流：`lib/locales/{zh,en}.mjs` 的段落数组 → `usageSectionText(locale)` 拼接 → 会话首次发言时注入的 System Prompt → 调用方按段落顺序阅读。边界在两端：上游只有常量，下游只有读者，中间没有可变状态。

```
usageSectionText(locale)          prompt section order
  ├── call-type list    语义，逐字保留
  ├── routing line      映射，本次新增
  │     dispatch ──┬── task_hard   需回执
  │                └── task_soft   不需回执
  │     report ────── task_report
  │     review ────── dispatch
  ├── tool choice       session_create / subagent，未改
  └── naming            ADR-0046
```

段落标题的措辞不在约束范围内，测试只认段落结构：分工段落必须以冒号收尾并同时点出 `session_create` 与 `subagent`，标题怎么写随文案调整。

### 4.3 Interface & Protocol Contracts

The routing entry resolves an intent to exactly one call type:

| Intent | Call type |
| --- | --- |
| Ask the peer to do work that must report back | `task_hard` |
| Ask the peer to do work that need not report back | `task_soft` |
| Deliver work this session finished | `task_report` |
| Ask the peer to review this session's work | `task_hard` or `task_soft` |

---

## 5. Consequences

### 5.1 Positive Consequences (Benefits)

- A picker that resolves a review request to `task_report` now contradicts a line it is reading, instead of contradicting nothing.
- The mapping is enumerable, so a test can pin both directions without parsing prose.

### 5.2 Negative Consequences (Tradeoffs & Mitigations)

- **Tradeoff**: the report-back rule now appears in both the routing line and the tool-selection guidance.
  - *Mitigation*: none claimed. Both statements answer which call type to send, and the routing line repeats the report-back half on purpose: it is the half that decides a dispatch, and a reader resolving a type must not have to back out of the routing line to find it. The duplication is the cost of placing the decision where it is read.
- **Tradeoff**: the routing line sits inside the token-budgeted prompt.
  - *Mitigation*: one line per locale, no per-type expansion.

### 5.3 Neutral & Operational Shifts

- Editing the semantic descriptions no longer implies re-reading the routing line; the routing line's job is the mapping, not the meaning.

---

## 6. Compliance, Validation & Verification

### 6.1 Automated Verification Suite

- **Unit / Contract Tests**: `tests/plugin-lifecycle.test.mjs` pins the routing rule in both locales. A dispatch segment must name only `task_hard` and `task_soft`, a report segment must name `task_report`. The review clause is pinned by wording alone. The coverage limit is real: rewrite the clause while keeping its conclusion and no assertion goes red. Closing that gap would need an assertion on meaning, which the suite does not have.
- **Localization**: `tests/i18n.test.mjs` keeps the two locales paired.

### 6.2 Code Review & Maintenance Checklist

- [ ] A call-type change updates both locales in the same commit.
- [ ] The routing line still resolves each intent to a single type.
- [ ] The semantic descriptions above the routing line stay word-for-word intact.

---

## 7. Status History & Related Artifacts

- **2026-11-12**: Accepted, written after the routing line landed to record the decision behind it.
- **Related ADRs**:
  - Supersedes: None
  - Related to: [ADR-0023](./0023-bilingual-localization-and-english-error-standardization.md), [ADR-0042](./0042-call-type-refactoring-and-report-obligation-protocol.md)
- **Implementation Artifacts**:
  - Primary source: `lib/locales/zh.mjs`, `lib/locales/en.mjs`
  - Test suites: `tests/plugin-lifecycle.test.mjs`
