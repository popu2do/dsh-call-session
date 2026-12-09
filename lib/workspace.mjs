/**
 * DSH Workspace Domain Primitives
 *
 * Encapsulates workspace path normalization and equivalence checking
 * across dsh-call-session.
 */

/**
 * 规范化工程工作区路径：统一正斜杠、盘符小写并去除末尾斜杠
 *
 * @param {string | null | undefined} rawPath 原始路径
 * @returns {string} 规范化 POSIX 风格路径
 */
export function normalizeWorkspace(rawPath) {
  if (!rawPath || typeof rawPath !== 'string') return '';
  let p = rawPath.trim();
  p = p.replace(/\\+/g, '/');
  p = p.replace(/^([a-zA-Z]):/, (_, drive) => `${drive.toLowerCase()}:`);
  p = p.replace(/\/+$/, '');
  return p;
}

/**
 * 判定两个路径是否指向同一个规范化工作区
 *
 * @param {string | null | undefined} wsA
 * @param {string | null | undefined} wsB
 * @returns {boolean}
 */
export function isSameWorkspace(wsA, wsB) {
  const normA = normalizeWorkspace(wsA);
  const normB = normalizeWorkspace(wsB);
  if (!normA || !normB) return false;
  return normA === normB;
}

/** Cordis 4.2+ 用于根上下文的全局符号；更早的版本只暴露字符串属性。 */
const CORDIS_ROOT_SYMBOL = Symbol.for('cordis.root');

/**
 * 跨 Cordis 版本解析根上下文。
 *
 * Cordis 4.2.0 移除了 `ctx.root` 字符串属性，改用
 * `ctx[Symbol.for('cordis.root')]`；在插件 fiber 内读取 `ctx.root` 会抛出
 * `cannot get property "root" without inject`。这里先读符号，再回退到旧版
 * 字符串属性，两者都取不到时返回 null。
 *
 * @param {any} ctx Cordis 上下文
 * @returns {any | null} 根上下文，不可用时为 null
 */
export function resolveRootContext(ctx) {
  if (!ctx) return null;
  try {
    const root = ctx[CORDIS_ROOT_SYMBOL];
    if (root) return root;
  } catch {
    // 回退到旧版字符串属性。
  }
  try {
    return ctx.root ?? null;
  } catch {
    return null;
  }
}
