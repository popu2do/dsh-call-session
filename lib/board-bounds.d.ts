/**
 * @module dsh-call-session/lib/board-bounds
 * Declarations for the input bounds shared by the board tools and the board store.
 */

export interface PostBounds {
  readonly TOPIC_MAX_CHARS: number;
  readonly CONTENT_MAX_CHARS: number;
  readonly TAG_MAX_COUNT: number;
  readonly TAG_MAX_CHARS: number;
}

export interface ClampBounds {
  readonly DEFAULT_TTL_SECONDS: number;
  readonly MAX_TTL_SECONDS: number;
  readonly DEFAULT_LIST_LIMIT: number;
  readonly DEFAULT_SESSION_QUERY_LIMIT: number;
  readonly MAX_LIST_LIMIT: number;
}

export interface TargetSessionIdBounds {
  readonly MIN_CHARS: number;
  readonly MAX_CHARS: number;
}

export declare const POST_BOUNDS: PostBounds;
export declare const CLAMP_BOUNDS: ClampBounds;
export declare const TARGET_SESSION_ID_BOUNDS: TargetSessionIdBounds;

/**
 * 判定目标标识是否落在 TARGET_SESSION_ID_BOUNDS 区间内。
 * @param value 已转小写的目标标识
 * @param toolName 触发的工具名，越界时写进报文
 * @returns 合规时返回 null，否则返回 [InvalidParameter] 报文
 */
export declare function validateTargetLength(value: string, toolName: string): string | null;
