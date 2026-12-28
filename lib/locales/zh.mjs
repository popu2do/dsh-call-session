/**
 * Simplified Chinese (zh) Localization Catalog for dsh-call-session
 */
import { formatReminderItems, formatSessionQueryTable } from './table.mjs';
import { describeNamingNote } from './naming.mjs';
import { POST_BOUNDS, CLAMP_BOUNDS, TARGET_SESSION_ID_BOUNDS } from '../board-bounds.mjs';
import { PEER_SESSION_CONSTANTS } from '../session-safeguard.mjs';

// 边界数字一律从常量插值：schema 交出的每个上限只能靠描述传达（ADR-0045 5.2），
// 文案再抄一份数值，常量一改文案就撒谎，而测试只能事后发现。
const POST = POST_BOUNDS;
const CLAMP = CLAMP_BOUNDS;
const TARGET = TARGET_SESSION_ID_BOUNDS;
const PEER = PEER_SESSION_CONSTANTS;

export default {
  locale: 'zh',
  tools: {
    board_post: {
      name: 'board_post',
      description: '向公共黑板发布共享事实、状态或公告数据。其他会话可通过 board_list 按需读取。若需直接通知目标会话，请在发布后调用 session_call 并附带返回的 postId。',
      parameters: {
        topic: `主题或业务分类，例如 task:audit、spec:api。非空，最多 ${POST.TOPIC_MAX_CHARS} 字符。`,
        content: `发布的主体内容，支持 Markdown、纯文本或 JSON 字符串。非空，最大 ${POST.CONTENT_MAX_CHARS / 1024}KB。`,
        tags: `标签列表，用于分类与检索。例如 ['p0', 'blocked']。最多 ${POST.TAG_MAX_COUNT} 个，每个标签最多 ${POST.TAG_MAX_CHARS} 字符。`,
        ttl: `生存时间，单位为秒。默认 ${CLAMP.DEFAULT_TTL_SECONDS} 秒即 1 小时，最大 ${CLAMP.MAX_TTL_SECONDS} 秒即 24 小时。设为 0 表示使用默认值。`,
        metadata: '可选结构化元数据键值对，用于存储关联文件路径、版本号等。'
      }
    },
    board_list: {
      name: 'board_list',
      description: '查询公共黑板上的有效公告与共享状态。默认仅返回标题与元数据摘要 titles_only: true；支持通过 id 精确查阅单条详情，自动包含正文。默认仅限当前工程工作区。',
      parameters: {
        id: '按条目唯一 ID 精确检索，例如 post-1725300000000-abcd。指定 id 时 titles_only 默认自动分流为 false 以便直取正文。',
        topic: '按完整主题过滤，例如 task:audit。',
        topic_prefix: '按主题前缀过滤，例如 task:。',
        tag: '按单个标签过滤。',
        active_only: '是否仅返回未过期且未归档的活跃记录。默认为 true。',
        cross_workspace: '是否查询所有工作区的条目。默认为 false，即仅限当前工作区。',
        titles_only: '是否仅返回标题与元数据摘要，不含 content 正文。未指定 id 时默认为 true，指定 id 时默认为 false。',
        limit: `返回条数限制。默认 ${CLAMP.DEFAULT_LIST_LIMIT}，最大 ${CLAMP.MAX_LIST_LIMIT}。`
      }
    },
    board_clear: {
      name: 'board_clear',
      description: '清理或归档黑板上的指定条目或主题。',
      parameters: {
        id: '目标条目 ID，例如 post-1725300000000-abcd。',
        topic: '按主题批量清理，例如 task:audit。未指定 id 时生效。',
        mode: "清理模式：'dismiss' 归档保留记录，或 'purge' 物理删除。默认 'dismiss'，其他取值会被拒绝。"
      }
    },
    session_call: {
      name: 'session_call',
      description: '向指定存活会话发起单播调用。根据目标状态自动选择 steer 运行中引导或 followup 空闲唤醒。支持呼叫类别 notice 单向通报、task_soft 通知任务、task_hard 履约任务、task_report 任务汇报，并支持关联公共黑板条目 context_post_ids。',
      parameters: {
        target_session_id: `目标会话 Session ID。规范形态为 session-<uuid>，裸 uuid 与其等价且同样接受。${TARGET.MIN_CHARS}-${TARGET.MAX_CHARS} 字符，支持精确匹配或大于等于 ${TARGET.MIN_CHARS} 位的唯一前缀，不支持通配符与自身会话。`,
        message: `任务指令、过程汇报或通知内容，最大 ${PEER.MAX_MESSAGE_LENGTH} 字符。`,
        call_type: '呼叫类别与收敛语义：notice 单向通报，无需回复；task_soft 通知任务，回答前注入待办提示，不拦截轮次结束；task_hard 履约任务，必须回执，未回执时轮次收尾被停机守卫拦截；task_report 任务汇报与收口归档，注销待办。默认 task_soft。',
        context_post_ids: '引用的公共黑板条目 ID 列表。',
        wait_ms: '可选轻量握手等待毫秒数，默认 300 毫秒，超出 0-5000 的值按区间钳位。设为 0 表示即时返回不等待。'
      }
    },
    session_query: {
      name: 'session_query',
      description: '查询当前存活会话。默认仅返回当前工作区的会话；跨工作区查询请设置 cross_workspace: true。状态规范化为 running 或 idle。',
      parameters: {
        query: '搜索关键词，匹配 Session ID 或 Title。',
        running_only: '是否仅返回处于 running 状态的会话。默认为 false。',
        cross_workspace: '是否查询所有工作区的会话。默认为 false，即仅限当前工作区。',
        top_level_only: '是否仅列出顶层会话，排除子代理与临时会话。默认为 true。',
        limit: `返回条数限制。默认 ${CLAMP.DEFAULT_SESSION_QUERY_LIMIT}，最大 ${CLAMP.MAX_LIST_LIMIT}。`
      }
    },
    session_create: {
      name: 'session_create',
      description: '创建同级会话。会话运行在调用方工作区，除非通过 workspace 显式指定已注册的工作区；工作区子目录不是合法目标。用户要求新建会话、新开 session 或平级会话时使用。独立会话可长期并行运行，不同于临时子任务 subagent。默认继承当前会话的模型参数与预设配置，除非手动指定。',
      parameters: {
        title: `同级会话标题，不包含特权前缀与换行符，最多 ${PEER.MAX_TITLE_LENGTH} 字符。`,
        initial_message: `初始任务指令，会话创建后立即自动投递并启动第一轮。最大 ${PEER.MAX_MESSAGE_LENGTH} 字符。`,
      call_type: "初始消息的呼叫类别，默认 task_soft；需要对方回执时用 task_hard，只打招呼用 notice。",
        context_post_ids: '可选关联的黑板条目 ID 列表，将自动挂载至初始任务指令首部。最多 5 项，超出部分被截断。',
        model: '可选覆写目标会话所使用的模型 ID。默认继承当前会话模型，除非手动指定。',
        reasoning_effort: '可选覆写目标会话所使用的推理强度，例如 low、medium、high。默认继承当前会话推理强度，除非手动指定。',
        preset: '可选指定挂载的智能体预设 ID。默认继承当前会话或全局默认预设，除非手动指定。',
        workspace: '可选指定目标工作区路径。默认继承调用方工作区，显式指定时跨工作区创建 (ADR-0010)。',
        wait_ms: '可选轻量启动握手等待毫秒数，默认 300 毫秒，超出 0-5000 的值按区间钳位。设为 0 表示即时返回不等待。'
      }
    }
  },
  prompts: {
    usageSection: () => [
      '## 会话协作',
      '',
      '实时与其他存活会话协同：',
      '1. 发现会话：使用 `session_query` 查询存活会话，默认限定当前工作区，跨工作区发现请设置 `cross_workspace: true`。',
      '2. 单播调用：使用 `session_call` 向指定会话 `target_session_id` 发送任务、汇报或通知，不支持 * 或 all 等通配符，也不能呼叫自身会话。',
      '3. 创建同级会话：使用 `session_create` 在当前工作区创建独立同级会话。',
      '4. 共享黑板：使用 `board_post` 发布里程碑、任务或共享状态。使用 `board_list` 查询黑板条目，使用 `board_clear` 撤销或清理条目。',
      '',
      '`session_call` 调用意图与收敛规则：',
      '- `task_soft`：通知任务。派发建议、前置准备或轻量任务，接收方应通过单次 `task_report` 结算；会话在每步前收到系统上下文提示，但轮次结束不被拦截。',
      '- `task_hard`：履约任务。派发必须回执的任务，接收方轮次结束时若未通过 `task_report` 闭环，将被停机守卫拦截并追问。',
      '- `task_report`：任务汇报，交付结论或答复。结算并闭环未完结任务（FIFO 1:1），接收方知悉归档，无需回复。',
      '- `notice`：单向状态通报或客观知悉。纯通知属性，阅后即止，无汇报义务，接收方不调用 `session_call` 回复。',
      '- 通信自主收敛守则：由双方模型根据类别语义与业务上下文自主收敛，严禁单纯回复“收到”或“明白”等无实质内容的客套回复。',
      '- 选型要点：要求对方新开一条独立会话长期并行，用 `session_create`；向已有会话派活或回执，用 `session_call`；只有当前会话内部的临时子任务才用 `subagent`。派活时按对方是否必须回执选 `task_soft` 或 `task_hard`；收到他人派发的任务并交付结论时用 `task_report`，不要用它发起新任务。',
      // 路由单独成行而不再并进「选型要点」：事故里派发被写成了 task_report，语义描述照旧没法暴露，只有意图与 call type 的对应关系能一眼查出来
      '- 意图路由：请对方做事是派发，需要回执用 `task_hard`，不需要回执用 `task_soft`；交付自己做完的活是汇报，用 `task_report`。请求他人评审属于派发，不是汇报。',
      '',
      'session_create 与 subagent 的分工：',
      '- 使用 `session_create`：创建同级会话。用户要求新建会话、新开 session 或平级会话时使用。独立会话可长期并行运行，不同于临时子任务 subagent。默认继承当前会话的模型参数与预设配置，除非手动指定。',
      '- 使用 `subagent`：仅用于会话内部的临时子任务委派，调用方会话需要同步等待或收集其结果。',
      '',
      '参数命名：',
      // 命名约定正文在 lib/locales/naming.mjs，工具描述与报错共用同一句，避免三处各自漂移
      `- ${describeNamingNote('zh')}`,
      '- 收到 `[InvalidParameter]` 提示未声明参数时，按报错里的 `Declared parameters` 逐一改写，不要照抄上一步出参字段名。'
    ].join('\n'),
    authorReminder: (posts) => {
      const data = formatReminderItems(posts, 3, '、');
      if (!data) return '';
      const countStr = data.extra > 0 ? ` 等共 ${data.count} 条` : '';
      return `你在公共黑板上有 ${data.count} 条尚未清理的有效条目，包括 ${data.items}${countStr}，任务完成后请调用 board_clear 及时清理。`;
    },
    taskReminder: (tasks) => {
      if (!Array.isArray(tasks) || tasks.length === 0) return '';
      const callers = Array.from(new Set(tasks.map(t => t.callerTitle || t.callerSessionId))).slice(0, 3).join('、');
      const count = tasks.length;
      const countStr = count > 1 ? `（共 ${count} 项）` : '';
      return `[Pending Tasks] 你有来自 ${callers} 的未结办协作任务${countStr}，任务完成后请通过 session_call(call_type='task_report') 及时向发起方回传结果。`;
    },
    taskHardTurnReminder: (tasks) => {
      if (!Array.isArray(tasks) || tasks.length === 0) return '';
      const callers = Array.from(new Set(tasks.map(t => t.callerTitle || t.callerSessionId))).slice(0, 3).join('、');
      const count = tasks.length;
      const countStr = count > 1 ? `（共 ${count} 项）` : '';
      return `[Task Hard Obligation] 你尚有来自 ${callers} 的履约任务未回执${countStr}。请调用 session_call(call_type='task_report') 汇报结果后方可结项。`;
    }
  },
  messages: {
    boardPostSuccess: (postId) => `[Board] 已发布条目 #${postId}`,
    boardPostFailure: (error) => `[Board] 发布失败: ${error}`,
    boardClearSuccess: (count, action) => `已${action === 'delete' || action === 'purge' ? '删除' : '归档'} ${count} 条黑板条目。`,
    boardClearFailure: (error) => `[Board] 清理失败: ${error}`,
    sessionCallSuccess: (targetSessionId, deliveryMode, callType, executionState, deliveryState) => {
      const isRunning = executionState === 'running';
      const isPending = executionState === 'pending' || deliveryState === 'enqueued';
      const stateNote = isRunning ? '已确认物理运行' : (isPending ? '已入信箱排队中，未确认物理运行' : '已投递');
      const convergenceNote = (callType === 'task_soft' || callType === 'task_hard')
        ? (isPending ? '已入信箱等待调度，建议后续调用 session_query 确认进展' : '已派发任务等待目标回传，无需重复轮询')
        : (callType === 'task_report' ? '已完成任务汇报，无需回复' : '单向通报阅后即止，无需回复');
      return `[Session] 已通过单播 ${deliveryMode} 投递至目标会话 [${targetSessionId}]，类型为 ${callType}（${stateNote}；${convergenceNote}）`;
    },
    sessionCallFailure: (error) => `[Session] 呼叫失败: ${error || '未知错误'}`,
    sessionCreateSuccess: (sessionId, title, status, generation, executionState, deliveryState, hasInitialMessage) => {
      const isRunning = executionState === 'running' || status === 'running';
      const isError = status === 'error' || executionState === 'crashed';
      const stateNote = isError ? '启动崩溃' : (isRunning ? '已确认物理运行' : (status === 'idle' ? '就绪待命' : '排队中'));
      const convergenceSuffix = (!isError && hasInitialMessage) ? '；初始任务已派发，等待目标回传，无需重复轮询' : '';
      return `[Session] 成功创建同级会话 [${sessionId}] "${title}"，状态为 ${status}（${stateNote}，代际 ${generation}${convergenceSuffix}）`;
    },
    sessionCreateFailure: (error) => `[Session] 创建同级会话失败: ${error || '未知错误'}`,
    anomalyTerminationNotice: ({ targetSessionId, targetTitle, callTypes, category, code, message }) => {
      const titleSuffix = targetTitle && targetTitle !== targetSessionId ? `（${targetTitle}）` : '';
      const typeText = callTypes.length > 0 ? callTypes.join('、') : '未知';
      return `[异常终止通报] 目标会话 [${targetSessionId}]${titleSuffix} 在错误分支异常终止。\n原调用类别: ${typeText}\n失败码: ${code}\n失败消息: ${message}\n错误类别: ${category}\n\n这是异常终止通报，不构成任务回执，不要当 task_report 结算；相关未结待办已从账本清除。`;
    },
    sessionQueryEmpty: (counts) => `### 会话概览\n\n未找到匹配的会话。\n\n**总计:** ${counts.total} | **运行中:** ${counts.active} | **就绪:** ${counts.idle}`,
    sessionQueryOverview: (rows, counts) => formatSessionQueryTable(
      rows,
      counts,
      { title: '会话概览', sessionId: '会话 ID', sessionTitle: '标题', status: '状态', workspace: '工作区', current: '当前会话', untitled: '无标题', yes: '是', no: '否' },
      { total: '总计', active: '运行中', idle: '就绪' }
    )
  }
};