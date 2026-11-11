import test from 'node:test';
import assert from 'node:assert/strict';
import { buildToolDefinitions, NATIVE_TOOL_NAMES } from '../lib/tools-registry.mjs';
import {
  NAMING_CONVENTION_TAG,
  describeNamingNote,
  describeRejectionNote,
  toInboundKeyCandidate
} from '../lib/locales/naming.mjs';
import { getCatalog, SUPPORTED_LOCALES } from '../lib/locales/index.mjs';

/**
 * ADR-0016 定了「入参 snake_case、出参 camelCase」，但这句话此前只写在 ADR 里：
 * 工具的 description、系统提示词、[InvalidParameter] 报错三处可见面都没说，
 * 模型只能照抄上一步的出参字段去写输入。本组用例把三处同时钉住（ADR-0044）。
 */

test('naming contract: every native tool restates the convention in its own description', () => {
  for (const locale of SUPPORTED_LOCALES) {
    const tools = buildToolDefinitions({}, { config: { locale } });
    assert.deepEqual(tools.map(t => t.name), [...NATIVE_TOOL_NAMES], locale + ': 六个原生工具与清单一致');
    for (const tool of tools) {
      const description = tool.description || '';
      assert.ok(description.startsWith(getCatalog(locale).tools[tool.name].description), tool.name + ': 尾注追加在原描述之后');
      assert.ok(description.includes(NAMING_CONVENTION_TAG), tool.name + ': 描述必须带命名约定尾注');
      assert.equal(description.split(NAMING_CONVENTION_TAG).length, 2, tool.name + ': 尾注只出现一次');
    }
  }
});

test('naming contract: the usage prompt carries the same sentence as the tool descriptions', () => {
  for (const locale of SUPPORTED_LOCALES) {
    const usage = getCatalog(locale).prompts.usageSection();
    assert.ok(usage.includes('参数命名') || usage.includes('Parameter naming'), locale + ': 提示词必须有参数命名小节');
    // 同一句话只写一次，提示词与 description 直接复用同一函数，改动即同步
    assert.ok(usage.includes(describeNamingNote(locale)), locale + ': 提示词与描述共用同一句约定');
  }
  assert.notEqual(describeNamingNote('zh'), describeNamingNote('en'), '中英文文案各自成句');
});

test('naming contract: an output-style key is corrected to its snake_case input by name', () => {
  // 截图里真实发生过的两条：模型把出参字段名当入参传
  assert.match(describeRejectionNote('en', 'targetSessionId'), /targetSessionId is an output name and the input is target_session_id/);
  assert.match(describeRejectionNote('en', 'callType'), /callType is an output name and the input is call_type/);
  assert.match(describeRejectionNote('zh', 'targetSessionId'), /targetSessionId 是出参写法，入参应写作 target_session_id/);

  // 已经是 snake_case 的键没有改名建议，只复述约定，避免误导调用方去改一个合法拼写的近邻
  const plain = describeRejectionNote('en', 'declared_key_typo');
  assert.ok(!plain.includes('is an output name'), plain);
  assert.ok(plain.includes(NAMING_CONVENTION_TAG), plain);

  assert.equal(toInboundKeyCandidate('postId'), 'post_id');
  assert.equal(toInboundKeyCandidate('target_session_id'), 'target_session_id');
});

test('naming contract: the rejection sentence keeps its ADR-0043 shape and appends the correction', async () => {
  const tools = buildToolDefinitions({}, {}, {
    agents: { get() { return null; }, list() { return []; }, create() { return { id: 'created-peer', options: {} }; } },
    workspaces: { getWorkspaces() { return [{ id: 'proj-main', path: '/workspace/proj-main' }]; } }
  });
  const callTool = tools.find(t => t.name === 'session_call');
  await assert.rejects(
    async () => callTool.execute({ targetSessionId: 'session-target-1', message: 'hi' }, {}),
    (err) => {
      assert.ok(err.message.startsWith('[InvalidParameter] session_call: undeclared parameter(s): targetSessionId. Declared parameters: '), err.message);
      assert.ok(err.message.includes(NAMING_CONVENTION_TAG), '报错尾注必须带上命名纠偏: ' + err.message);
      assert.ok(err.message.includes('target_session_id'), '纠偏必须点名正确的入参拼写: ' + err.message);
      return true;
    }
  );
});

test('naming contract: session_query exposes one session count instead of two rival names', async () => {
  const tools = buildToolDefinitions({}, {}, {
    agents: { get() { return null; }, list() { return []; }, create() { return { id: 'created-peer', options: {} }; } },
    workspaces: { getWorkspaces() { return [{ id: 'proj-main', path: '/workspace/proj-main' }]; } }
  });
  const queryTool = tools.find(t => t.name === 'session_query');
  const properties = queryTool.output.schema.properties;
  assert.ok('totalCount' in properties, 'totalCount 是唯一的会话总数权威');
  assert.ok(!('count' in properties), 'count 不得与 totalCount 并存，否则调用方无从判断该读哪个');
});
