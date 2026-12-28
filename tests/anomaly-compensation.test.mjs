/**
 * ADR-0048 异常终止补偿回归测试。
 *
 * 覆盖通知投递、按发起方聚合、账本与缓冲区收敛、callId 去重、无 callId 冷却窗、
 * 发起方离线/投递失败的黑板兜底，以及 agent/error 监听与主动中止的边界。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { AnomalyCompensation } from '../lib/anomaly-compensation.mjs';
import { CallTelemetryRingBuffer } from '../lib/call-telemetry.mjs';
import { getCatalog } from '../lib/locales/index.mjs';
import { apply } from '../index.mjs';
import { assertNativeUserMessage, createMockAgent, silentLogger } from './helpers/mock-agent.mjs';

const FIXED_NOW = 1_700_000_000_000;

function createRecordingLogger() {
  const entries = [];
  const record = (level) => (message) => entries.push({ level, message });
  return { entries, debug: record('debug'), info: record('info'), warn: record('warn'), error: record('error') };
}

function createBoardRecorder() {
  const posts = [];
  return {
    posts,
    post(record) {
      posts.push(record);
      return record;
    }
  };
}

function createAgentsService(agents = []) {
  const byId = new Map(agents.map(agent => [agent.id, agent]));
  return {
    get(id) {
      return byId.get(id) || null;
    },
    list() {
      return Array.from(byId.values());
    }
  };
}

function createCtx(agentsService) {
  return {
    agents: agentsService,
    get(name) {
      return name === 'agents' ? agentsService : undefined;
    }
  };
}

function enqueueTask(telemetry, { callId, caller, target, callType = 'task_soft' }) {
  return telemetry.record({
    id: callId,
    callerSessionId: caller,
    targetSessionId: target,
    callType,
    messagePayload: 'payload-' + callId
  });
}

function noticeText(agent) {
  assert.equal(agent.received.length, 1, '发起方应恰好收到一条通报');
  const message = agent.received[0].msg;
  assertNativeUserMessage(message);
  return message.content[0].text;
}

test('finalizeLedger: 按发起方聚合单播，先通知后统一清账', () => {
  const telemetry = new CallTelemetryRingBuffer(200);
  enqueueTask(telemetry, { callId: 'call-1', caller: 'session-caller-1', target: 'session-target-1' });
  enqueueTask(telemetry, { callId: 'call-2', caller: 'session-caller-1', target: 'session-target-1', callType: 'task_hard' });

  const cleanupCalls = [];
  const realCleanup = telemetry.cleanupSession.bind(telemetry);
  telemetry.cleanupSession = (sessionId, action) => {
    cleanupCalls.push(sessionId);
    return realCleanup(sessionId, action);
  };

  const caller = createMockAgent('session-caller-1', { title: 'Captain' });
  const target = createMockAgent('session-target-1', { title: 'Worker' });
  const board = createBoardRecorder();
  const logger = createRecordingLogger();
  const comp = new AnomalyCompensation(telemetry, logger, {
    ctx: createCtx(createAgentsService([caller, target])),
    config: { locale: 'zh' },
    boardStore: board,
    now: () => FIXED_NOW
  });

  comp.finalizeLedger('session-target-1', new Error('boom from payload'), target);

  const text = noticeText(caller);
  assert.match(text, /\[异常终止通报\]/);
  assert.match(text, /session-target-1/);
  assert.match(text, /boom from payload/);
  assert.match(text, /不构成任务回执/);
  assert.match(text, /不要当 task_report 结算/);
  assert.match(text, /原调用类别: task_soft、task_hard/);

  assert.deepEqual(cleanupCalls, ['session-target-1'], '一次补偿只允许调用一次 cleanupSession');
  assert.equal(telemetry.getPendingTasksForSession('session-target-1').length, 0, '待办队列必须清空');
  const records = telemetry.query({ sessionId: 'session-target-1', limit: 50, crossWorkspace: true });
  assert.equal(records.length, 2);
  assert.ok(records.every(record => record.status === 'settled'), '缓冲区记录必须级联落定');
  assert.ok(
    !telemetry.query({ limit: 50, crossWorkspace: true }).some(record => record.callType === 'task_report'),
    '补偿不得伪造 task_report 记录'
  );
  assert.equal(board.posts.length, 0, '发起方可达时不得写黑板');
});

test('finalizeLedger: 多发起方各一条通报，裸 uuid 按规范 ID 解析', () => {
  const telemetry = new CallTelemetryRingBuffer(200);
  enqueueTask(telemetry, { callId: 'call-bare', caller: 'caller-bare', target: 'session-target-1' });
  enqueueTask(telemetry, { callId: 'call-other', caller: 'session-caller-2', target: 'session-target-1', callType: 'task_hard' });

  const bareAgent = createMockAgent('session-caller-bare', { title: 'Bare Caller' });
  const otherAgent = createMockAgent('session-caller-2', { title: 'Other Caller' });
  const target = createMockAgent('session-target-1', { title: 'Worker' });
  const comp = new AnomalyCompensation(telemetry, createRecordingLogger(), {
    ctx: createCtx(createAgentsService([bareAgent, otherAgent, target])),
    config: { locale: 'zh' },
    boardStore: createBoardRecorder(),
    now: () => FIXED_NOW
  });

  comp.finalizeLedger('session-target-1', { code: 'TIMEOUT_T1', message: 'handshake timed out' }, target);

  const bareText = noticeText(bareAgent);
  const otherText = noticeText(otherAgent);
  assert.match(bareText, /原调用类别: task_soft/);
  assert.match(bareText, /失败码: TIMEOUT_T1/);
  assert.match(bareText, /错误类别: TIMEOUT/);
  assert.doesNotMatch(bareText, /task_hard/);
  assert.match(otherText, /原调用类别: task_hard/);
  assert.doesNotMatch(otherText, /task_soft/);
  assert.equal(telemetry.getPendingTasksForSession('session-target-1').length, 0);
});

test('finalizeLedger: 已通报 callId 不重复发送，无 callId 脏记录走 5 秒冷却窗', () => {
  const caller = createMockAgent('session-caller-1');
  const target = createMockAgent('session-target-1');
  const agents = createAgentsService([caller, target]);
  const pending = [{ callId: 'call-1', callerSessionId: 'session-caller-1', targetSessionId: 'session-target-1', callType: 'task_soft', timestamp: 0 }];
  const stub = { getPendingTasksForSession: () => pending, cleanupSession: () => 0 };
  const dedupe = new AnomalyCompensation(stub, createRecordingLogger(), {
    ctx: createCtx(agents),
    config: { locale: 'zh' },
    boardStore: createBoardRecorder(),
    now: () => FIXED_NOW
  });

  dedupe.finalizeLedger('session-target-1', new Error('first'), target);
  dedupe.finalizeLedger('session-target-1', new Error('second'), target);
  assert.equal(caller.received.length, 1, '同一 callId 的重复 error 不得重复通报');

  let clock = 10_000;
  const dirtyCaller = createMockAgent('session-caller-dirty');
  const dirtyTarget = createMockAgent('session-target-dirty');
  const dirtyStub = {
    getPendingTasksForSession: () => [
      { callerSessionId: 'session-caller-dirty', targetSessionId: 'session-target-dirty', callType: 'task_soft', timestamp: 0 }
    ],
    cleanupSession: () => 0
  };
  const cooldown = new AnomalyCompensation(dirtyStub, createRecordingLogger(), {
    ctx: createCtx(createAgentsService([dirtyCaller, dirtyTarget])),
    config: { locale: 'zh' },
    boardStore: createBoardRecorder(),
    now: () => clock
  });

  cooldown.finalizeLedger('session-target-dirty', new Error('dirty-1'), dirtyTarget);
  cooldown.finalizeLedger('session-target-dirty', new Error('dirty-2'), dirtyTarget);
  assert.equal(dirtyCaller.received.length, 1, '冷却窗内的重复 error 不得重复通报');
  clock += 5000;
  cooldown.finalizeLedger('session-target-dirty', new Error('dirty-3'), dirtyTarget);
  assert.equal(dirtyCaller.received.length, 2, '超过冷却窗后无 callId 的记录允许再次通报');
});

test('finalizeLedger: 残留待办即使 callId 已通报也必须在 finally 中清账', () => {
  const caller = createMockAgent('session-caller-1');
  const target = createMockAgent('session-target-1');
  const pending = [
    { callId: 'call-stuck', callerSessionId: 'session-caller-1', targetSessionId: 'session-target-1', callType: 'task_soft', timestamp: 0 }
  ];
  let cleanupCalls = 0;
  let ledgerDrained = false;
  const stub = {
    getPendingTasksForSession() {
      return ledgerDrained ? [] : pending.slice();
    },
    cleanupSession() {
      cleanupCalls += 1;
      if (cleanupCalls === 1) throw new Error('cleanup down');
      ledgerDrained = true;
    }
  };
  const logger = createRecordingLogger();
  const comp = new AnomalyCompensation(stub, logger, {
    ctx: createCtx(createAgentsService([caller, target])),
    config: { locale: 'zh' },
    boardStore: createBoardRecorder(),
    now: () => FIXED_NOW
  });

  comp.finalizeLedger('session-target-1', new Error('first'), target);
  assert.equal(caller.received.length, 1, '首轮必须发出通报');
  assert.equal(ledgerDrained, false, '首轮 cleanup 抛错应模拟残留待办');
  assert.ok(logger.entries.some(entry => entry.message.includes('Ledger cleanup failed')));

  comp.finalizeLedger('session-target-1', new Error('second'), target);
  assert.equal(caller.received.length, 1, '已通报 callId 不得重复发送');
  assert.equal(ledgerDrained, true, '没有新待办时残留账本也必须在 finally 中清空');
  assert.equal(cleanupCalls, 2);
});

test('finalizeLedger: 发起方不在内存时落 report:fallback 黑板', () => {
  const telemetry = new CallTelemetryRingBuffer(200);
  enqueueTask(telemetry, { callId: 'call-1', caller: 'session-ghost', target: 'session-target-1' });
  const target = createMockAgent('session-target-1', { title: 'Worker' });
  const board = createBoardRecorder();
  const logger = createRecordingLogger();
  const comp = new AnomalyCompensation(telemetry, logger, {
    ctx: createCtx(createAgentsService([target])),
    config: { locale: 'zh' },
    boardStore: board,
    now: () => FIXED_NOW
  });

  comp.finalizeLedger('session-target-1', new Error('crash'), target);

  assert.equal(board.posts.length, 1, '发起方不可达时必须黑板兜底');
  const post = board.posts[0];
  assert.equal(post.topic, 'report:fallback');
  assert.deepEqual(post.tags, ['report', 'fallback']);
  assert.equal(post.status, 'active');
  assert.equal(post.createdAtMs, FIXED_NOW);
  assert.equal(post.scope, 'global');
  assert.equal(post.authorSessionId, 'session-target-1');
  assert.equal(post.authorTitle, 'Worker');
  assert.equal(post.metadata.targetSessionId, 'session-target-1');
  assert.equal(post.metadata.callerSessionId, 'session-ghost');
  assert.deepEqual(post.metadata.callIds, ['call-1']);
  assert.equal(post.metadata.crashedError.category, 'RUNTIME');
  assert.match(post.content, /\[异常终止通报\]/);
  assert.match(post.content, /不构成任务回执/);
  assert.equal(telemetry.getPendingTasksForSession('session-target-1').length, 0, '兜底后账本仍须清空');
  assert.ok(logger.entries.some(entry => entry.level === 'debug' && entry.message.includes('not live')));
});

test('finalizeLedger: 单播投递抛错时改投黑板，账本仍在 finally 中收敛', () => {
  const telemetry = new CallTelemetryRingBuffer(200);
  enqueueTask(telemetry, { callId: 'call-1', caller: 'session-caller-1', target: 'session-target-1', callType: 'task_hard' });
  const caller = createMockAgent('session-caller-1', { shouldFail: true });
  const target = createMockAgent('session-target-1');
  const board = createBoardRecorder();
  const logger = createRecordingLogger();
  const comp = new AnomalyCompensation(telemetry, logger, {
    ctx: createCtx(createAgentsService([caller, target])),
    config: { locale: 'zh' },
    boardStore: board,
    now: () => FIXED_NOW
  });

  comp.finalizeLedger('session-target-1', new Error('crash'), target);

  assert.equal(caller.received.length, 0, '投递失败不应产生半截消息');
  assert.equal(board.posts.length, 1, '投递失败必须改投黑板');
  assert.equal(board.posts[0].topic, 'report:fallback');
  assert.ok(logger.entries.some(entry => entry.level === 'debug' && entry.message.includes('falling back to the board')));
  assert.equal(telemetry.getPendingTasksForSession('session-target-1').length, 0);
  const records = telemetry.query({ sessionId: 'session-target-1', limit: 50, crossWorkspace: true });
  assert.ok(records.every(record => record.status === 'settled'));
});

test('finalizeLedger: 空会话 ID 不触账本，无待办不发送任何消息', () => {
  const caller = createMockAgent('session-caller-1');
  const target = createMockAgent('session-target-1');
  let lookups = 0;
  const throwing = {
    getPendingTasksForSession() {
      lookups += 1;
      throw new Error('ledger down');
    },
    cleanupSession() {
      throw new Error('cleanup must not run after a failed lookup');
    }
  };
  const logger = createRecordingLogger();
  const board = createBoardRecorder();
  const comp = new AnomalyCompensation(throwing, logger, {
    ctx: createCtx(createAgentsService([caller, target])),
    config: { locale: 'zh' },
    boardStore: board,
    now: () => FIXED_NOW
  });

  assert.doesNotThrow(() => comp.finalizeLedger('', new Error('x'), target));
  assert.doesNotThrow(() => comp.finalizeLedger('   ', new Error('x'), target));
  assert.equal(lookups, 0, '空会话 ID 必须在读取账本前返回');

  assert.doesNotThrow(() => comp.finalizeLedger('session-target-1', new Error('x'), target));
  assert.equal(caller.received.length, 0);
  assert.equal(board.posts.length, 0);
  assert.ok(logger.entries.some(entry => entry.message.includes('Pending task lookup failed')));

  const telemetry = new CallTelemetryRingBuffer(200);
  telemetry.record({ callerSessionId: 'session-caller-1', targetSessionId: 'session-target-1', callType: 'notice' });
  const quietLogger = createRecordingLogger();
  const quiet = new AnomalyCompensation(telemetry, quietLogger, {
    ctx: createCtx(createAgentsService([caller, target])),
    config: { locale: 'zh' },
    boardStore: board,
    now: () => FIXED_NOW
  });
  quiet.finalizeLedger('session-target-1', new Error('x'), target);
  assert.equal(caller.received.length, 0, '没有待办时不得发送通报');
  assert.equal(board.posts.length, 0);
  assert.ok(quietLogger.entries.some(entry => entry.message.includes('No unnotified pending tasks')));
});

test('finalizeLedger: error 为空用默认归因通报，黑板兜底失败仍不阻断清账', () => {
  const telemetry = new CallTelemetryRingBuffer(200);
  enqueueTask(telemetry, { callId: 'call-1', caller: 'session-caller-1', target: 'session-target-1' });
  const caller = createMockAgent('session-caller-1');
  const target = createMockAgent('session-target-1');
  const comp = new AnomalyCompensation(telemetry, createRecordingLogger(), {
    ctx: createCtx(createAgentsService([caller, target])),
    config: { locale: 'zh' },
    boardStore: createBoardRecorder(),
    now: () => FIXED_NOW
  });

  assert.doesNotThrow(() => comp.finalizeLedger('session-target-1', undefined, target));
  const text = noticeText(caller);
  assert.match(text, /失败码: TURN_ERROR/);
  assert.match(text, /失败消息: Turn execution failed with error/);
  assert.equal(telemetry.getPendingTasksForSession('session-target-1').length, 0);

  const ghostTelemetry = new CallTelemetryRingBuffer(200);
  enqueueTask(ghostTelemetry, { callId: 'call-2', caller: 'session-ghost', target: 'session-target-2' });
  const ghostTarget = createMockAgent('session-target-2');
  const failingBoard = {
    posts: [],
    post() {
      throw new Error('board down');
    }
  };
  const logger = createRecordingLogger();
  const ghostComp = new AnomalyCompensation(ghostTelemetry, logger, {
    ctx: createCtx(createAgentsService([ghostTarget])),
    config: { locale: 'zh' },
    boardStore: failingBoard,
    now: () => FIXED_NOW
  });

  assert.doesNotThrow(() => ghostComp.finalizeLedger('session-target-2', new Error('crash'), ghostTarget));
  assert.equal(ghostTelemetry.getPendingTasksForSession('session-target-2').length, 0, '黑板写入失败也必须清账');
  assert.ok(logger.entries.some(entry => entry.message.includes('Board fallback for session-ghost failed')));
});

test('anomalyTerminationNotice: zh/en 键集一致且明确不构成回执', () => {
  const params = {
    targetSessionId: 'session-target-1',
    targetTitle: 'Worker',
    callTypes: ['task_soft'],
    category: 'RUNTIME',
    code: 'TURN_ERROR',
    message: 'boom'
  };
  const zhText = getCatalog('zh').messages.anomalyTerminationNotice(params);
  const enText = getCatalog('en').messages.anomalyTerminationNotice(params);

  assert.match(zhText, /\[异常终止通报\]/);
  assert.match(zhText, /\[session-target-1\]（Worker）/);
  assert.match(zhText, /不构成任务回执/);
  assert.match(zhText, /task_report/);
  assert.match(enText, /\[Anomaly Termination Notice\]/);
  assert.match(enText, /\[session-target-1\] \(Worker\)/);
  assert.match(enText, /not a task report/i);
  assert.match(enText, /task_report/);
  for (const text of [zhText, enText]) {
    assert.match(text, /TURN_ERROR/);
    assert.match(text, /RUNTIME/);
    assert.match(text, /boom/);
  }

  const zhNoTitle = getCatalog('zh').messages.anomalyTerminationNotice({ ...params, targetTitle: params.targetSessionId });
  assert.doesNotMatch(zhNoTitle, /（session-target-1）/);
});

function createIntegrationHarness() {
  const agents = new Map();
  const tools = new Map();
  const commands = new Map();
  const promptSections = new Map();
  const contexts = new Map();
  const handlers = new Map();

  const agentsService = {
    get(id) {
      return agents.get(id) || null;
    },
    list() {
      return Array.from(agents.values());
    },
    async create() {
      throw new Error('create is not used in this harness');
    }
  };

  const ctx = {
    agents: agentsService,
    root: {
      agents: agentsService,
      get(name) {
        return name === 'agents' ? agentsService : undefined;
      }
    },
    systemPrompt: {
      add(id, getter, options) {
        promptSections.set(id, { getter, options });
      },
      context(def) {
        contexts.set(def.name, def);
      },
      getContext(name) {
        return contexts.get(name);
      }
    },
    tools: {
      register(tool) {
        tools.set(tool.name, tool);
      },
      get(name) {
        return tools.get(name);
      }
    },
    commands: {
      register(command) {
        commands.set(command.name, command);
      }
    },
    on(event, handler) {
      if (!handlers.has(event)) handlers.set(event, []);
      handlers.get(event).push(handler);
    },
    async emit(event, payload) {
      for (const handler of handlers.get(event) || []) {
        await handler(payload);
      }
    },
    logger() {
      return silentLogger;
    },
    get(name) {
      if (name === 'agents') return agentsService;
      if (name === 'workspaceRegistry') return { archivedSessionIds: new Set() };
      if (name === 'sessionTitle') return { get: (session) => ({ title: session?.title || '' }) };
      return undefined;
    }
  };

  return { ctx, agents, tools, handlers };
}

test('agent/error 集成: 使用载荷 error 触发补偿，用户主动中止不触发', async (t) => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-anomaly-'));
  const { ctx, agents } = createIntegrationHarness();
  const caller = createMockAgent('session-caller-1', { title: 'Captain' });
  const target = createMockAgent('session-target-1', { title: 'Worker' });
  const caller2 = createMockAgent('session-caller-2', { title: 'Captain Two' });
  const target2 = createMockAgent('session-target-2', { title: 'Worker Two' });
  for (const agent of [caller, target, caller2, target2]) agents.set(agent.id, agent);

  apply(ctx, {
    storagePath: path.join(tmpDir, 'board.json'),
    debounceMs: 0,
    locale: 'zh'
  });
  t.after(async () => {
    try {
      await ctx.emit('dispose');
    } catch {
      // 清理失败不影响测试结论，临时目录仍会被移除
    }
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  assert.ok(ctx.callTelemetry, 'apply 必须向上下文暴露 callTelemetry');

  ctx.callTelemetry.record({
    callerSessionId: 'session-caller-1',
    targetSessionId: 'session-target-1',
    callType: 'task_soft',
    messagePayload: 'build the feature'
  });
  target.lastError = 'stale lastError must not leak';

  await ctx.emit('agent/error', {
    agent: target,
    turn: 1,
    step: 2,
    error: { code: 'RUNTIME_BOOM', message: 'payload boom' }
  });

  const text = noticeText(caller);
  assert.match(text, /payload boom/);
  assert.match(text, /RUNTIME_BOOM/);
  assert.doesNotMatch(text, /stale lastError/, '必须使用 agent/error 载荷里的原始错误');
  assert.equal(ctx.callTelemetry.getPendingTasksForSession('session-target-1').length, 0);
  assert.ok(
    !ctx.callTelemetry.query({ limit: 50, crossWorkspace: true }).some(record => record.callType === 'task_report'),
    'agent/error 补偿不得追加 task_report'
  );

  // 用户主动中止走 turn/end aborted，不属于错误分支
  ctx.callTelemetry.record({
    callerSessionId: 'session-caller-2',
    targetSessionId: 'session-target-2',
    callType: 'task_hard',
    messagePayload: 'long running task'
  });
  await ctx.emit('turn/end', { session: target2, cause: 'aborted' });
  assert.equal(caller2.received.length, 0, '主动中止不得触发异常终止通报');
  assert.equal(ctx.callTelemetry.getPendingTasksForSession('session-target-2').length, 1, '主动中止不得清账');

  // 载荷缺少可解析 sessionId 时静默返回
  await assert.doesNotReject(ctx.emit('agent/error', { agent: {}, error: new Error('no session') }));
  assert.equal(ctx.callTelemetry.getPendingTasksForSession('session-target-2').length, 1);
});
