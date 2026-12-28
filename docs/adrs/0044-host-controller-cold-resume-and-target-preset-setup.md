# ADR-0044: Host Session Controller Cold Resume and Target Preset Setup

- **Status**: Accepted
- **Date**: 2026-12-21
- **Deciders**: Architect, Engineering Team
- **Consulted**: Runtime Ops, Multi-Agent Orchestrators
- **Informed**: All Plugin Users, Downstream Subagents

---

## 1. Context and Problem Statement

### 1.1 Background & Problem Context

Cold resume of an offline session called the host agent registry directly:

```js
agents.resume({ resumeSessionId: persistenceId, agentOptions })
```

No preset setup was passed. ADR-0038 chose that narrow projection to inherit the caller's model triple, and recorded the missing preset as a residual risk. Issue #59 shows the risk was not theoretical: a resumed session kept its recorded preset id while its tool catalog collapsed. PTC sessions dropped from 56 tools to the single `run_code` entry, standard sessions lost `bash`, `read`, `edit`, `grep`, `subagent`, and `skill`, and later calls failed with `unknown tool "bash"`. Restarting the host and opening the session from the UI recovered it because the host path composes the preset.

DeepSeek Harness exposes the public service method `sessionController.resolveAgent(sessionId)`. It owns live-agent reuse, writer and subagent checks, preset lookup from the resumed session, `composeAgent`, and `agents.resume({ ..., setup })`. The plugin bypassed that path.

A second silent failure existed in `resolvePresetSetup`: `agentPresets.mount` and `agentPresets.composeFrom` failures were logged at debug level and returned, producing an agent without the requested preset.

### 1.2 Architectural Forces & Constraints

- **Target Identity**: a cold-resumed session must mount its own recorded preset, never the caller's preset.
- **Fail Closed**: a resume that cannot equip the target must fail with a visible error instead of leaving a partially equipped agent resident.
- **Host Ownership**: preset composition and resume bookkeeping belong to the host controller; mirroring them in the plugin drifts from host behavior.
- **Runtime Compatibility**: the plugin still declares support for hosts that predate the public `resolveAgent` method, so a capability-gated fallback is required.

---

## 2. Decision Drivers

- Driver 1: keep the target session's recorded preset and tool catalog across cold resume.
- Driver 2: stop duplicating host preset composition and resume ownership checks.
- Driver 3: surface failed resume and preset setup instead of degrading silently.
- Driver 4: preserve compatibility with hosts that expose no `sessionController.resolveAgent`.

---

## 3. Considered Options

### Option 1: Compose the Preset in the Plugin
- **Description**: Read the target's preset id and call `composeAgent` or `agentPresets.mount` before `agents.resume`.
- **Pros**: Keeps the existing resume call shape.
- **Cons**: Reaches into private controller members, repeats host ownership and writer semantics, and can mount the caller's preset when the target's preset is not resolved.

### Option 2: Host Controller Only
- **Description**: Always call `sessionController.resolveAgent` and delete the direct resume path.
- **Pros**: Simplest happy path and exact host behavior.
- **Cons**: Breaks hosts on older Harnesses that do not publish the method, outside the declared compatibility range.

### Option 3 (Chosen): Host-First Resume with Explicit Failure and Legacy Fallback
- **Description**: Call `sessionController.resolveAgent(persistenceId)` when available. On success use the returned agent. On `session/not-found`, keep the existing prefix matching and `TargetNotFound` outcome. On any other error, throw `[ResumeFailed]` instead of retrying a preset-less resume. Direct `agents.resume` with the ADR-0038 model triple exists only when the host has no `resolveAgent`. Preset mount and compose failures in `resolvePresetSetup` log a warning and propagate.
- **Pros**: Target preset, ownership, and setup come from the host; failures are visible; older hosts keep working.
- **Cons**: Two resume branches with different model-option behavior remain in the code.

---

## 4. Decision Outcome

**Chosen Option**: Option 3 — Host-First Resume with Explicit Failure and Legacy Fallback.

### 4.1 Core Invariants

1. **Invariant 1 (Host-First Resume)**: an offline target resolves through `sessionController.resolveAgent(persistenceId)` whenever that method exists.
2. **Invariant 2 (Target Preset Only)**: the resume path never composes or mounts a preset from caller state.
3. **Invariant 3 (No Silent Fallback)**: a host resume error other than `session/not-found` becomes `[ResumeFailed]`; the plugin does not retry through bare `agents.resume`.
4. **Invariant 4 (Capability-Gated Legacy Path)**: bare `agents.resume` with the ADR-0038 model triple runs only when the host exposes no `resolveAgent`.
5. **Invariant 5 (Visible Setup Failure)**: `agentPresets.mount` and `agentPresets.composeFrom` failures log a warning and reject; no agent is returned half-equipped.

### 4.2 Verification

- Unit tests cover controller-first resume, non-not-found failure without fallback, `session/not-found` mapping to `TargetNotFound`, and legacy fallback when the controller is absent.
- Gateway tests assert `mount` and `composeFrom` failures reject and log a warning.
- On a real Harness 0.3.0-rc.4 profile, a cold-resumed standard session exposes 37 tools matching the live session; a control bare `agents.resume` exposes 6 plugin tools only.
- `npm run verify` passes.

---

## 5. Consequences

### 5.1 Positive

- Cold resume keeps the target's preset tool catalog and prompt behavior.
- Plugin no longer reimplements preset composition or resume ownership rules.
- Failed resume and setup surface as errors instead of silent tool loss.

### 5.2 Negative

- Host resume governs model options; ADR-0038's caller model-triple inheritance now applies only to the legacy fallback branch.
- Two resume branches must stay covered by tests.

### 5.3 Risks

- A future host may change the `resolveAgent` return shape or error codes. The parser should be revisited with each Harness compatibility range update.

---

## 6. Compliance & Maintenance

- **Unit and Contract Tests**: `tests/session-directory.test.mjs`, `tests/dsh-host-gateway.test.mjs`, `tests/i18n.test.mjs`.
- **Live Verification**: Harness 0.3.0-rc.4 cold resume tool-count comparison recorded for issue #59.
- Checklist:
  - [x] Offline resume prefers the host controller.
  - [x] Non-not-found host resume failure does not fall back to bare resume.
  - [x] Gateway setup failures propagate with a warning.
  - [x] `[ResumeFailed]` is listed in ADR-0023's canonical error codes.

---

## 7. Status History & Related Artifacts

- **2026-12-21**: Accepted with the issue #59 fix.
- **Related ADRs**:
  - Amends: [ADR-0038](./0038-cold-resume-model-inheritance.md)
  - Related to: [ADR-0036](./0036-target-acceptance-causal-verification-and-structured-error-contract.md), [ADR-0037](./0037-host-runtime-compatibility-contract.md), [ADR-0043](./0043-cordis-4.2-host-api-compatibility.md)
- **Implementation Artifacts**:
  - Primary source: `lib/session-directory.mjs`, `lib/dsh-host-gateway.mjs`
  - Test suites: `tests/session-directory.test.mjs`, `tests/dsh-host-gateway.test.mjs`
