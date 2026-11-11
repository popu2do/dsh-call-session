/**
 * @module dsh-call-session/board-store
 * 公共黑板存储与数据契约
 */

/** 黑板条目生命周期状态枚举 */
export type BoardPostStatus = 'active' | 'archived' | 'expired';

/** 黑板清理动作类型 */
export type BoardClearAction = 'archive' | 'delete';

/**
 * 公共黑板条目核心数据结构
 */
export interface BoardPost {
  /** 条目唯一 ID，格式如 'post-1725300000000-abcd' */
  id: string;
  /** 业务分类/主题命名空间，如 'task:audit', 'artifact:build', 'spec:api' */
  topic: string;
  /** 主体内容，支持 Markdown、纯文本或 JSON 序列化字符串 */
  content: string;
  /** 检索标签列表，如 ['p0', 'blocked', 'ready-for-review'] */
  tags: string[];
  /** 发布者会话 ID */
  authorSessionId: string;
  /** 发布者会话人类可读标题 */
  authorTitle: string;
  /** 发布者所在工程工作区规范化路径 */
  authorWorkspace: string;
  /** 创建时间 ISO 8601 格式字符串 */
  createdAt: string;
  /** 创建时间戳，单位毫秒 */
  createdAtMs: number;
  /** 过期时间 ISO 8601 格式字符串 */
  expiresAt: string;
  /** 过期时间戳，单位毫秒 */
  expiresAtMs: number;
  /** 当前状态：活跃 active、归档 archived、过期 expired */
  status: BoardPostStatus;
  /** 可见性作用域 */
  scope: string;
  /** 结构化扩展元数据键值对 */
  metadata: Record<string, any>;
}

/**
 * 向黑板发布新条目入参
 */
export interface BoardPostArgs {
  /** 业务分类或主题名，必填 */
  topic: string;
  /** 消息主体正文，最大 64KB */
  content: string;
  /** 可选标签列表，最多 10 个 */
  tags?: string[];
  /** 生存时间，单位秒，默认 3600，最大 86400 */
  ttl?: number;
  /** 可选的结构化元数据键值对 */
  metadata?: Record<string, any>;
}

/**
 * 黑板标题摘要条目
 */
export interface BoardTitleItem {
  /** 条目 ID */
  id: string;
  /** 主题分类 */
  topic: string;
  /** 提取自元数据 title 字段或正文首行的标题 */
  title: string;
  /** 标签列表 */
  tags: string[];
  /** 发布者会话 ID */
  authorSessionId: string;
  /** 发布者会话人类可读标题 */
  authorTitle: string;
  /** 创建时间 ISO 8601 格式字符串 */
  createdAt: string;
  /** 距离过期的剩余分钟数 */
  remainingMinutes: number;
  /** 当前状态 */
  status?: BoardPostStatus;
  /** 扩展元数据 */
  metadata?: Record<string, any>;
}

/**
 * 查询黑板条目参数选项
 */
export interface BoardListOptions {
  /** 按条目唯一 ID 精确检索，例如 post-1725300000000-abcd */
  id?: string;
  /** 按完整主题过滤，例如 task:audit */
  topic?: string;
  /** 按主题前缀模糊过滤 (camelCase) */
  topicPrefix?: string;
  /** 按主题前缀模糊过滤 (snake_case) */
  topic_prefix?: string;
  /** 按单个标签检索 */
  tag?: string;
  /** 按作者会话 ID 检索 */
  author?: string;
  /** 状态过滤：'active' | 'archived' | 'expired' | 'all'，默认为 'active' */
  status?: 'active' | 'archived' | 'expired' | 'all';
  /** 返回结果数量限制，默认 20 条，最大 100 条 */
  limit?: number;
  /** 调用方所在工作区规范化路径 (camelCase) */
  callerWorkspace?: string;
  /** 是否跨工作区查询所有工作区的公告 (camelCase) */
  crossWorkspace?: boolean;
  /** 是否仅返回标题与元数据摘要。未指定 id 时默认为 true，指定 id 时默认为 false (camelCase) */
  titlesOnly?: boolean;
}

/**
 * 黑板列表查询返回结构
 */
export interface BoardListResult {
  /** 符合过滤条件的记录总数 */
  total: number;
  /** 本次实际返回记录数 */
  returned: number;
  /** 当前查询所处工作区 */
  workspace: string;
  /** 是否跨工作区查询 */
  crossWorkspace: boolean;
  /** 是否仅返回标题模式 */
  titlesOnly: boolean;
  /** 条目列表 */
  posts: (BoardPost | BoardTitleItem)[];
}

/**
 * 清理或撤销黑板条目入参
 */
