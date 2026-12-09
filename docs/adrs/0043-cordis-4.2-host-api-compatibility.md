# ADR-0043: Cordis 4.2 Host API Compatibility for Root Context, Prompt Sections, and Session Lifecycle Events

- **Status**: Accepted
- **Date**: 2026-12-09
- **Deciders**: Architect, Engineering Team
- **Consulted**: Runtime Ops, Plugin Ecosystem Maintainers
- **Informed**: All Plugin Users, Downstream Subagents

---

## 1. Context and Problem Statement

### 1.1 Background & Problem Context

Version 0.1.12 activated cleanly on hosts built against Cordis 4.0.x and stopped activating on DeepSeek Harness 0.2.3-alpha.4, which composes Cordis 4.2.0-alpha.3. The settings page reported `cannot get property "root" without inject` and every capability disappeared: zero tools registered, no prompt section, no telemetry route, no lifecycle cleanup.

The 4.2 line removed the string property `ctx.root`. The root context is now published under a global symbol, `ctx[Symbol.for('cordis.root')]` with `Context.root` naming that symbol. Three reads in `apply` and in `lib/dsh-host-gateway.mjs` used the removed string property, so activation aborted at the first one and the guarded reads behind it never executed.

Two further contract changes degraded capability silently once activation was restored, because the old calls were guarded by capability checks that turned them into no-ops:

- `systemPrompt.add(name, provider, { order })` was replaced by `systemPrompt.section({ name, order, text })`. The usage section that teaches the model the cross-session tool contract stopped being injected.
- Session lifecycle event names changed from `session/archive`, `session/remove`, and `session/dispose` to `session/disposed`, `workspace/session-archived`, and `api-session/removed`, with different payload shapes. Cordis 4.2 also dropped the `dispose` event entirely. Stale sessions were never removed from the in-memory call ledger.

The activation failure reproduced only against the real host composition. Mock contexts returned the string property and stayed green.

### 1.2 Architectural Forces & Constraints

- **Host Strictness Variance**: the Cordis 4 context proxy refuses undeclared property reads. A removed property is indistinguishable from an undeclared one, and both abort activation at the read site.
- **Total, Quiet Failure**: one throw in `apply` removes every capability at once; host stderr and the plugin page are the only signals.
- **Version Skew**: the shipped composition and the locally installed harness checkout can carry different Cordis builds, so an inspection of one tree does not prove what the running process loaded.
- **Graceful Degradation**: optional prompt and lifecycle contributions must never block activation on a host that does not offer them.

---

## 2. Decision Drivers

- Driver 1: Resolve the root context across Cordis 4.0 and 4.2 without weakening the declared-service contract.
- Driver 2: Restore the prompt section and lifecycle cleanup on 4.2 hosts while remaining a no-op on older hosts.
- Driver 3: Keep every optional contribution behind a guard that degrades instead of aborting activation.

---

## 3. Considered Options

### Option 1: Declare `root` in `inject`
- **Description**: Add `root` to the plugin `inject` list so the proxy admits the read.
- **Pros**: Smallest textual change.
- **Cons**: `root` is not a service. Declaring it makes the fiber wait for a provider that never appears, converting an activation crash into a permanent pending state.

### Option 2: Read the Root Symbol Directly
- **Description**: Replace `ctx.root` with `ctx[Symbol.for('cordis.root')]` at each site.
- **Pros**: Exact match for the 4.2 contract.
- **Cons**: Breaks every host still on Cordis 4.0, which publishes only the string property.

### Option 3 (Chosen): Version-Tolerant Root Resolver plus Dual-Registration Guards
- **Description**: Add `resolveRootContext(ctx)` to the workspace domain primitives: read the global root symbol first, fall back to the string property, return null when neither resolves. Route the root reads through it. Register prompt sections through `section` when present and keep `add` as the fallback. Subscribe to both the old and the new lifecycle event names through individual `try` guards, and replace the `dispose` listener with a Cordis effect cleanup function.
- **Pros**: One seam owns the version tolerance; unknown event names and missing services degrade to a no-op; activation succeeds on both host generations.
- **Cons**: Two registration paths to exercise, and the lifecycle payload normalizer must accept three shapes.

---

## 4. Decision Outcome

**Chosen Option**: Option 3 — Version-Tolerant Root Resolver plus Dual-Registration Guards.

### 4.1 Core Architectural Invariants

1. **Invariant 1 (Root Resolution Seam)**: every root context read goes through `resolveRootContext`. Direct `ctx.root` reads are forbidden because the property is absent on Cordis 4.2 and throwing on Cordis 4.0 when undeclared.
2. **Invariant 2 (Root Is Not a Service)**: `root` never appears in `inject`. The resolver returns null and callers skip the contribution instead.
3. **Invariant 3 (Dual Prompt Registration)**: prompt availability is expressed with `systemPrompt.section` when offered and `systemPrompt.add` otherwise. Neither path may throw for an unknown host.
4. **Invariant 4 (Lifecycle Event Tolerance)**: lifecycle subscriptions are attempted per event name and skipped when the host rejects the name. Payload normalization accepts a session id, a session object, and a `{ sessionId }` request.
5. **Invariant 5 (Effect-Owned Teardown)**: plugin teardown tasks run through `ctx.effect`, because Cordis 4.2 no longer dispatches a `dispose` event.

### 4.2 Verification

- Activation against an extracted Cordis 4.2.0-alpha.3 app registers six tools, one prompt section, and two prompt contexts.
- The 4.0.2 loader path still activates the plugin, proving the fallback branch.
- On the live desktop host, `session_query` and `board_list` answer, and the collaboration section appears in the assembled system prompt.
- Full `npm run verify` suite passes.

## 5. Consequences

### 5.1 Positive

- Activation survives both Cordis generations with one code path.
- Prompt and ledger behavior no longer regress silently when event or prompt APIs change.

### 5.2 Negative

- The dual registration paths and the three-shape payload normalizer add surface that future releases must keep aligned.

### 5.3 Risks

- A future Cordis release can move the root symbol again. The resolver is the single place to update.
