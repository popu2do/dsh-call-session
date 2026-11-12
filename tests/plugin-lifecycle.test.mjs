import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import pluginDefault, * as pluginExports from '../index.mjs';
const {
  name,
  inject,
  Config,
  usageSectionText,
  DISPATCHER_CONSTANTS,
  apply
} = pluginExports;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function createTempDir() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'dsh-plugin-test-'));
}

const SUPPORTED_SCHEMA_TYPES = Object.freeze(new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']));

function assertSupportedSchema(node, schemaPath = 'schema') {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node.type)) {
    throw new Error(`[JsonSchemaError] ${schemaPath}.type must be a single type string (type arrays are not supported)`);
  }
  if (node.type !== undefined && !SUPPORTED_SCHEMA_TYPES.has(node.type)) {
    throw new Error(`[JsonSchemaError] ${schemaPath}.type "${node.type}" is not a supported JSON schema scalar type`);
  }
  if (node.properties) {
    for (const [key, value] of Object.entries(node.properties)) {
      assertSupportedSchema(value, `${schemaPath}.properties.${key}`);
    }
  }
  if (node.items) assertSupportedSchema(node.items, `${schemaPath}.items`);
  if (node.oneOf) node.oneOf.forEach((sub, index) => assertSupportedSchema(sub, `${schemaPath}.oneOf[${index}]`));
}

function createMockCordisContext() {
  const tools = new Map();
  const commands = new Map();
  const promptSections = new Map();
  const eventHandlers = new Map();
  const effectDisposers = [];
  const agentsList = [];

  return {
    tools: {
      register(def) {
        if (def?.output?.schema) {
          assertSupportedSchema(def.output.schema, `${def.name}.output.schema`);
        }
        tools.set(def.name, def);
      },
      get(name) {
        return tools.get(name);
      },
      has(name) {
        return tools.has(name);
      },
      all() {
        return Array.from(tools.values());
      }
    },
    commands: {
      register(cmd) {
        commands.set(cmd.name, cmd);
      },
      get(name) {
        return commands.get(name);
      }
    },
    systemPrompt: {
      add(id, getter, options) {
        promptSections.set(id, { getter, options });
      },
      get(id) {
        return promptSections.get(id);
      },
      context(def) {
        promptSections.set(`context:${def.name}`, def);
      },
      getContext(name) {
        return promptSections.get(`context:${name}`);
      }
    },
    agents: {
      list: () => agentsList,
      get: (id) => agentsList.find(a => a.id === id),
      create: async (opts) => {
        const id = opts?.sessionId || `peer-session-${Date.now()}`;
        const peer = {
          id,
          title: opts?.title || opts?.meta?.title || '',
          status: 'idle',
          received: [],
          followup(m) { this.status = 'running'; this.received.push(m); },
          session: { id, title: opts?.title || opts?.meta?.title || '', cwd: opts?.cwd || opts?.meta?.cwd || '' }
        };
        agentsList.push(peer);
        return { agent: peer };
      }
    },
    _agentsList: agentsList,
    on(event, handler) {
      if (!eventHandlers.has(event)) {
        eventHandlers.set(event, []);
      }
      eventHandlers.get(event).push(handler);
    },
    effect(fn) {
      const disposer = fn();
      if (typeof disposer === 'function') effectDisposers.push(disposer);
      return () => {
        const index = effectDisposers.indexOf(disposer);
        if (index >= 0) effectDisposers.splice(index, 1);
      };
    },
    async emit(event, ...args) {
      const list = eventHandlers.get(event) || [];
      for (const handler of list) {
        await handler(...args);
      }
      // 模拟 cordis 4.x 的 scope 释放：effect 清理在 dispose 时执行。
      if (event === 'dispose') {
        for (const disposer of effectDisposers.splice(0)) {
          await disposer();
        }
      }
    },
    logger(name) {
      return {
        info: () => {},
        warn: () => {},
        error: () => {},
        debug: () => {}
      };
    },
    get(serviceName) {
      if (serviceName === 'logger') {
        return () => ({
          info: () => {},
          warn: () => {},
          error: () => {},
          debug: () => {}
        });
      }
      return undefined;
    }
  };
}

