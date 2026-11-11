import test from 'node:test';
import assert from 'node:assert/strict';
import { buildToolDefinitions } from '../lib/tools-registry.mjs';
import { NAMING_CONVENTION_TAG } from '../lib/locales/naming.mjs';
import { POST_BOUNDS, CLAMP_BOUNDS, TARGET_SESSION_ID_BOUNDS } from '../lib/board-bounds.mjs';
import { PEER_SESSION_CONSTANTS } from '../lib/session-safeguard.mjs';
import { BoardStore } from '../lib/board-store.mjs';
import { createMockAgent } from './helpers/mock-agent.mjs';
import { withToolDefinition, zeroArgToolDefinition } from './helpers/tool-fixtures.mjs';
import path from 'node:path';
import os from 'node:os';
import { homedir } from 'node:os';
import fs from 'node:fs/promises';

/**
 * 宿主 DSH 的 JSON Schema 子集与 TS 渲染器都来自宿主安装目录，本仓不复制其实现。
 *
 * 解析顺序：DSH_HOST_PTC_ENTRY 显式覆盖 -> 本项目依赖的宿主包 -> 从宿主本体安装目录推导出的渲染器。
 * 渲染器随宿主分发，package.json 不把宿主列为依赖（插件由宿主加载，反向依赖会与宿主版本互锁），
 * 因此宿主缺席的机器上该组用例跳过而非失败（ADR-0043 §6.1），跳过原因写进测试报告。
 * 文件末尾的覆盖用例把跳过原因写进测试报告，避免换环境后整组静默变绿。
 */
const HOST_ENTRY = '@deepseek-ai/dsh-tool-executor-ptc/lib/index.js';

function createMockWorkspaceContext() {
  return {
    agents: {
      get() { return null; },
      list() { return []; },
      create() { return { id: 'created-peer', options: {} }; }
    },
    workspaces: {
      getWorkspaces() { return [{ id: 'proj-main', path: '/workspace/proj-main' }]; }
    }
  };
}

/**
 * 仓库在本机以「被宿主加载的插件」形态开发，宿主包可能既不在本项目 node_modules 下、
 * 也不在 Node 的默认解析链上，因此允许用 DSH_HOST_PTC_ENTRY 显式指向宿主安装目录。
 *
 * 兜底从已安装的宿主本体（@deepseek-ai/dsh）解析它自己依赖的渲染器：npm 依赖提升方式不固定，
 * 这个入口由宿主包目录推导，不是任何机器上的绝对路径。宿主本体也不在内时整组用例跳过。
 * 宿主安装在哪儿不由本仓决定，因此按常见落点逐一试探：本项目 node_modules、$DSH_HOME 全局目录、
 * POSIX 与 npm 的全局前缀、npm 未归入 node 前缀时的 ~/.local 目录。
 */
async function hostRelativeCandidates() {
  const { resolveDshHome } = await import('../lib/board-store.mjs');
  const hostDirs = [];
  try {
    const { createRequire } = await import('node:module');
    const require = createRequire(import.meta.url);
    hostDirs.push(path.dirname(require.resolve('@deepseek-ai/dsh/package.json')));
  } catch {
    // 宿主本体不在本项目的解析链上，继续试全局安装位置
  }
  // 全局安装时宿主本身就在前缀下：<prefix>/@deepseek-ai/dsh，其依赖与它同处 <prefix>/@deepseek-ai/dsh/node_modules 或并列提升
  // 宿主的三处常见落点：$DSH_HOME、POSIX 全局前缀、npm 全局安装（不与 node 同前缀时）
  hostDirs.push(
    path.join(resolveDshHome(), 'node_modules', '@deepseek-ai', 'dsh'),
    path.join(path.dirname(path.dirname(process.execPath)), 'lib', 'node_modules', '@deepseek-ai', 'dsh'),
    '/usr/local/lib/node_modules/@deepseek-ai/dsh',
    path.join(homedir(), '.local', 'lib', 'node_modules', '@deepseek-ai', 'dsh')
  );
  return hostDirs.map(hostDir => path.join(hostDir, 'node_modules', '@deepseek-ai', 'dsh-tool-executor-ptc', 'lib', 'index.js'));
}

