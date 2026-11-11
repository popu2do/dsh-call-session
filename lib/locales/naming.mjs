/**
 * 工具调用命名契约的唯一真源（ADR-0016 命名规约，ADR-0044 披露决策）
 *
 * 同一句话要同时出现在三处可见面：系统提示词的「参数命名」节、六个原生工具的
 * description 尾注、[InvalidParameter] 报错尾注。三处各写一句必然漂移，因此正文只在这里写。
 *
 * 约定本身是 ADR-0016 已定的事实：入参面向模型指令，一律 snake_case；出参面向机器与
 * 看板消费，一律 camelCase；不提供任何别名。此前这三处都没有说过，模型只能照抄出参
 * 字段去写输入，撞上 targetSessionId、callType 这类键才被迫改名。
 */

/**
 * 固定标记串：工具描述、提示词与测试都认这一句，防止文案改动时漏掉某一处可见面。
 */
export const NAMING_CONVENTION_TAG = 'Naming convention (ADR-0016)';

/**
 * 把被拒的驼峰键还原成入参蛇形候选。
 *
 * 只做提示，不做别名：解析结果不会喂回执行路径，调用方仍须用合法键重试。
 *
 * @param {string} key 被拒的键名
 * @returns {string} 形如 target_session_id 的蛇形候选
 */
export function toInboundKeyCandidate(key) {
  return String(key).replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
}

const ZH = Object.freeze({
  inbound: '入参 snake_case',
  inboundExample: 'target_session_id',
  output: '出参 camelCase',
  outputExample: 'targetSessionId',
  differs: '同一实体在两端不同名，不提供别名，参数请逐字按声明拼写',
  declared: '入参一律 snake_case，出参一律 camelCase，同一实体两端不同名且无别名',
  /**
   * @param {string} key 被拒的键名
   * @returns {string} 报错尾注；键已是蛇形时只说约定，不给改名建议
   */
  rejection: (key) => {
    const candidate = toInboundKeyCandidate(key);
    return candidate === key
      ? `${NAMING_CONVENTION_TAG}: 入参一律 snake_case，出参一律 camelCase，两者不同名且不提供别名。请重试并与 Declared parameters 逐一比对。`
      : `${NAMING_CONVENTION_TAG}: 入参一律 snake_case，出参一律 camelCase，${key} 是出参写法，入参应写作 ${candidate}。请按 Declared parameters 重试。`;
  }
});

const EN = Object.freeze({
  inbound: 'inputs snake_case',
  inboundExample: 'target_session_id',
  output: 'outputs camelCase',
  outputExample: 'targetSessionId',
  differs: 'The same entity is named differently at the two ends, no alias exists, and every argument must be spelled exactly as declared',
  declared: 'inputs are always snake_case and outputs always camelCase; the same entity differs across the two ends and no alias exists',
  rejection: (key) => {
    const candidate = toInboundKeyCandidate(key);
    return candidate === key
      ? `${NAMING_CONVENTION_TAG}: inputs are always snake_case and outputs always camelCase; they never share a name and no alias exists. Retry against the declared parameters.`
      : `${NAMING_CONVENTION_TAG}: inputs are always snake_case while outputs are camelCase, so ${key} is an output name and the input is ${candidate}. Retry with a declared parameter.`;
  }
});

const CONTRACTS = Object.freeze({ zh: ZH, en: EN });

/**
 * 取某个语种的命名契约。
 *
 * @param {'zh' | 'en' | string} [locale] 语言标签，未知语种回退英文
 * @returns {typeof ZH}
 */
export function getNamingContract(locale) {
  return locale === 'zh' ? ZH : EN;
}

/**
 * 追加到工具 description 末尾的命名尾注。
 *
 * @param {'zh' | 'en' | string} [locale] 语言标签
 * @returns {string}
 */
export function describeNamingNote(locale) {
  const contract = getNamingContract(locale);
  return `${NAMING_CONVENTION_TAG}: ${contract.inbound}, ${contract.output}. ${contract.differs} (${contract.outputExample} → ${contract.inboundExample}).`;
}

/**
 * 未声明键被拒后的纠偏尾注。
 *
 * @param {string} locale 语言标签
 * @param {string} key 被拒的键名
 * @returns {string}
 */
export function describeRejectionNote(locale, key) {
  return getNamingContract(locale).rejection(key);
}