test('Plugin 基础元数据与配置导出规范', async () => {
  assert.equal(name, 'dsh-call-session');
  assert.deepEqual(inject, ['agents', 'tools', 'systemPrompt']);

  // Config schema 检验
  assert.ok(Config);

  // provide 服务声明导出检验
  assert.deepEqual(pluginExports.provide, ['callTelemetry', 'boardStore']);
  assert.deepEqual(pluginDefault.provide, ['callTelemetry', 'boardStore']);

  // default 导出对标
  assert.equal(pluginDefault.name, name);
  assert.deepEqual(pluginDefault.inject, inject);
  assert.equal(typeof pluginDefault.apply, 'function');
  assert.equal(typeof pluginDefault.usageSectionText, 'function');

  // DISPATCHER_CONSTANTS
  assert.ok(DISPATCHER_CONSTANTS.TARGET_WILDCARDS.has('*'));
  assert.equal(DISPATCHER_CONSTANTS.LIMITS.MIN_PREFIX_LENGTH, 8);
  assert.equal(DISPATCHER_CONSTANTS.LIMITS.MESSAGE_MAX_LENGTH, 4000);

  // 验证 types/index.d.ts 声明的全部导出与 index.mjs 运行时完全对齐，防止类型漂移
  const dtsPath = path.resolve(__dirname, '..', 'types', 'index.d.ts');
  const dtsContent = await fs.readFile(dtsPath, 'utf8');
  const exportBlock = dtsContent.match(/export\s*\{([\s\S]*?)\};/);
  assert.ok(exportBlock, 'types/index.d.ts 必须包含 export { ... } 声明块');
  const declaredExports = exportBlock[1].split(',').map(s => s.trim()).filter(Boolean);
  for (const exp of declaredExports) {
    assert.ok(exp in pluginExports, `index.mjs 必须导出 types/index.d.ts 中声明的 "${exp}"`);
  }
});

test('usageSectionText: 规范 System Prompt 段落结构与说明', () => {
  const text = usageSectionText(null, { locale: 'zh' });
  assert.ok(text.includes('## 会话协作') || text.includes('## Cross-Session Communication & Collaboration'));
  assert.ok(text.includes('session_query'));
  assert.ok(text.includes('session_call'));
  assert.ok(text.includes('session_create'));
  assert.ok(text.includes('board_post'));
  assert.ok(text.includes('board_list'));
  assert.ok(text.includes('board_clear'));
  assert.equal(text.includes('/dsh-call-session'), false);
  // 分工段落只认结构：标题以冒号收尾且同时点出 session_create 与 subagent，措辞留给人改。
  // 断言「恰好一行命中」，否则「选型要点」这类同时含两词的要点行会顶替掉被删的标题。
  const header = { zh: /^.*：(?=$)/, en: /^.*:$/ };
  for (const [locale, line] of [['zh', () => text], ['en', () => usageSectionText(null, { locale: 'en' })]]) {
    const hits = line().split('\n').filter((row) => /session_create/.test(row) && /subagent/.test(row) && header[locale].test(row));
    assert.equal(hits.length, 1, locale + ': 分工段落标题必须恰好一行点出 session_create 与 subagent');
  }
  assert.ok(text.includes('创建同级会话'));
  assert.ok(text.includes('新建会话'));
  assert.ok(text.includes('新开 session'));
  assert.ok(text.includes('平级会话'));
  assert.ok(text.includes('subagent'));
});

const CALL_TYPE_NAMES = ['task_report', 'task_soft', 'task_hard', 'notice'];

/**
 * 取出一行路由规则里，从某个意图短语起、到下一个意图短语止的片段所指向的 call_type。
 *
 * 规则行会把两种意图写在同一行：「请对方做事是派发，需要回执用 task_hard，不需要回执用 task_soft；
 * 交付自己做完的活是汇报，用 task_report」。只按标点切子句不够——分号在两种写法间摇摆，
 * 因此以 intentStops 里的下一处意图短语作为硬边界，命中的片段才算是这个意图的答案。
 *
 * @param {string} text 完整 prompt
 * @param {RegExp} intentPattern 目标意图短语
 * @param {RegExp[]} intentStops 与目标同行、属于其他意图的短语，用来截断
 * @returns {string[]} 该意图片段里出现的 call_type
 */
function routeFor(text, intentPattern, intentStops) {
  const line = text.split('\n').find(candidate => intentPattern.test(candidate));
  assert.ok(line, 'no routing rule line mentions ' + intentPattern);
  const from = line.search(intentPattern);
  let end = line.length;
  for (const stop of intentStops) {
    const scanner = new RegExp(stop.source, stop.flags.includes('g') ? stop.flags : stop.flags + 'g');
    scanner.lastIndex = from;
    const match = scanner.exec(line);
    if (match && match.index > from) end = Math.min(end, match.index);
  }
  const sliceText = line.slice(from, end);
  return CALL_TYPE_NAMES.filter(name => sliceText.includes(name));
}