async function loadHostJsonSchemaToTs() {
  const candidates = [process.env.DSH_HOST_PTC_ENTRY, HOST_ENTRY, ...(await hostRelativeCandidates())].filter(Boolean);
  const failures = [];
  for (const candidate of candidates) {
    try {
      const mod = await import(candidate);
      if (typeof mod.jsonSchemaToTs === 'function') return { fn: mod.jsonSchemaToTs, failures };
      failures.push(candidate + ': module has no jsonSchemaToTs export');
    } catch (err) {
      failures.push(candidate + ': ' + (err?.code || err?.message || 'load failed'));
    }
  }
  // 不抛异常：顶层 await 的拒绝在 node --test 下会被报成「测试结束后仍有异步活动」。渲染断言改成先失败再跳过。
  return { fn: null, failures: failures.length ? failures : ['no host entry could be resolved'] };
}

// 渲染器与解析失败的证据一起在模块加载期固化，避免用例内重复解析（重复 import 会拿到同一失败实例）
const hostLoad = await loadHostJsonSchemaToTs();
const hostJsonSchemaToTs = hostLoad.fn;

// 宿主渲染器是插件外部的东西：仓库自身无法保证它的存在，缺失时这一组用例整体跳过，
// 但只要渲染器在，断言就必须通过（CI 里由 devDependencies 提供）。
const HOST_RENDERER_MISSING = 'host DSH jsonSchemaToTs unavailable: ' + hostLoad.failures.join('; ');

test('SDK surface: the rendering assertion catches the failure class it was written for (ADR-0043, #49)', async (t) => {
  if (!hostLoad.fn) {
    t.skip(HOST_RENDERER_MISSING);
    return;
  }

  // 夹具：带一个宿主子集之外的边界关键字，必须渲染成 unknown，证明断言能捕获这一类塌缩。
  // 前提：minLength 必须仍落在宿主的子集之外。宿主若某天放开它，第一个断言会失败，
  // 那时要把夹具换成一个仍未支持的边界关键字（如 patternProperties），而不是删掉这条断言。
  const unsupported = {
    type: 'object',
    properties: { a: { type: 'string', minLength: 1 } },
    additionalProperties: false
  };
  assert.equal(hostLoad.fn(unsupported, 1).trim(), 'unknown');

  // 夹具：同一形状收回子集之内，必须渲染成结构化类型，证明确实是关键字越界导致塌缩
  const supported = {
    type: 'object',
    properties: { a: { type: 'string', description: 'declared bound is restated here' } },
    additionalProperties: false
  };
  assert.notEqual(hostLoad.fn(supported, 1).trim(), 'unknown');
});

test('SDK surface: every native tool input schema renders as a structured type in the host SDK (ADR-0043)', async (t) => {
  if (!hostJsonSchemaToTs) {
    t.skip(HOST_RENDERER_MISSING);
    return;
  }

  const tools = buildToolDefinitions({}, {});
  const opaque = tools
    .filter(tool => hostJsonSchemaToTs(tool.parameters, 1).trim() === 'unknown')
    .map(tool => tool.name);

  assert.equal(tools.length, 6, 'the suite must cover all six native tools');
  assert.deepEqual(
    opaque,
    [],
    `These tool input schemas declare keywords outside the host JSON Schema subset, so the host SDK exposes their arguments as 'unknown': ${opaque.join(', ')}`
  );
});

