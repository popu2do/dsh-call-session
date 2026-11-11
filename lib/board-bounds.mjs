/**
 * 黑板与同级会话的入参边界。
 *
 * 入参 schema 收进宿主可渲染的 JSON Schema 子集后（ADR-0043），长度与数量上限只能由执行处拦住。
 * 这里只放「值」：谁执行由谁 import，工具适配层、存储层与会话目录各自读取，本模块不自带任何执行逻辑。
 * 刻意不依赖任何业务模块，让存储核心不必反向 import 工具层（ADR-0024）。
 */

/**
 * 发布类入参的硬边界，越界即拒绝。
 * 主题与标签同为长度上限时以限定词区分（TOPIC_MAX_CHARS / TAG_MAX_CHARS），避免同名不同义。
 */
export const POST_BOUNDS = Object.freeze({
  TOPIC_MAX_CHARS: 128,
  CONTENT_MAX_CHARS: 65536,
  TAG_MAX_COUNT: 10,
  TAG_MAX_CHARS: 32
});

/**
 * 钳位而非拒绝的边界：越界值被夹进有效区间，调用方看到的仍是正常结果。
 * 握手等待预算（wait_ms）的钳位属传输层，由 native-message-transport 自己决定，不经过这里。
 */
export const CLAMP_BOUNDS = Object.freeze({
  DEFAULT_TTL_SECONDS: 3600,
  MAX_TTL_SECONDS: 86400,
  // board_list 一次最多列 20 条，session_query 一次最多列 50 条；两者上限相同，默认值不同。
  DEFAULT_LIST_LIMIT: 20,
  DEFAULT_SESSION_QUERY_LIMIT: 50,
  MAX_LIST_LIMIT: 100
});

/**
 * 同级会话目标的标识长度区间。下界即唯一前缀匹配所需的最短长度，上界覆盖规范 ID 与裸 uuid。
 */
export const TARGET_SESSION_ID_BOUNDS = Object.freeze({
  MIN_CHARS: 8,
  MAX_CHARS: 128
});

/**
 * 判定目标标识是否落在区间内，并生成越界文案。
 * 只做长度判定，不做通配符与自呼判定——那两条属于会话目录的解析流程。
 * 与 validatePostBounds 同形态：返回违规报文即拦截，返回 null 即放行。
 * @param {string} value 已转小写的目标标识
 * @param {string} toolName 触发的工具名，越界时写进报文
 * @returns {string | null} 合规时返回 null，否则返回 [InvalidParameter] 报文
 */
export function validateTargetLength(value, toolName) {
  if (typeof value !== 'string') {
    return `[InvalidParameter] ${toolName}: target_session_id must be a string.`;
  }
  if (value.length >= TARGET_SESSION_ID_BOUNDS.MIN_CHARS && value.length <= TARGET_SESSION_ID_BOUNDS.MAX_CHARS) {
    return null;
  }
  return `[InvalidParameter] ${toolName}: target_session_id must be ${TARGET_SESSION_ID_BOUNDS.MIN_CHARS}-${TARGET_SESSION_ID_BOUNDS.MAX_CHARS} characters, got ${value.length}.`;
}
