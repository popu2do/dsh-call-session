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

/** Global symbol Cordis 4.2+ uses for the root context; older releases expose a string property. */
const CORDIS_ROOT_SYMBOL = Symbol.for('cordis.root');

/**
 * Resolve the root context across Cordis versions.
 *
 * Cordis 4.2.0 removed the `ctx.root` string property in favor of
 * `ctx[Symbol.for('cordis.root')]`; reading `ctx.root` inside a plugin fiber
 * throws `cannot get property "root" without inject` there. This reads the
 * symbol first and falls back to the legacy string property, returning null
 * when neither resolves.
 *
 * @param {any} ctx Cordis context
 * @returns {any | null} root context, or null when unavailable
 */
export function resolveRootContext(ctx) {
  if (!ctx) return null;
  try {
    const root = ctx[CORDIS_ROOT_SYMBOL];
    if (root) return root;
  } catch {
    // Fall through to the legacy string property.
  }
  try {
    return ctx.root ?? null;
  } catch {
    return null;
  }
}