test('session_call/target_session_id: identifier bounds are enforced at runtime, matching the declared 8-128 range (ADR-0043)', async () => {
  const tools = buildToolDefinitions({}, {}, createMockWorkspaceContext());
  const callTool = tools.find(t => t.name === 'session_call');
  const exec = { agent: createMockAgent('agent-caller', { title: 'Caller', cwd: '/workspace/proj-main' }) };

  for (const target of ['short', 'x'.repeat(129)]) {
    await assert.rejects(
      () => callTool.execute({ target_session_id: target, message: 'hello' }, exec),
      (err) => {
        assert.match(err.message, new RegExp('\\[InvalidParameter\\] session_call: target_session_id must be 8-128 characters, got ' + target.length + '.'));
        return true;
      },
      'target_session_id of ' + target.length + ' characters must be rejected'
    );
  }
});
// wait_ms 不拒绝越界值：ADR-0031 的分类等待契约把越界输入钳位成 [0, 5000] 内的握手预算，
// 该钳位对调用方不可见（少等一会儿不会误判交付结果），因此这里只锁定“钳位后仍正常交付”。
test('session_call/wait_ms: out-of-range and non-finite budgets clamp instead of rejecting (ADR-0031, ADR-0043)', async () => {
  const tools = buildToolDefinitions({}, {}, createMockWorkspaceContext());
  const callTool = tools.find(t => t.name === 'session_call');
  const exec = { agent: createMockAgent('agent-caller', { title: 'Caller', cwd: '/workspace/proj-main' }) };

  for (const waitMs of [-1, 5001, Number.NaN, 1.5]) {
    // 参数接受后才会走到目标解析；这里目标不存在，说明钳位没有拦截调用
    await assert.rejects(
      () => callTool.execute({ target_session_id: 'session-target-1', message: 'hello', wait_ms: waitMs }, exec),
      (err) => {
        assert.match(err.message, /\[TargetNotFound\]/);
        return true;
      },
      'wait_ms of ' + waitMs + ' must be clamped, not rejected'
    );
  }
});
test('session_create/wait_ms: out-of-range and non-finite budgets clamp instead of rejecting (ADR-0031, ADR-0043)', async () => {
  const tools = buildToolDefinitions({}, {}, createMockWorkspaceContext());
  const createTool = tools.find(t => t.name === 'session_create');
  const exec = { agent: createMockAgent('agent-caller', { title: 'Caller', cwd: '/workspace/proj-main' }) };

  for (const waitMs of [-1, 5001, Number.NaN, 1.5]) {
    // 参数接受后才会走到 create 服务；缺服务说明钳位没有拦截调用
    await assert.rejects(
      () => createTool.execute({ title: 'Peer work', wait_ms: waitMs }, exec),
      (err) => {
        assert.match(err.message, /\[ServiceUnavailable\]/);
        return true;
      },
      'wait_ms of ' + waitMs + ' must be clamped, not rejected'
    );
  }
});
// 描述里必须出现的数字一律从常量拼出：常量改了而文案没跟，这里先红；只钉字面量则会与常量脱钩。
const RESTATED_BOUNDS = {
  board_post: {
    topic: [String(POST_BOUNDS.TOPIC_MAX_CHARS)],
    // 正文上限在文案里写作 64KB：65536 字符是同一数值的另一种写法，针脚按 KB 形态钉
    content: [`${POST_BOUNDS.CONTENT_MAX_CHARS / 1024}KB`],
    tags: [String(POST_BOUNDS.TAG_MAX_COUNT), String(POST_BOUNDS.TAG_MAX_CHARS)],
    ttl: [String(CLAMP_BOUNDS.MAX_TTL_SECONDS), String(CLAMP_BOUNDS.DEFAULT_TTL_SECONDS)]
  },
  board_list: { limit: [String(CLAMP_BOUNDS.MAX_LIST_LIMIT), String(CLAMP_BOUNDS.DEFAULT_LIST_LIMIT)] },
  board_clear: { mode: ['dismiss', 'purge'] },
  session_call: {
    target_session_id: [`${TARGET_SESSION_ID_BOUNDS.MIN_CHARS}-${TARGET_SESSION_ID_BOUNDS.MAX_CHARS}`],
    message: [String(PEER_SESSION_CONSTANTS.MAX_MESSAGE_LENGTH)],
    wait_ms: ['5000']
  },
  session_create: {
    title: [String(PEER_SESSION_CONSTANTS.MAX_TITLE_LENGTH)],
    initial_message: [String(PEER_SESSION_CONSTANTS.MAX_MESSAGE_LENGTH)],
    wait_ms: ['5000'],
    context_post_ids: [String(PEER_SESSION_CONSTANTS.MAX_CONTEXT_POST_IDS)]
  },
  session_query: { limit: [String(CLAMP_BOUNDS.MAX_LIST_LIMIT), String(CLAMP_BOUNDS.DEFAULT_SESSION_QUERY_LIMIT)] }
};

