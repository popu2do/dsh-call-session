/**
 * 工具调用命名契约的唯一真源（ADR-0016 命名规约，ADR-0046 披露决策）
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
 * 示例用的同一对键：出参写法与它的入参写法。语言无关，因此不放进语种对象。
 */
export const NAMING_EXAMPLE = Object.freeze({
  inbound: 'target_session_id',
  output: 'targetSessionId'
});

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

/**
 * 语种表只存放成句的措辞；note 与 rejection 都把示例拼进句子，避免示例在两种语言里各抄一份。
 */
const ZH = Object.freeze({
  inbound: '入参 snake_case',
  output: '出参 camelCase',
  differs: '同一实体在两端不同名，不提供别名，参数请逐字按声明拼写',
  /**
   * @returns {string} 工具描述尾注，兼作系统提示词里的同一句约定
   */
  note: () => `${NAMING_CONVENTION_TAG}: 入参 snake_case，出参 camelCase。同一实体在两端不同名，不提供别名，参数请逐字按声明拼写（${NAMING_EXAMPLE.output} → ${NAMING_EXAMPLE.inbound}）。`,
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
  output: 'outputs camelCase',
  differs: 'The same entity is named differently at the two ends, no alias exists, and every argument must be spelled exactly as declared',
  note: () => `${NAMING_CONVENTION_TAG}: inputs are always snake_case and outputs always camelCase. The same entity is named differently at the two ends, no alias exists, and every argument must be spelled exactly as declared (${NAMING_EXAMPLE.output} → ${NAMING_EXAMPLE.inbound}).`,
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
 * 追加到工具 description 末尾的命名尾注，同时也是系统提示词里的同一句话。
 *
 * @param {'zh' | 'en' | string} [locale] 语言标签
 * @returns {string}
 */
export function describeNamingNote(locale) {
  return getNamingContract(locale).note();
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
