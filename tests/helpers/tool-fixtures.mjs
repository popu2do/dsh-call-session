import { applyStrictArgumentGuard } from '../../lib/tools-registry.mjs';

/**
 * 测试专用的工具定义夹具。
 *
 * 原生工具是插件固定的六条资产，扩展方无从追加。要覆盖「零声明入参」这类真实装配里走不到的边界，
 * 就在装配产物上派生一条同名定义，再按生产同样的顺序过一次闸门（applyStrictArgumentGuard），
 * 让用例走的是生产装配路径，而不是绕开闸门的裸定义。
 *
 * 与生产 registerNativeTools 的唯一形态差异：那里对已注册的同名工具就地覆盖 execute，
 * 这里先整体替换定义再过闸；被覆盖的 execute 都仍是过闸后的闭包，调用结果等价。
 *
 * @param {any[]} tools buildToolDefinitions 返回值
 * @param {string} name 要替换的定义名
 * @param {object} definition 新定义（至少含 parameters 与 execute）
 * @returns {any[]}
 */
export function withToolDefinition(tools, name, definition) {
  return applyStrictArgumentGuard(tools.map(tool => (tool.name === name ? { ...tool, ...definition, name } : tool)));
}

/**
 * 零声明入参的工具定义：parameters.properties 为空对象且 additionalProperties 为 false。
 * @param {string} name 工具名
 * @param {() => any} execute 原样返回执行结果的执行体
 */
export function zeroArgToolDefinition(name, execute = async () => ({ success: true })) {
  return {
    description: 'accepts no arguments',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    execute
  };
}