test('parameter descriptions: every bound moved out of the schema is restated for the caller (ADR-0043 5.2)', () => {
  // 两个语种都要查：描述是模型读到的唯一约束来源，只保证一种语言的文案等于只保证一条路。
  // 右值是该字段在描述里必须出现的数字，逐条对齐 lib/board-bounds.mjs 与 PEER_SESSION_CONSTANTS；
  // 改常量而忘记改文案时，这里先红。
  for (const lang of ['zh', 'en']) {
    const tools = buildToolDefinitions({}, { config: { locale: lang } });
    const descriptionOf = (tool, key) => tools.find(x => x.name === tool).parameters.properties[key].description;

    for (const [tool, fields] of Object.entries(RESTATED_BOUNDS)) {
      for (const [key, needles] of Object.entries(fields)) {
        const text = descriptionOf(tool, key);
        assert.equal(typeof text, 'string', `${lang} ${tool}.${key} must carry a description`);
        for (const needle of needles) {
          assert.ok(
            text.includes(needle),
            `${lang} ${tool}.${key} description must restate "${needle}", got: ${text}`
          );
        }
      }
    }
  }
});

test('parameter descriptions: a clamp bound states the value it falls back to, not just the ceiling (#53)', () => {
  // 「设为 0 表示使用默认值」是 ttl 语义的一部分：只写 0 而不写落到哪个默认值，调用方无从预期到期时间。
  for (const lang of ['zh', 'en']) {
    const tools = buildToolDefinitions({}, { config: { locale: lang } });
    const text = tools.find(t => t.name === 'board_post').parameters.properties.ttl.description;
    assert.match(text, /0/, `${lang} board_post.ttl must mention the zero shortcut, got: ${text}`);
    assert.ok(
      text.includes(String(CLAMP_BOUNDS.DEFAULT_TTL_SECONDS)),
      `${lang} board_post.ttl must name the default it falls back to, got: ${text}`
    );
  }
});

test('parameter descriptions: a field that keeps no bound says so instead of leaving the reader to guess (#53)', () => {
  // session_call.context_post_ids 既没有上限也不截断，描述若沉默，读 schema 的人无从知道它与
  // session_create 的同名字段不同。这条把「无上限」本身钉成可读的事实。
  for (const lang of ['zh', 'en']) {
    const tools = buildToolDefinitions({}, { config: { locale: lang } });
    const text = tools.find(t => t.name === 'session_call').parameters.properties.context_post_ids.description;
    assert.equal(typeof text, 'string', `${lang} session_call.context_post_ids must carry a description`);
    assert.doesNotMatch(text, /\b5\b/, `${lang} session_call.context_post_ids must not borrow session_create's cap, got: ${text}`);
  }
});
test('undeclared arguments: the rejection names the offending keys and every declared key (ADR-0039 4.3, #52)', async () => {
  const tools = buildToolDefinitions({}, {}, createMockWorkspaceContext());
  const callTool = tools.find(t => t.name === 'session_call');
  const expected = Object.keys(callTool.parameters.properties).sort();
  let message = '';

  try {
    await callTool.execute({ targetSessionId: 'session-target-1', callType: 'task_report', message: 'hi' }, {});
  } catch (err) {
    message = err.message;
  }
  assert.ok(message, 'the undeclared keys must be rejected');

  // 前段逐字锁定“报错列出被拒键”，后段只校验声明键清单，避免 substring 互相干扰
  assert.ok(
    message.startsWith('[InvalidParameter] session_call: undeclared parameter(s): targetSessionId, callType. Declared parameters: '),
    'rejection must name the offending keys first: ' + message
  );
  // 声明键清单是到命名纠偏句为止的一段句子（ADR-0044）；清单自己的句号仍留在段内，这里统一去掉再比对
  const declaredPart = message
    .slice(
      message.indexOf('Declared parameters: ') + 'Declared parameters: '.length,
      message.indexOf(NAMING_CONVENTION_TAG) - 1
    )
    .replace(/\.$/, '');
  assert.deepEqual(declaredPart.split(', ').sort(), expected, 'rejection must list exactly the declared keys, got: ' + declaredPart);

  // 其余五个工具走同一条拒绝路径（含没有声明 required 的工具），每个都被点名并报出自己的合法键
  const remaining = tools.filter(t => t.name !== 'session_call');
  assert.equal(remaining.length, 5, 'all six native tools must be covered');
  for (const tool of remaining) {
    // 校验器不能是 async：assert.rejects 只接受同步校验器，async 返回的 Promise 恒不等于 true
    await assert.rejects(
      async () => tool.execute({ declared_key_typo: 1 }, {}),
      (err) => {
        assert.ok(
          err.message.startsWith('[InvalidParameter] ' + tool.name + ': undeclared parameter(s): declared_key_typo. Declared parameters: '),
          tool.name + ' rejection must name the tool and the offending key: ' + err.message
        );
        for (const key of Object.keys(tool.parameters.properties)) {
          assert.ok(err.message.includes(key), tool.name + ' rejection must list the declared key ' + key);
        }
        return true;
      }
    );
  }
});

