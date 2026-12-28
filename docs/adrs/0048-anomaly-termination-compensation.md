# ADR-0048: Anomaly Termination Compensation and Ledger Settlement Boundary

- **Status**: Accepted
- **Date**: 2026-12-09
- **Deciders**: Core Contributors
- **Consulted**: QA
- **Informed**: All Plugin Users, Downstream Subagents

---

## 1. Context and Problem Statement

### 1.1 Background & Problem Context

ADR-0042 引入未结任务账本后，task_soft 与 task_hard 调用会写入待办队列，只有 task_report 才按 caller/target 配对结算。本 PR 的初稿在会话错误分支终止时只调用 settleSession：该方法仅把缓冲区记录的状态改为 settled，完全不触碰待办队列；而发起方等待的正是按目标会话读取的这份待办。结果是发起方一直盲等，目标名下的待办永不消失，协作图长期挂着一条不会收敛的调用连线。

初稿同样没有任何通知动作，发起方无从得知目标已异常终止；finalizeLedger 内还存在只写注释不写语句的 for 循环，文件顶部另有未使用的导入。这些痕迹说明该路径在初稿中从未被真实执行，账面全绿掩盖了补偿机制的空转。

### 1.2 Architectural Forces & Constraints

- **权责边界**：清账只能解决账本一致性，不能替目标生成 task_report。伪造回执会把异常终止伪装成任务完成，污染发起方的汇报义务判断。
- **知情权**：发起方需要一条能唤醒自己的通报，否则只能依赖超时或反复读板猜测目标已终止。
- **权威唯一**：待办队列与缓冲区状态的清理必须收敛到 cleanupSession 单入口，不能在两处各自修补。
- **事件时序**：agent/error 由宿主在 throwError 中先 emit 再 throw，载荷携带 agent、turn、step、error；回调同步读 agent.lastError 可能仍是 undefined，只能使用载荷里的 error。
- **终止形态区分**：用户主动中止走 turn/end aborted，cause 非空；补偿不得吞掉这类正常控制流。
- **双语与零痕迹**：通知文案走 zh/en 双语键，键集必须一致；实现不留死代码与未使用导入。

---

## 2. Decision Drivers

- Driver 1: 让发起方在目标异常终止后获得确定性的知情路径，消除盲等。
- Driver 2: 不伪造 task_report，保持账本语义与汇报义务判断可信。
- Driver 3: 清账与通知都走既有权威入口，避免第二套结算逻辑。
- Driver 4: 只覆盖 error 分支，避免把用户主动中止误判为故障。
- Driver 5: 插件只做透传管道，不对宿主错误做归因或改写。

---

## 3. Considered Options

### Option 1: 以 task_report 形式补发一条回执
- **Description**: 目标异常后代替目标向发起方发送 callType 为 task_report 的消息，让既有配对逻辑自然清账。
- **Pros**: 复用现有结算路径，账本立即收敛。
- **Cons**: 把异常终止伪装成任务完成，发起方的汇报义务被错误解除，且无法区分目标完成与目标崩溃。

### Option 2: 只清账不通知
- **Description**: finalizeLedger 仅调用 cleanupSession 清掉待办与缓冲区记录。
- **Pros**: 实现最小，账本不再悬挂。
- **Cons**: 发起方仍然盲等，知情权缺失，违背状态透明。

### Option 3 (Chosen): 清账前逐发起方单播通报，失败时黑板兜底
- **Description**: 先从账本取出该会话名下全部待办，按发起方去重，为每个发起方构造一条 notice 单播；投递完成后再调用 cleanupSession 统一清账。发起方不在内存或投递失败时，把同一文案写入 report:fallback 主题。
- **Pros**: 账本收敛与知情权同时满足；不伪造回执；复用原生消息构造与分发，按目标状态自动选 steer 或 followup。
- **Cons**: 通知发生在错误路径上，必须依赖 callId 去重与冷却时间窗防止重复打扰；黑板兜底需要发起方下次读板才能看到。

---

## 4. Decision Outcome

**Chosen Option**: Option 3 — 清账前单播通报，失败时黑板兜底。

### 4.1 Core Architectural Principles & Invariants

1. **控制权与知情权解耦**：清账不等于替目标补回执。补偿动作只清账、只通报，绝不生成 task_report 记录，也不改变任何一方的汇报义务。
2. **状态透明优先**：通报通过 steer 或 followup 唤醒发起方，正文明确写入这是异常终止通报、不构成任务回执、不要当 task_report 结算，不用伪造记录换取可见性。
3. **软硬权责分流**：正常路径保持 task_soft 与 task_hard 的语义分离；异常路径不区分调用类别，统一按目标会话清理其名下全部待办，并由 cleanupSession 一并结算缓冲区。
4. **补偿面只覆盖 error 分支**：仅 agent/error 触发；用户主动中止、blocked、max-tokens、interrupted、forked 均不触发。
5. **插件只做管道**：错误经 classifyError 原样透传 category、code 与 message，不归因、不猜测根因、不改写宿主错误文本。
6. **幂等**：已通报的 callId 进入集合去重，同一会话的重复 error 不重复通知；5 秒时间窗仅作为无 callId 脏记录的兜底判据。本次没有待办则不发送任何通报，但仍清账。