export interface BoardClearOptions {
  /** 待清理条目唯一 ID，例如 post-1725300000000-abcd */
  id?: string;
  /** 按主题批量清理，例如 task:audit，未指定 id 时生效 */
  topic?: string;
  /** 清理动作：'archive' 归档；'delete' 删除，默认 'archive'。其他取值抛 [InvalidParameter]，不再兜底成归档 */
  action?: BoardClearAction;
  /**
   * 清理模式参数映射：'dismiss' 映射为 archive，'purge' 映射为 delete。
   * 工具入口只接受这两个取值，其他取值报 [InvalidParameter] 而不是按 dismiss 兜底；
   * 未传时按 dismiss 归档。
   */
  mode?: 'dismiss' | 'purge';
  /** 调用方工作区路径 */
  callerWorkspace?: string;
  /** 上下文对象，用于动态解析语言 */
  ctx?: any;
}

/**
 * 黑板清理执行返回结果
 */
export interface BoardClearResult {
  /** 清理操作是否成功 */
  success: boolean;
  /** 受影响的条目数量 */
  affectedCount: number;
  /** 实际执行的底层动作：'archive' | 'delete' */
  action: BoardClearAction;
  /** 操作结果描述 */
  message: string;
}

/**
 * BoardStore 构造配置选项
 */
export interface BoardStoreOptions {
  /** 主存储文件路径，默认指向 DSH home 下的 dsh-call-session/board.json */
  storagePath?: string;
  /** 备份文件路径，默认为 storagePath 追加 .bak */
  backupPath?: string;
  /** 黑板保留条目上限，按 FIFO 淘汰，默认 200 */
  maxPosts?: number;
  /** 数据持久化防抖延迟，单位毫秒，默认 300 */
  debounceMs?: number;
  /** 自定义日志记录器对象 */
  logger?: {
    info?(...args: any[]): void;
    warn?(...args: any[]): void;
    error?(...args: any[]): void;
    debug?(...args: any[]): void;
  } | Console;
  ctx?: any;
  config?: any;
}

/**
 * 规范化工程工作区路径：统一正斜杠、盘符小写并去除末尾斜杠
 *
 * @param rawPath 原始文件或目录路径
 * @returns 统一格式的规范化 POSIX 风格路径
 */
export declare function normalizeWorkspace(rawPath: string | null | undefined): string;

/**
 * 从黑板条目中安全提取人类可读标题
 * 优先读取 metadata.title，次选正文首行提取并去除 Markdown 标记
 *
 * @param post 黑板条目对象
 * @returns 提取得到的标题文本，默认 '(无标题内容)'
 */
/** 保留主题前缀集合（不区分大小写） */
export declare const RESERVED_TOPIC_PREFIXES: readonly string[];

/**
 * 校验主题是否属于保留主题或看板数据域。
 * 遵循 ADR-0001 与 ADR-0012：调用轨迹严格属于纯内存看板数据域，严禁作为持久化黑板条目发布。
 *
 * @param topic 待校验的主题字符串
 * @returns 是否属于保留主题
 */
export declare function isReservedTopic(topic: string | null | undefined): boolean;

/**
 * 获取保留主题拦截错误描述文本。
 *
 * @param topic 主题字符串
 * @returns 错误描述字符串
 */
export declare function getReservedTopicErrorMessage(topic: string): string;

export declare function extractTitle(post: BoardPost | Partial<BoardPost> | null | undefined): string;

/**
 * 解析 DeepSeek Harness 用户数据根目录：$DSH_HOME 优先，其次 ~/.dsh。
 * 空白覆盖视为未设置，绝不退化为工作目录。ADR-0035。
 *
 * @param env 环境变量来源，默认 process.env
 * @returns 绝对路径
 */
export declare function resolveDshHome(env?: NodeJS.ProcessEnv | Record<string, string | undefined>): string;

/**
 * 默认黑板存储文件路径：<harness home>/dsh-call-session/board.json。ADR-0035。
 *
 * @param env 环境变量来源，默认 process.env
 * @returns 绝对路径
 */
export declare function defaultStoragePath(env?: NodeJS.ProcessEnv | Record<string, string | undefined>): string;

/**
 * 把旧版留在插件目录内的黑板一次性搬到新位置，不删除旧文件。
 * 目标已存在时不覆盖；旧主文件缺失但旧备份存在时以备份为准。ADR-0035。
 *
 * @param legacyStoragePath 旧版存储路径
 * @param storagePath 新存储路径
 * @param logger 日志记录器
 * @returns 是否执行了拷贝
 */
export declare function migrateLegacyStorage(
  legacyStoragePath: string,
  storagePath: string,
  logger?: any
): boolean;

/**
 * 将作者的未清理活跃条目格式化为纯状态幂等的记名提醒文本。
 * 不包含动态时间戳，避免影响大模型缓存。
 *
 * @param posts 活跃条目列表
 * @returns 记名提醒文本，无条目时返回空字符串 ''
 */
export declare function formatAuthorReminderText(posts?: BoardPost[] | null, locale?: string): string;

/**
 * 标准化多态执行参数（支持单对象包装形式或按位置传入形式）
 */