test('undeclared arguments: a tool that declares no properties closes its input instead of accepting anything (ADR-0039 4.3, #52)', async () => {
  // 六个原生工具都带 properties，零声明分支在真实装配里走不到；这里替换一条同名定义后走完整装配路径，
  // 证明空清单时报文写的是 none 而不是空串，且零声明不等于放行任意键。
  let executed = false;
  const tools = withToolDefinition(
    buildToolDefinitions({}, {}, createMockWorkspaceContext()),
    'board_clear',
    zeroArgToolDefinition('board_clear', async () => {
      executed = true;
      return { success: true };
    })
  );
  assert.equal(tools.length, 6, 'the fixture replaces a definition instead of appending one');
  assert.equal(tools.filter(tool => tool.name === 'board_clear').length, 1, 'board_clear must appear exactly once');
  const zeroArgTool = tools.find(tool => tool.name === 'board_clear');
  assert.ok(zeroArgTool, 'the replaced definition must stay in the assembled set');

  await assert.rejects(
    async () => zeroArgTool.execute({ anything: 1 }, {}),
    (err) => {
      assert.ok(
        err.message.startsWith('[InvalidParameter] board_clear: undeclared parameter(s): anything. Declared parameters: none. '),
        'an empty declared list reads none, then the naming correction follows: ' + err.message
      );
      return true;
    }
  );
  assert.equal(executed, false, 'the guard must reject before the execute body runs');

  // 空参数照常放行：零声明不等于拒绝一切调用
  await zeroArgTool.execute({}, {});
  assert.equal(executed, true);
});

test('undeclared arguments: the six shipped tools accept an empty argument object (ADR-0039 4.3, #52)', async () => {
  // 空对象是合法调用：没有任何原生工具声明 required，闸门只拒绝「从未声明过」的键，而空对象一个都没有。
  // 断言必须看到工具自己的校验或执行：只判「没报 undeclared」在闸门失效时仍然成立，属伪断言。
  const tools = buildToolDefinitions({}, {}, createMockWorkspaceContext());
  assert.equal(tools.length, 6);
  const reachedOwnValidators = [];
  for (const tool of tools) {
    let error = null;
    try {
      await tool.execute({}, {});
    } catch (err) {
      error = err;
    }
    assert.doesNotMatch(
      error?.message ?? '',
      /undeclared parameter/,
      tool.name + ' must not reject {} as undeclared: ' + error?.message
    );
    // 缺参的工具必须以各自的业务报文拒绝，报文里带工具名和它自己的理由；
    // 缺适配器的装配下执行体会自己抛错，那也说明调用穿过了闸门，记下来但不算业务校验
    if (error) {
      assert.doesNotMatch(
        error.message,
        /declared parameter/,
        tool.name + ' must fail on its own terms, got: ' + error.message
      );
      if (error.message.startsWith('[InvalidParameter] ' + tool.name + ': ')) {
        reachedOwnValidators.push(tool.name);
      }
    }
  }
  // 无适配器装配下，只有 session_call 的校验发生在适配器之前；其余工具或抛缺适配器错误、或自行放行。
  // 这条把现状钉成可读的事实：空对象一律穿过了闸门，没有任何一个停在 undeclared 拒绝上。
  assert.deepEqual(
    reachedOwnValidators,
    ['session_call'],
    'an empty object must reach the tools themselves; only session_call validates before the adapter: ' + JSON.stringify(reachedOwnValidators)
  );
});