test('usageSectionText: 说明派发与回执的选型依据 (Spec 054)', () => {
  const zh = usageSectionText(null, { locale: 'zh' });
  assert.ok(zh.includes('选型要点'));
  assert.ok(zh.includes('task_report') && zh.includes('不要用它发起新任务'));
  assert.ok(zh.includes('不能呼叫自身会话'));

  const en = usageSectionText(null, { locale: 'en' });
  assert.ok(en.includes('Choosing a route'));
  assert.ok(en.includes('never to dispatch new work'));
  assert.ok(en.includes('cannot call itself'));
});

test('usageSectionText: 路由规则把派发意图钉到 task_hard 或 task_soft、汇报意图钉到 task_report (Spec 054)', () => {
  // 派发：请对方做事。规则必须给出回执/不回执两种映射，且不得把 task_report 算作派发
  // 同行里必须能划出「派发」自己的片段：遇到「交付/评审」这类别的意图短语即截断
  const NEXT_INTENT = { zh: /交付自己做完的活/, en: /delivering work you finished yourself/i };
  const REVIEW_INTENT = { zh: /请求他人评审/, en: /asking someone to review/i };

  for (const [locale, intent] of [['zh', /请对方做事/], ['en', /asking someone else to do the work/i]]) {
    const dispatch = routeFor(usageSectionText(null, { locale }), intent, [NEXT_INTENT[locale], REVIEW_INTENT[locale]]);
    assert.deepEqual(dispatch.sort(), ['task_hard', 'task_soft'], locale + ': dispatch must route to task_hard and task_soft only');
    assert.ok(!dispatch.includes('task_report'), locale + ': a dispatch intent must never route to task_report');
  }

  // 汇报：交付自己做完的活。规则只能指向 task_report
  for (const [locale, intent] of [['zh', /交付自己做完的活/], ['en', /delivering work you finished yourself/i]]) {
    const report = routeFor(usageSectionText(null, { locale }), intent, [REVIEW_INTENT[locale]]);
    assert.deepEqual(report, ['task_report'], locale + ': a report intent must route to task_report');
  }

  // 请求他人评审属于派发，回归 #54 记录的事故形态：单独成句时判据是句子本身，写成「X 属于派发，不是 Y」时
  // 两个 call_type 名字同框出现，任何摘取式断言都会把它读成「评审走 task_report」，因此只校验措辞不校验摘取结果。
  const REVIEW_RULE = { zh: /请求他人评审属于派发，不是汇报/, en: /asking someone to review your work is a dispatch, not a report/i };
  for (const locale of ['zh', 'en']) {
    assert.match(usageSectionText(null, { locale }), REVIEW_RULE[locale], locale + ': a review request must be stated as a dispatch');
  }
});