export declare function normalizeExecParams(
  argsOrParams?: any,
  maybeExec?: any,
  maybeCtx?: any
): { args: any; exec: any; ctx: any };

/**
 * 公共黑板存储引擎：内存存储、防抖持久化与备份恢复
 */
export declare class BoardStore {
  /** 主文件物理存储路径 */
  storagePath: string;
  /** 备份物理存储路径 */
  backupPath: string;
  /** 最大条目容量上限 */
  maxPosts: number;
  /** 防抖延迟毫秒数 */
  debounceMs: number;
  /** 日志记录器 */
  logger: any;
  /** 内存条目索引映射 */
  posts: Map<string, BoardPost>;
  /** 内部防抖计时器引用 */
  flushTimer: NodeJS.Timeout | null;
  /** 是否正在执行写盘刷新 */
  isFlushing: boolean;
  /** 是否有在写盘期间产生的待写盘脏数据 */
  needsFlush: boolean;

  constructor(options?: BoardStoreOptions);

  /**
   * 同步初始化载入磁盘数据，主文件异常时尝试从 .bak 恢复
   */
  loadSync(): void;

  /**
   * 从 .bak 备份文件执行恢复
   */
  recoverFromBackup(): void;

  /**
   * 水合反序列化磁盘 JSON 数据至内存 Map
   */
  hydratePosts(data: { version?: number; updatedAt?: string; posts?: BoardPost[] }): void;

  /**
   * 执行容量限制淘汰：优先清理过期 expired，次选归档 archived，最后按 FIFO 淘汰最老活跃记录
   */
  enforceCapacityLimit(): void;

  /**
   * 发布/覆盖一条黑板条目
   */
  post(record: BoardPost): BoardPost;

  /**
   * 根据唯一 ID 获取黑板条目
   */
  get(id: string): BoardPost | undefined;

  /**
   * 查找由指定 Session 发布的、当前仍处于活跃且未过期的黑板条目列表
   *
   * @param authorSessionId 作者 Session ID
   * @param callerWorkspace 调用方工作区路径，可选
   */
  findActiveByAuthor(authorSessionId: string, callerWorkspace?: string): BoardPost[];

  /**
   * 按条件检索与过滤黑板条目列表
   */
  list(options?: BoardListOptions): BoardListResult;

  /**
   * 清理或撤销指定条目或主题
   */
  clear(options: BoardClearOptions): BoardClearResult;

  /**
   * 仅获取活跃黑板条目的轻量标题列表
   */
  listTitles(options?: { callerWorkspace?: string; crossWorkspace?: boolean }): BoardTitleItem[];

  /**
   * 将标题列表格式化为适合 Web 斜杠指令呈现的纯文本摘要
   */
  formatTitleDigest(titles?: BoardTitleItem[]): string;

  /**
   * 触发防抖延迟落盘调度
   */
  scheduleFlush(): void;

  /**
   * 执行原子写盘：写入临时文件后重命名替换主文件并备份
   */
  flushAtomic(): Promise<void>;

  /**
   * 销毁实例并持久化数据
   */
  close(): Promise<void>;

  /**
   * 解析调用方 Agent 的会话标识、标题与工作区上下文
   */
  resolveCallerContext(
    agent?: any,
    ctx?: any
  ): { authorSessionId: string; authorTitle: string; callerWorkspace: string };

  /**
   * 执行 board_post 领域操作：参数校验、保留主题拦截、调用方工作区解析与条目落盘
   */
  executePost(
    argsOrParams?: { args?: BoardPostArgs; exec?: any; ctx?: any } | BoardPostArgs,
    maybeExec?: any,
    maybeCtx?: any
  ): Promise<{
    success: boolean;
    postId?: string;
    topic?: string;
    authorSessionId?: string;
    createdAt?: string;
    expiresAt?: string;
    scope?: string;
    message?: string;
    error?: string;
  }>;

  /**
   * 执行 board_list 领域操作：作用域过滤、工作区隔离、摘要截断与结构化响应
   */
  executeList(
    argsOrParams?: { args?: any; exec?: any; ctx?: any } | any,
    maybeExec?: any,
    maybeCtx?: any
  ): Promise<{
    success: boolean;
    error?: string;
    count: number;
    scope: string;
    titlesOnly: boolean;
    posts: any[];
  }>;

  /**
   * 执行 board_clear 领域操作：条目/主题归档或物理删除与工作区隔离保护
   */
  executeClear(
    argsOrParams?: { args?: any; exec?: any; ctx?: any } | any,
    maybeExec?: any,
    maybeCtx?: any
  ): Promise<{
    success: boolean;
    clearedCount: number;
    action?: string;
    message?: string;
    error?: string;
  }>;

  /**
   * 获取调用方 Agent 在当前工作区内的有效未清理提醒文本
   */
  getAuthorReminder(agent?: any, ctx?: any, config?: any): string;
}

export { BoardStore as AtomicBoardStore };