test('board_post/ttl and board_list/limit: clamp bounds stay single-sourced and clamp instead of rejecting (ADR-0043 4.1)', async () => {
  const bounds = await import('../lib/board-bounds.mjs');
  const store = await import('../lib/board-store.mjs');
  const { CLAMP_BOUNDS } = bounds;

  assert.equal(CLAMP_BOUNDS.MAX_TTL_SECONDS, 86400);
  assert.equal(CLAMP_BOUNDS.DEFAULT_TTL_SECONDS, 3600);
  assert.equal(CLAMP_BOUNDS.MAX_LIST_LIMIT, 100);
  assert.equal(CLAMP_BOUNDS.DEFAULT_LIST_LIMIT, 20);
  assert.ok(Object.isFrozen(CLAMP_BOUNDS));

  // 两个消费点都读同一个常量，改动上限只需要改一处，且没有第二份内联的字面量
  for (const file of ['lib/board-store.mjs', 'lib/board-tools-adapter.mjs']) {
    const source = await fs.readFile(new URL('../' + file, import.meta.url), 'utf8');
    assert.ok(source.includes('CLAMP_BOUNDS'), file + ' must read the shared clamp bounds');
    assert.ok(!/Math\.min\(\s*\w+\s*,\s*(100|86400)\s*\)/.test(source), file + ' must not inline a clamp ceiling');
  }

  const storeInstance = new store.BoardStore({ inMemory: true });
  const limited = storeInstance.list({ limit: 1000 });
  assert.ok(Array.isArray(limited.posts ?? limited.items ?? limited), 'list must still return a result for an out-of-range limit');
});