### 4.2 System Architecture & Topology

```
A --task_soft/task_hard--> B (pending ledger)
B --agent/error{agent,turn,step,error}--> AnomalyCompensation.finalizeLedger
  1. getPendingTasksForSession(B)
  2. classifyError(error) -> notice text (zh/en)
  3. per callerSessionId: resolve agent -> buildNativeUserMessage -> dispatchNativeMessage
     resolve or dispatch failed -> boardStore.post(topic=report:fallback)
  4. cleanupSession(B)  // pending + buffer
```

### 4.3 Interface & Protocol Contracts

- 监听：ctx.on('agent/error', ({ agent, error }) => ...)，sessionId 取 resolveAgentSessionId(agent)，为空直接返回；turn 与 step 虽在载荷中，但补偿路径用不到。
- 补偿入口：finalizeLedger(targetSessionId, error, agent)；同步执行，先读账本，再通知，最后在 finally 中调用 cleanupSession。只要账本读取成功，无论是否存在未通报待办，finally 都会清账；账本读取失败时直接返回，因为没有可信的清理对象。
- 通知载荷：buildNativeUserMessage({ rawMessage, form: 'notice', callerSessionId: 目标ID, callerTitle: 目标标题, callType: 'notice' })，投递用 dispatchNativeMessage。
- 文案键：messages.anomalyTerminationNotice({ targetSessionId, targetTitle, callTypes, category, code, message })，zh/en 键集一致。
- 兜底帖：topic 为 report:fallback，tags 为 report 与 fallback，status 为 active，metadata 携带 targetSessionId、callerSessionId、callId 集合与 crashedError。
- **兜底帖跨工作区可见（刻意决策）**：兜底帖 scope 固定为 global，且不带 authorWorkspace，与 ADR-0003 的默认工作区隔离存在张力。发起方与目标可能不在同一工作区，这条帖子是通报而不是回执，按工作区隔离会让最需要它的发起方看不到；显式 global 是知情权优先下的刻意选择，不是遗漏。

---

## 5. Consequences

### 5.1 Positive Consequences (Benefits)

- 发起方在目标异常终止后收到一条可唤醒的通报，不再依赖超时轮询。
- 待办队列与缓冲区通过 cleanupSession 单入口收敛，不再出现悬挂待办。
- task_report 语义保持纯净，汇报义务不会被异常路径错误解除。
- 文案双语可控，错误信息原样透传，便于排查。

### 5.2 Negative Consequences (Tradeoffs & Mitigations)

- 通知增加一次跨会话投递成本，且发生在错误路径上。
  - *Mitigation*: 只在存在未通报待办时投递；按发起方聚合，避免每条待办一条消息。
- 发起方离线时只能落黑板。
  - *Mitigation*: report:fallback 显式带 status 与 createdAtMs，保证默认读板可见；metadata 保留 callId 便于追溯。
- 已通知集合有内存上限。
  - *Mitigation*: 上限 1000，超出淘汰最早条目；时间窗冷却仅用于无 callId 记录。

### 5.3 Neutral & Operational Shifts

- 新增异常终止通报文案与 report:fallback 记录，运维读板时会看到补偿留痕。
- canonicalSessionId 由模块私有改为导出，调用方解析发起方 Agent 时与目标解析共用同一规范化口径。

---

## 6. Compliance, Validation & Verification

### 6.1 Automated Verification Suite

- **Unit / Contract Tests**: 全量套件 node tests/run-all.mjs；回归覆盖通知投递、账本清理、重复触发去重与黑板兜底。
- **Integration / Smoke Tests**: 以 mock Agent 触发 agent/error，断言 received 中出现 notice 形态消息且账本清空。
- **Fault Injection / Boundary Tests**: 发起方不可达时断言 report:fallback 条目；空 sessionId 静默返回且不触碰账本；无待办时不发送任何通报但仍清账；error 为空时以 classifyError 的默认归因（category=RUNTIME、code=TURN_ERROR）照常成文通报。

### 6.2 Code Review & Maintenance Checklist

- [ ] 补偿路径是否只调用一次 cleanupSession，且未新增 task_report 记录。
- [ ] agent/error 回调是否使用载荷 error，而非 agent.lastError。
- [ ] 通知文案是否同时更新 zh/en 键，且不含归因表述。
- [ ] 是否保留 aborted 分支不触发补偿的边界。

---

## 7. Status History & Related Artifacts

- **2026-12-09**: Proposed and accepted following implementation review.
- **Related ADRs**:
  - Supersedes: None
  - Related to: ADR-0042, ADR-0046, ADR-0016
- **Implementation Artifacts**:
  - Primary source: `lib/anomaly-compensation.mjs`, `index.mjs`
  - Supporting: `lib/call-telemetry.mjs`, `lib/native-message-transport.mjs`, `lib/locales/zh.mjs`, `lib/locales/en.mjs`
  - Test suites: `node tests/run-all.mjs`