test('apply: 插件初始化、工具注册与 System Prompt 挂载', async (t) => {
  const tmpDir = await createTempDir();
  t.after(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  const ctx = createMockCordisContext();
  const storagePath = path.join(tmpDir, 'board.json');

  apply(ctx, {
    storagePath,
    debounceMs: 50,
    maxCapacity: 100,
    promptSectionOrder: 120,
    locale: 'zh'
  });

  // 1. 验证 6 大核心工具是否全部成功注册
  const expectedTools = ['board_post', 'board_list', 'board_clear', 'session_call', 'session_query', 'session_create'];
  for (const toolName of expectedTools) {
    const tool = ctx.tools.get(toolName);
    assert.ok(tool, `工具 ${toolName} 必须已注册`);
    assert.equal(typeof tool.isConcurrencySafe, 'function');
    assert.equal(tool.isConcurrencySafe({}), true);
    assert.equal(typeof tool.execute, 'function');
    assert.ok(tool.parameters);
    assert.ok(tool.output?.schema);
    assert.equal(typeof tool.output?.render, 'function');
  }

  // 1b. 验证 board_list 工具 Schema 规约对齐 ADR-0011 (默认 titles_only: true 与 id 点查参数)
  const boardListTool = ctx.tools.get('board_list');
  assert.equal(boardListTool.parameters.properties.titles_only.default, true, 'titles_only 必须默认为 true');
  assert.ok(boardListTool.parameters.properties.id, '必须声明 id 可选参数');
  assert.equal(boardListTool.parameters.properties.id.type, 'string');
  assert.ok(boardListTool.parameters.properties.id.description.includes('精确检索'));
  assert.ok(boardListTool.description.includes('titles_only: true'));

  // 1c. 验证 session_create 工具反向消歧语义锚点（防止 LLM 强偏置误用 subagent）
  const sessionCreateTool = ctx.tools.get('session_create');
  assert.ok(sessionCreateTool.description.includes('创建同级会话'), '必须包含 创建同级会话 触发词');
  assert.ok(sessionCreateTool.description.includes('新建会话'), '必须包含 新建会话 触发词');
  assert.ok(sessionCreateTool.description.includes('新开 session'), '必须包含 新开 session 触发词');
  assert.ok(sessionCreateTool.description.includes('平级会话'), '必须包含 平级会话 触发词');
  assert.ok(sessionCreateTool.description.includes('不同于临时子任务 subagent'), '必须包含客观澄清表达');

  // 2. 验证 System Prompt 挂载与排序权重
  const promptItem = ctx.systemPrompt.get('dsh-call-session:usage');
  assert.ok(promptItem, '应当挂载 dsh-call-session:usage 提示词段落');
  assert.equal(promptItem.options.order, 120);
  assert.ok(promptItem.getter().includes('会话协作') || promptItem.getter().includes('Cross-Session Communication'));

  const remindContext = ctx.systemPrompt.getContext('board:remind');
  assert.ok(remindContext, '应当挂载 board:remind 上下文注入');
  assert.equal(remindContext.order, 130);
  assert.equal(typeof remindContext.text, 'function');

  // 3. 验证 Web 斜杠指令已退役 (ADR-0007 Superseded)
  const slashCmd = ctx.commands.get('dsh-call-session');
  assert.equal(slashCmd, undefined, '斜杠指令必须不再被注册');

  // 4. 验证生命周期 dispose 事件触发数据落盘与资源释放
  await ctx.emit('dispose');
});

test('apply: 重复注册工具幂等性防护 (registerSafe)', async (t) => {
  const tmpDir = await createTempDir();
  t.after(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  const ctx = createMockCordisContext();
  const storagePath = path.join(tmpDir, 'board.json');

  // 第一次挂载
  apply(ctx, { storagePath, debounceMs: 50 });
  const firstPostExecute = ctx.tools.get('board_post').execute;

  // 第二次挂载 (模拟热重载或重新初始化)
  apply(ctx, { storagePath, debounceMs: 50 });
  const secondPostExecute = ctx.tools.get('board_post').execute;

  assert.ok(secondPostExecute);
  // 原有工具应被更新而不是崩溃
  assert.equal(typeof secondPostExecute, 'function');

  await ctx.emit('dispose');
});

test('Web Slash Command (/dsh-call-session) 退役验证 (ADR-0007 Superseded)', async (t) => {
  const tmpDir = await createTempDir();
  t.after(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  const ctx = createMockCordisContext();
  const storagePath = path.join(tmpDir, 'board.json');
  apply(ctx, { storagePath, debounceMs: 50 });

  // 验证斜杠指令未被注册
  const cmd = ctx.commands.get('dsh-call-session');
  assert.equal(cmd, undefined, '斜杠指令已被退役，不得注册到 commands');

  await ctx.emit('dispose');
});

test('无 commands 依赖下的生命周期与解耦验证', async (t) => {
  const tmpDir = await createTempDir();
  t.after(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  const ctx = createMockCordisContext();
  delete ctx.commands;
  const storagePath = path.join(tmpDir, 'board.json');

  assert.doesNotThrow(() => {
    apply(ctx, { storagePath, debounceMs: 50 });
  }, '在无 commands 注入/服务存在下必须安全挂载');

  assert.equal(ctx.commands, undefined, '上下文不依赖 commands 服务');
  await ctx.emit('dispose');
});

test('六大原生工具集成执行链路 (execute 端到端测试)', async (t) => {
  const tmpDir = await createTempDir();
  t.after(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  const ctx = createMockCordisContext();
  const storagePath = path.join(tmpDir, 'board.json');
  apply(ctx, { storagePath, debounceMs: 50 });

  const caller = {
    id: 'lead-session-8888',
    title: 'Tech Lead',
    status: 'idle',
    session: { cwd: 'c:/repo' }
  };
  const worker = {
    id: 'peer-session-9999',
    title: 'Peer Developer',
    status: 'running',
    received: [],
    steer(msg) { this.received.push(msg); },
    session: { id: 'peer-session-9999', title: 'Peer Developer', cwd: 'c:/repo' }
  };
  ctx._agentsList.push(caller, worker);

  const exec = { agent: caller };

  // 1. board_post
  const postRes = await ctx.tools.get('board_post').execute({
    topic: 'milestone:m1',
    content: 'All tasks completed',
    tags: ['m1']
  }, exec);
  assert.equal(postRes.success, true);
  assert.ok(postRes.postId);

  // 2. board_list (默认 titles_only: true 摘要模式)
  const listRes = await ctx.tools.get('board_list').execute({
    topic: 'milestone:m1'
  }, exec);
  assert.equal(listRes.success, true);
  assert.equal(listRes.count, 1);
  assert.equal(listRes.titlesOnly, true, '未传 id 且未传 titles_only 时必须默认为 true');
  assert.equal(listRes.posts[0].id, postRes.postId);
  assert.equal(listRes.posts[0].content, undefined, '默认摘要模式下 posts 不包含 content');
  assert.equal(listRes.posts[0].remainingSeconds, undefined, '不输出 remainingSeconds');

  // 2a. board_list (通过 id 精确点查，智能分流为 titlesOnly: false)
  const pointRes = await ctx.tools.get('board_list').execute({
    id: postRes.postId
  }, exec);
  assert.equal(pointRes.success, true);
  assert.equal(pointRes.count, 1);
  assert.equal(pointRes.titlesOnly, false, '传入 id 时未指定 titles_only 则 titlesOnly 为 false');
  assert.equal(pointRes.posts[0].id, postRes.postId);
  assert.equal(pointRes.posts[0].content, 'All tasks completed');
  assert.equal(pointRes.posts[0].remainingSeconds, undefined);

  // 2b. board_list (通过 id 点查且显式指定 titles_only: true，显式优先)
  const pointTitlesRes = await ctx.tools.get('board_list').execute({
    id: postRes.postId,
    titles_only: true
  }, exec);
  assert.equal(pointTitlesRes.success, true);
  assert.equal(pointTitlesRes.count, 1);
  assert.equal(pointTitlesRes.titlesOnly, true);
  assert.equal(pointTitlesRes.posts[0].content, undefined);

  // 2c. board_list (列表查询显式指定 titles_only: false，显式优先)
  const fullListRes = await ctx.tools.get('board_list').execute({
    topic: 'milestone:m1',
    titles_only: false
  }, exec);
  assert.equal(fullListRes.success, true);
  assert.equal(fullListRes.count, 1);
  assert.equal(fullListRes.titlesOnly, false);
  assert.equal(fullListRes.posts[0].content, 'All tasks completed');

  // 3. session_query
  const queryRes = await ctx.tools.get('session_query').execute({
    query: 'peer'
  }, exec);
  assert.equal(queryRes.success, true);
  assert.equal(queryRes.totalCount, 1);
  assert.equal(queryRes.sessions[0].sessionId, 'peer-session-9999');
  assert.equal(queryRes.sessions[0].status, 'running');

  // 4. session_call (携带刚刚发布的 postId)
  const callRes = await ctx.tools.get('session_call').execute({
    target_session_id: 'peer-session-9999',
    message: 'Check milestone post',
    context_post_ids: [postRes.postId]
  }, exec);
  assert.equal(callRes.success, true);
  assert.equal(callRes.deliveryMode, 'steer');
  assert.equal(worker.received.length, 1);

  // 5. board_clear
  const clearRes = await ctx.tools.get('board_clear').execute({
    id: postRes.postId,
    mode: 'purge'
  }, exec);
  assert.equal(clearRes.success, true);
  assert.equal(clearRes.clearedCount, 1);

  // 6. session_create
  const createRes = await ctx.tools.get('session_create').execute({
    title: 'Lifecycle Created Peer',
    initial_message: 'Lifecycle test task'
  }, exec);
  assert.equal(createRes.success, true);
  assert.equal(createRes.title, 'Lifecycle Created Peer');
  assert.equal(createRes.status, 'running');

  await ctx.emit('dispose');
});

test('ctx.logger 接入与日志级别收敛至 debug', async (t) => {
  const tmpDir = await createTempDir();
  t.after(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  const capturedLogs = [];
  const requestedScopes = [];

  const mockLogger = {
    debug(...args) { capturedLogs.push({ level: 'debug', args }); },
    info(...args) { capturedLogs.push({ level: 'info', args }); },
    warn(...args) { capturedLogs.push({ level: 'warn', args }); },
    error(...args) { capturedLogs.push({ level: 'error', args }); }
  };

  const ctx = createMockCordisContext();
  ctx.logger = (scope) => {
    requestedScopes.push(scope);
    return mockLogger;
  };

  const storagePath = path.join(tmpDir, 'board.json');
  apply(ctx, { storagePath, debounceMs: 50 });

  // 1. 验证 ctx.logger 被以官方标准作用域 'dsh-call-session' 调用
  assert.ok(requestedScopes.includes('dsh-call-session'), '必须请求 dsh-call-session 作用域 logger');

  // 2. 验证生命周期中的启动、工具注册、斜杠注册日志已触发
  assert.ok(capturedLogs.length > 0, '应当记录生命周期日志');

  // 3. 验证所有生命周期日志均为 debug 级别，避免输出日志干扰
  const nonDebugLogs = capturedLogs.filter(l => l.level !== 'debug');
  assert.equal(nonDebugLogs.length, 0, '生命周期正常流程下不输出 info/warn/error 级别日志，避免日志输出污染');

  const activationLog = capturedLogs.find(l => l.args[0]?.includes('Activating pure DSH Native Collaboration Plugin'));
  assert.ok(activationLog, '必须包含插件激活 debug 日志');

  const toolLogs = capturedLogs.filter(l => l.args[0]?.includes('registered successfully'));
  assert.ok(toolLogs.length >= 1, '工具注册必须记录 debug 日志');

  // 4. 验证 dispose 过程也是 debug 级别
  capturedLogs.length = 0;
  await ctx.emit('dispose');

  const disposeLog = capturedLogs.find(l => l.args[0]?.includes('Disposing plugin'));
  assert.ok(disposeLog, '必须包含插件释放 debug 日志');
  assert.equal(disposeLog.level, 'debug');
  assert.equal(capturedLogs.filter(l => l.level !== 'debug').length, 0);
});

test('支持 ctx.get("logger") 备选注入与无 logger 时的 noopLogger 安全回退', async (t) => {
  const tmpDir = await createTempDir();
  t.after(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  // A. 测试 ctx.get('logger') 备选路径
  const getLogs = [];
  const ctxWithGet = createMockCordisContext();
  delete ctxWithGet.logger;
  ctxWithGet.get = (name) => {
    if (name === 'logger') {
      return (scope) => ({
        debug(...args) { getLogs.push({ scope, level: 'debug', args }); },
        info() {},
        warn() {},
        error() {}
      });
    }
    return undefined;
  };

  const storagePath1 = path.join(tmpDir, 'board1.json');
  apply(ctxWithGet, { storagePath: storagePath1, debounceMs: 50 });
  assert.ok(getLogs.length > 0);
  assert.equal(getLogs[0].scope, 'dsh-call-session');
  await ctxWithGet.emit('dispose');

  // B. 测试完全无 logger 服务时的安全纯净回退
  const bareCtx = createMockCordisContext();
  delete bareCtx.logger;
  bareCtx.get = () => undefined;

  const storagePath2 = path.join(tmpDir, 'board2.json');
  assert.doesNotThrow(() => {
    apply(bareCtx, { storagePath: storagePath2, debounceMs: 50 });
  });
  await bareCtx.emit('dispose');
});

test('全局无直接 console 输出 (Full Lifecycle & Tools Execution)', async (t) => {
  const tmpDir = await createTempDir();
  t.after(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  const interceptedCalls = [];
  const originalMethods = {
    log: console.log,
    info: console.info,
    warn: console.warn,
    error: console.error,
    debug: console.debug
  };

  t.after(() => {
    console.log = originalMethods.log;
    console.info = originalMethods.info;
    console.warn = originalMethods.warn;
    console.error = originalMethods.error;
    console.debug = originalMethods.debug;
  });

  // 拦截全局 console
  for (const method of ['log', 'info', 'warn', 'error', 'debug']) {
    console[method] = (...args) => {
      interceptedCalls.push({ method, args });
    };
  }

  // 使用没有提供任何 logger 服务的 bare context
  const bareCtx = createMockCordisContext();
  delete bareCtx.logger;
  bareCtx.get = () => undefined;

  const caller = {
    id: 'clean-caller-1111',
    title: 'Clean Caller',
    status: 'idle',
    session: { cwd: 'c:/clean' }
  };
  const target = {
    id: 'clean-target-2222',
    title: 'Clean Target',
    status: 'running',
    received: [],
    steer(msg) { this.received.push(msg); },
    session: { id: 'clean-target-2222', title: 'Clean Target', cwd: 'c:/clean' }
  };
  bareCtx._agentsList.push(caller, target);

  const storagePath = path.join(tmpDir, 'board.json');
  // 1. apply 挂载
  apply(bareCtx, { storagePath, debounceMs: 50 });

  // 2. board_post 工具执行
  const postRes = await bareCtx.tools.get('board_post').execute({
    topic: 'clean:test',
    content: 'Zero console pollution verification'
  }, { agent: caller });

  // 3. board_list 工具执行
  await bareCtx.tools.get('board_list').execute({ topic: 'clean:test' }, { agent: caller });

  // 4. session_query 工具执行
  await bareCtx.tools.get('session_query').execute({ query: 'clean' }, { agent: caller });

  // 5. session_call 工具执行
  await bareCtx.tools.get('session_call').execute({
    target_session_id: 'clean-target-2222',
    message: 'Testing zero console pollution',
    context_post_ids: [postRes.postId]
  }, { agent: caller });

  // 6. slash command 已退役
  const slashCmd = bareCtx.commands.get('dsh-call-session');
  assert.equal(slashCmd, undefined);

  // 7. board_clear 工具执行
  await bareCtx.tools.get('board_clear').execute({ id: postRes.postId, mode: 'purge' }, { agent: caller });

  // 8. dispose 销毁落盘
  await bareCtx.emit('dispose');

  // 核心断言：全生命周期中零裸 console 污染
  assert.equal(
    interceptedCalls.length,
    0,
    `生产调用链中检测到裸 console 污染: ${JSON.stringify(interceptedCalls)}`
  );
});

test('静态合规审查：生产代码无 console 调用', async () => {
  const projectDir = path.resolve(__dirname, '..');
  const filesToScan = [
    path.join(projectDir, 'index.mjs'),
    path.join(projectDir, 'lib', 'board-store.mjs'),
    path.join(projectDir, 'lib', 'session-call.mjs'),
    path.join(projectDir, 'lib', 'session-create.mjs'),
    path.join(projectDir, 'lib', 'session-query.mjs')
  ];

  for (const filePath of filesToScan) {
    const content = await fs.readFile(filePath, 'utf8');
    // 移除多行注释和单行注释
    const codeOnly = content
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');

    const consoleMatches = codeOnly.match(/\bconsole\.(log|info|warn|error|debug|trace|dir)\b/g);
    assert.equal(
      consoleMatches,
      null,
      `文件 ${path.basename(filePath)} 包含裸 console 调用: ${consoleMatches?.join(', ')}`
    );
  }
});

test('board_list 原生工具：Schema 契约、默认摘要、id 点查分流与工作区隔离', async (t) => {
  const tmpDir = await createTempDir();
  t.after(async () => {
    await fs.rm(tmpDir, { recursive: true, force: true });
  });

  const ctx = createMockCordisContext();
  const storagePath = path.join(tmpDir, 'board.json');
  apply(ctx, { storagePath, debounceMs: 50 });

  const agentAlpha = {
    id: 'agent-alpha-001',
    title: 'Agent Alpha',
    session: { cwd: 'c:/workspaces/alpha-proj' }
  };
  const agentBeta = {
    id: 'agent-beta-002',
    title: 'Agent Beta',
    session: { cwd: 'c:/workspaces/beta-proj' }
  };
  ctx._agentsList.push(agentAlpha, agentBeta);

  const boardPost = ctx.tools.get('board_post');
  const boardList = ctx.tools.get('board_list');

  // 1. Agent Alpha 发布条目
  const postAlphaRes = await boardPost.execute({
    topic: 'task:alpha-build',
    content: '# Alpha Pipeline Spec\nDetailed build commands and artifacts...',
    tags: ['build', 'alpha']
  }, { agent: agentAlpha });
  assert.equal(postAlphaRes.success, true);
  const alphaId = postAlphaRes.postId;

  // 2. Agent Beta 发布条目
  const postBetaRes = await boardPost.execute({
    topic: 'task:beta-deploy',
    content: '# Beta Deploy Guide\nZero-downtime deployment steps...',
    tags: ['deploy', 'beta']
  }, { agent: agentBeta });
  assert.equal(postBetaRes.success, true);
  const betaId = postBetaRes.postId;

  // 3. Agent Alpha 默认无参查询 board_list:
  // - 隔离性：仅返回本工程条目 (alphaId)
  // - 默认轻量化：titlesOnly: true，content 与 remainingSeconds 均不存在
  const listAlphaDefault = await boardList.execute({}, { agent: agentAlpha });
  assert.equal(listAlphaDefault.success, true);
  assert.equal(listAlphaDefault.count, 1);
  assert.equal(listAlphaDefault.titlesOnly, true);
  assert.equal(listAlphaDefault.posts[0].id, alphaId);
  assert.equal(listAlphaDefault.posts[0].title, 'Alpha Pipeline Spec');
  assert.equal(listAlphaDefault.posts[0].content, undefined);
  assert.equal(listAlphaDefault.posts[0].remainingSeconds, undefined);

  // 4. Agent Alpha 通过 id 精确点查自己的条目:
  // - 智能分流：未指定 titles_only 自动分流为 titlesOnly: false
  // - 包含完整 content，绝不包含 remainingSeconds
  const pointAlphaSelf = await boardList.execute({ id: alphaId }, { agent: agentAlpha });
  assert.equal(pointAlphaSelf.success, true);
  assert.equal(pointAlphaSelf.count, 1);
  assert.equal(pointAlphaSelf.titlesOnly, false);
  assert.equal(pointAlphaSelf.posts[0].id, alphaId);
  assert.equal(pointAlphaSelf.posts[0].content, '# Alpha Pipeline Spec\nDetailed build commands and artifacts...');
  assert.equal(pointAlphaSelf.posts[0].remainingSeconds, undefined);

  // 5. Agent Alpha 通过 id 精确点查自己的条目，但显式指定 titles_only: true:
  // - 显式意图优先：titlesOnly 保持 true，不返回 content
  const pointAlphaDigest = await boardList.execute({ id: alphaId, titles_only: true }, { agent: agentAlpha });
  assert.equal(pointAlphaDigest.success, true);
  assert.equal(pointAlphaDigest.count, 1);
  assert.equal(pointAlphaDigest.titlesOnly, true);
  assert.equal(pointAlphaDigest.posts[0].content, undefined);

  // 6. Agent Alpha 列表查询显式指定 titles_only: false:
  // - 显式意图优先：titlesOnly 为 false，返回完整 content
  const fullListAlpha = await boardList.execute({ titles_only: false }, { agent: agentAlpha });
  assert.equal(fullListAlpha.success, true);
  assert.equal(fullListAlpha.count, 1);
  assert.equal(fullListAlpha.titlesOnly, false);
  assert.equal(fullListAlpha.posts[0].content, '# Alpha Pipeline Spec\nDetailed build commands and artifacts...');

  // 7. 工作区隔离性：Agent Alpha 尝试通过 id 点查 Agent Beta 的条目 (默认 cross_workspace: false)
  // - 隔离生效：查不到，返回 count: 0
  const crossIsolated = await boardList.execute({ id: betaId }, { agent: agentAlpha });
  assert.equal(crossIsolated.success, true);
  assert.equal(crossIsolated.count, 0);
  assert.deepEqual(crossIsolated.posts, []);

  // 8. 跨工作区穿透：Agent Alpha 开启 cross_workspace: true 点查 Agent Beta 的条目
  // - 穿透成功：返回 count: 1，智能分流包含 content
  const crossAllowed = await boardList.execute({ id: betaId, cross_workspace: true }, { agent: agentAlpha });
  assert.equal(crossAllowed.success, true);
  assert.equal(crossAllowed.count, 1);
  assert.equal(crossAllowed.titlesOnly, false);
  assert.equal(crossAllowed.posts[0].id, betaId);
  assert.equal(crossAllowed.posts[0].content, '# Beta Deploy Guide\nZero-downtime deployment steps...');

  // 9. 不存在的 id 返回空结果
  const notFound = await boardList.execute({ id: 'post-never-existed' }, { agent: agentAlpha });
  assert.equal(notFound.success, true);
  assert.equal(notFound.count, 0);
  assert.deepEqual(notFound.posts, []);

  // 10. output.render 渲染校验
  const rendered = boardList.output.render(null, pointAlphaSelf);
  assert.ok(Array.isArray(rendered));
  assert.equal(rendered[0].type, 'text');
  const parsedRender = JSON.parse(rendered[0].text);
  assert.equal(parsedRender.posts[0].id, alphaId);

  await ctx.emit('dispose');
});