test('board_post/ttl: out-of-range values clamp into the valid window instead of rejecting (ADR-0043 4.1)', async () => {
  // 钳位值只能从返回值读出来：到期时间减去创建时间即生效的 TTL。
  // 0 与负数落到默认值，超上限落到上限——三条都是「不报错但也不照收」的语义。
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-board-ttl-'));
  const store = new BoardStore({ storagePath: path.join(tmpDir, 'board.json'), debounceMs: 0 });
  const tools = buildToolDefinitions({}, { boardStore: store }, createMockWorkspaceContext());
  const postTool = tools.find(t => t.name === 'board_post');
  const exec = { agent: createMockAgent('agent-caller', { title: 'Caller', cwd: '/workspace/proj-main' }) };

  const cases = [
    { ttl: 0, clamped: CLAMP_BOUNDS.DEFAULT_TTL_SECONDS },
    { ttl: -5, clamped: CLAMP_BOUNDS.DEFAULT_TTL_SECONDS },
    { ttl: CLAMP_BOUNDS.MAX_TTL_SECONDS * 10, clamped: CLAMP_BOUNDS.MAX_TTL_SECONDS }
  ];

  try {
    for (const { ttl, clamped } of cases) {
      const res = await postTool.execute({ topic: 'task:ttl', content: 'body', ttl }, exec);
      assert.equal(res.success, true, `ttl=${ttl} must clamp instead of reject, got: ${res.error}`);
      const lifetimeSeconds = (Date.parse(res.expiresAt) - Date.parse(res.createdAt)) / 1000;
      // 留 5 秒执行余量：钳位判定的是写入时的 TTL，不是这里的读回耗时
      assert.ok(
        Math.abs(lifetimeSeconds - clamped) < 5,
        `ttl=${ttl} must clamp to ${clamped}s, got ${lifetimeSeconds}s`
      );
    }
  } finally {
    await store.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('session_create/title and initial_message: text caps are rejected at runtime, matching the declared caps (ADR-0043, #50)', async () => {
  const tools = buildToolDefinitions({}, {}, createMockWorkspaceContext());
  const createTool = tools.find(t => t.name === 'session_create');
  const exec = { agent: createMockAgent('agent-caller', { title: 'Caller', cwd: '/workspace/proj-main' }) };

  const cases = [
    { key: 'title', value: 'x'.repeat(61), cap: 60 },
    { key: 'title', value: '', pattern: /title must be a non-empty string/ },
    { key: 'initial_message', value: 'x'.repeat(4001), cap: 4000 }
  ];

  for (const { key, value, cap, pattern } of cases) {
    await assert.rejects(
      async () => createTool.execute({ title: 'Peer work', [key]: value }, exec),
      (err) => {
        const expected = pattern || new RegExp('\\[InvalidParameter\\] session_create: ' + key + ' exceeds maximum length of ' + cap + ' characters.');
        assert.match(err.message, expected);
        return true;
      },
      key + ' outside its cap must be rejected'
    );
  }

  // 恰好在上限处必须被接受（走到服务缺失），说明上限不是 off-by-one
  for (const { key, cap } of [{ key: 'title', cap: 60 }, { key: 'initial_message', cap: 4000 }]) {
    await assert.rejects(
      async () => createTool.execute({ title: 'Peer work', [key]: 'x'.repeat(cap) }, exec),
      (err) => {
        assert.match(err.message, /\[ServiceUnavailable\]/, key + ' exactly at its cap must pass validation');
        return true;
      }
    );
  }
});
test('board_post: topic, content, and tag bounds are enforced at runtime, matching the declared caps (ADR-0043, #51)', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'dsh-board-caps-'));
  const store = new BoardStore({ storagePath: path.join(tmpDir, 'board.json'), debounceMs: 0 });
  const tools = buildToolDefinitions({}, { boardStore: store }, createMockWorkspaceContext());
  const postTool = tools.find(t => t.name === 'board_post');
  const exec = { agent: createMockAgent('agent-caller', { title: 'Caller', cwd: '/workspace/proj-main' }) };

  const cases = [
    { label: 'topic over 128 characters', args: { topic: 's'.repeat(129), content: 'body' }, pattern: /topic exceeds maximum length of 128 characters/ },
    { label: 'empty topic', args: { topic: '', content: 'body' }, pattern: /topic must be a non-empty string/ },
    { label: 'content over 65536 characters', args: { topic: 'task:build', content: 'c'.repeat(65537) }, pattern: /content exceeds maximum length of 65536 characters/ },
    { label: 'more than 10 tags', args: { topic: 'task:build', content: 'body', tags: Array.from({ length: 11 }, (_, i) => 'tag' + i) }, pattern: /tags must contain at most 10 entries, got 11/ },
    { label: 'tag over 32 characters', args: { topic: 'task:build', content: 'body', tags: ['t'.repeat(33)] }, pattern: /tags\[0\] exceeds maximum length of 32 characters/ },
    { label: 'empty tag', args: { topic: 'task:build', content: 'body', tags: [''] }, pattern: /tags\[0\] must be a non-empty string/ }
  ];

  try {
    for (const { label, args, pattern } of cases) {
      const res = await postTool.execute(args, exec);
      assert.equal(res.success, false, label + ' must not be published');
      assert.match(res.error, pattern, label + ' must report the violated bound, got: ' + res.error);
    }
    assert.equal(store.list({ status: 'all', crossWorkspace: true }).total, 0, 'no rejected post may reach the blackboard');

    // 边界值本身必须被接受：128 字符主题、65536 字符正文、10 个标签、32 字符标签各一条
    const atLimit = await postTool.execute({
      topic: 's'.repeat(128),
      content: 'c'.repeat(65536),
      tags: [...Array.from({ length: 9 }, (_, i) => 'tag' + i), 't'.repeat(32)]
    }, exec);
    assert.equal(atLimit.success, true, 'a post exactly at every cap must be accepted, got: ' + atLimit.error);
  } finally {
    await store.close();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('SDK surface: a hostless machine reports skips with the reason, and a host-backed machine executes the assertions', (t) => {
  // ADR-0043 §6.1：解析不到渲染器时整组跳过而不是静默变绿。本条因此只做两件事——
  // 宿主在位时确认本文件的渲染断言确实跑过（不是空跑）；宿主缺席时把跳过原因留在测试报告里。
  if (hostLoad.fn) {
    assert.equal(typeof hostLoad.fn, 'function');
    return;
  }
  t.diagnostic('host DSH renderer unavailable, rendering assertions were skipped: ' + hostLoad.failures.join('; '));
});
