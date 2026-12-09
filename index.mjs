/**
 * DSH Cross-Session Collaboration & Blackboard Plugin
 *
 * Capabilities:
 * 1. Native Tools:
 *    - board_post, board_list, board_clear: Shared state blackboard storage and queries
 *    - session_call: In-process unicast communication (steer/followup)
 *    - session_query: Live session discovery with workspace filtering
 * 2. Lifecycle Disposal:
 *    - Reversible cleanup and state persistence on dispose
 */
import {
  BoardStore,
  AtomicBoardStore,
  extractTitle,
  formatAuthorReminderText,
  RESERVED_TOPIC_PREFIXES,
  isReservedTopic,
  getReservedTopicErrorMessage
} from './lib/board-store.mjs';
import { BoardToolsAdapter } from './lib/board-tools-adapter.mjs';
import {
  createTurnStoppingGuard,
  resolveAgentSessionId,
  MAX_REPORT_REMINDERS
} from './lib/turn-stopping-guard.mjs';
import {
  normalizeWorkspace,
  resolveRootContext
} from './lib/workspace.mjs';
import {
  getArchivedSessionIds,
  resolveSessionCwd,
  resolveSessionTitle,
  resolveAgentsService,
  executeSessionQuery
} from './lib/session-query.mjs';
import { SessionDirectory, resolveWorkspaceRegistry } from './lib/session-directory.mjs';
import {
  executeSessionCall
} from './lib/session-call.mjs';
import {
  dispatchNativeMessage,
  CALL_TYPES,
  DEFAULT_CALL_TYPE,
  buildNativeUserMessage,
  buildTransportPayload
} from './lib/native-message-transport.mjs';
import {
  PeerSessionFactory,
  executeSessionCreate,
  PEER_SESSION_CONSTANTS
} from './lib/session-create.mjs';
import {
  CallTelemetryRingBuffer,
  getCanvasTelemetry,
  getCallTelemetry,
  computeSessionShortId,
  resolveCanvasSessionDisplayTitle
} from './lib/call-telemetry.mjs';
import {
  resolveLocale,
  getCatalog,
  resolveMessages
} from './lib/locales/index.mjs';
import {
  installTelemetryWebSurface,
  authenticatedWebRoutes,
  createTelemetryHandler,
  TELEMETRY_ROUTE_PATH,
  WEB_SERVER_KEYS
} from './lib/web-telemetry-route.mjs';
import {
  registerNativeTools,
  buildToolDefinitions
} from './lib/tools-registry.mjs';

export const name = 'dsh-call-session';
export const inject = ['agents', 'tools', 'systemPrompt'];

let zInstance;
try {
  const mod = await import('@deepseek-ai/schemastery');
  zInstance = mod.default || mod;
} catch {
  // Fallback when schemastery is optional or not yet installed
}

/**
 * Schemastery-backed plugin configuration schema.
 */
export const Config = zInstance ? zInstance.object({
  enabled: zInstance.boolean().default(true).description('是否启用跨会话通信与公共黑板插件'),
  storagePath: zInstance.string().description('黑板持久化存储文件路径'),
  debounceMs: zInstance.natural().default(300).description('黑板数据持久化防抖延迟毫秒数'),
  maxCapacity: zInstance.natural().min(10).max(10000).default(200).description('公共黑板保留条目上限，按 FIFO 淘汰'),
  telemetryCapacity: zInstance.natural().min(10).max(2000).default(200).description('跨会话调用看板数据环形缓冲区保留上限，按 FIFO 淘汰'),
  promptSectionOrder: zInstance.natural().default(118).description('注入全局 System Prompt 的排序权重'),
  remindContextOrder: zInstance.natural().default(130).description('记名提醒注入 System Prompt Context 的排序权重'),
  locale: zInstance.union(['auto', 'zh', 'en']).default('auto').description('插件交互语言偏好')
}) : Object.freeze({
  enabled: true,
  debounceMs: 300,
  maxCapacity: 200,
  telemetryCapacity: 200,
  promptSectionOrder: 118,
  remindContextOrder: 130,
  locale: 'auto'
});

const DEFAULT_TASK_REMIND_CONTEXT_ORDER = 131;

/**
 * Builds the turn-stopping reminder as a native UserMessage.
 *
 * It goes out as a `notice` from the chased session itself, and as a UserMessage
 * because that is the only payload the host accepts on `agent.steer`; both reasons
 * are recorded once in lib/turn-stopping-guard.mjs. The header names the caller the
 * chased session actually owes, and falls back to naming the chase plainly.
 *
 * @param {string} rawMessage localised reminder text
 * @param {object} [agent] chased agent
 * @param {object} ctx Cordis context, used to read the session title
 * @param {Array<object>} [pendingTasks] pending hard tasks driving the chase
 * @returns {object} native UserMessage
 */
export function buildTurnReminderMessage(rawMessage, agent, ctx, pendingTasks = []) {
  const owedTo = pendingTasks[0];
  return buildNativeUserMessage({
    rawMessage,
    form: 'notice',
    callerSessionId: resolveAgentSessionId(agent),
    callerTitle: owedTo?.callerTitle || (owedTo?.callerSessionId ? owedTo.callerSessionId : 'Turn-stopping guard'),
    callType: 'notice'
  });
}

/**
 * 重启自检：返回当前进程里真正生效的实现状态。
 *
 * 取值读取的是本模块的导入绑定，钩子列表读取的是宿主 ctx 的监听器表，因此它
 * 检查的是当前加载的插件实例，而不是内存里可能残留的旧模块。重启宿主后先跑
 * 这一条，再去 GUI 或会话里实测，可以立刻分辨「新代码没加载」与「新代码没生效」。
 *
 * @param {object} ctx Cordis 上下文
 * @param {object} callTelemetry 账本实例
 * @param {object} guard 守卫实例（未装配时为 null）
 * @returns {object} 自检快照
 */
export function runtimeSelfCheck(ctx, callTelemetry, guard) {
  const listeners = typeof ctx?.getEventHandlers === 'function'
    ? (ctx.getEventHandlers('agent/turn-stopping') ?? [])
    : null;
  return Object.freeze({
    callTypes: Object.freeze([...CALL_TYPES]),
    defaultCallType: DEFAULT_CALL_TYPE,
    guard: Object.freeze({
      registered: Boolean(guard),
      listening: Array.isArray(listeners) && guard ? listeners.includes(guard.hookListener) : null,
      maxRemindersPerTurn: guard ? MAX_REPORT_REMINDERS : null
    }),
    ledger: Object.freeze({
      attached: Boolean(callTelemetry) && typeof callTelemetry?.getPendingTasksForSession === 'function'
    })
  });
}

/**
 * 把自检挂到 ctx 与 ctx.root 上，宿主内的插件、Web 路由与会话都可直接查询。
 *
 * @param {object} ctx Cordis 上下文
 * @param {object} callTelemetry 账本实例
 * @param {object} guard 守卫实例
 */
function installRuntimeSelfCheck(ctx, callTelemetry, guard) {
  const read = () => runtimeSelfCheck(ctx, callTelemetry, guard);
  for (const scope of [ctx, resolveRootContext(ctx)]) {
    if (!scope) continue;
    if (typeof scope.provide === 'function') {
      try { scope.provide('callSessionSelfCheck', read); } catch {}
    } else {
      try { scope.callSessionSelfCheck = read; } catch {}
    }
  }
}

/**
 * Returns model-facing cross-session collaboration instructions for System Prompt.
 *
 * @param {any} [ctx] Cordis context
 * @param {any} [config] Plugin configuration
 * @returns {string} Usage instructions in Markdown
 */
export function usageSectionText(ctx, config) {
  const currentLocale = resolveLocale(ctx, config);
  const catalog = getCatalog(currentLocale);
  return catalog.prompts.usageSection();
}

export const DISPATCHER_CONSTANTS = Object.freeze({
  TARGET_WILDCARDS: Object.freeze(new Set(['*', 'all', 'broadcast'])),
  LIMITS: Object.freeze({
    MIN_PREFIX_LENGTH: 8,
    SUMMARY_MAX_LENGTH: 120,
    MESSAGE_MAX_LENGTH: 4000
  }),
  CALL_TYPES
});

export {
  BoardStore,
  AtomicBoardStore,
  normalizeWorkspace,
  extractTitle,
  formatAuthorReminderText,
  RESERVED_TOPIC_PREFIXES,
  isReservedTopic,
  getReservedTopicErrorMessage,
  getArchivedSessionIds,
  resolveSessionCwd,
  resolveSessionTitle,
  resolveAgentsService,
  executeSessionQuery,
  executeSessionCall,
  dispatchNativeMessage,
  CALL_TYPES,
  DEFAULT_CALL_TYPE,
  buildTransportPayload,
  PeerSessionFactory,
  executeSessionCreate,
  PEER_SESSION_CONSTANTS,
  CallTelemetryRingBuffer,
  getCanvasTelemetry,
  getCallTelemetry,
  computeSessionShortId,
  resolveCanvasSessionDisplayTitle,
  installTelemetryWebSurface,
  authenticatedWebRoutes,
  createTelemetryHandler,
  TELEMETRY_ROUTE_PATH,
  WEB_SERVER_KEYS,
  SessionDirectory
};

const noopLogger = Object.freeze({
  debug() {},
  info() {},
  warn() {},
  error() {}
});

export function apply(ctx, config = {}) {
  const logger = (typeof ctx?.logger === 'function' ? ctx.logger('dsh-call-session') : null)
    || (typeof ctx?.get === 'function' ? (typeof ctx.get('logger') === 'function' ? ctx.get('logger')('dsh-call-session') : ctx.get('logger')) : null)
    || noopLogger;
  logger.debug?.('[dsh-call-session] Activating pure DSH Native Collaboration Plugin (zero HTTP, zero envelopes)...');

  const boardStore = new AtomicBoardStore({
    storagePath: config.storagePath,
    debounceMs: config.debounceMs ?? 300,
    maxPosts: config.maxCapacity ?? 200,
    logger,
    ctx,
    config
  });

  const boardToolsAdapter = new BoardToolsAdapter(boardStore, {
    ctx,
    config,
    logger
  });

  const callTelemetry = new CallTelemetryRingBuffer(config.telemetryCapacity ?? 200);
  if (typeof ctx.provide === 'function') {
    ctx.provide('callTelemetry', callTelemetry);
    ctx.provide('boardStore', boardStore);
  } else {
    ctx.callTelemetry = callTelemetry;
    ctx.boardStore = boardStore;
  }
  const rootCtx = resolveRootContext(ctx);
  if (rootCtx && typeof rootCtx.provide === 'function') {
    try { rootCtx.provide('callTelemetry', callTelemetry); } catch {}
    try { rootCtx.provide('boardStore', boardStore); } catch {}
  } else if (rootCtx) {
    try { rootCtx.callTelemetry = callTelemetry; } catch {}
    try { rootCtx.boardStore = boardStore; } catch {}
  }

  // Session lifecycle cleanup: current hosts renamed these events, so both the
  // current and the legacy names are attempted and the recognized one clears the ledger.
  const SESSION_LIFECYCLE_EVENTS = [
    'session/disposed',
    'session/dispose',
    'session/archive',
    'session/remove',
    'workspace/session-archived',
    'api-session/removed'
  ];
  const resolveEventSessionId = (payload) => {
    if (typeof payload === 'string') return payload;
    return payload?.session?.id ?? payload?.sessionId ?? payload?.id ?? null;
  };

  // Session archive cascade cleanup listener
  const workspaceRegistry = resolveWorkspaceRegistry(ctx);
  if (workspaceRegistry && typeof workspaceRegistry.on === 'function') {
    try {
      workspaceRegistry.on('archiveSession', (sessionId) => {
        callTelemetry.cleanupSession(sessionId);
      });
    } catch (err) {
      logger.debug?.(`[dsh-call-session] workspace archive hook unavailable: ${err?.message || err}`);
    }
  }
  if (typeof ctx.on === 'function') {
    const cleanupSessionEvent = (payload) => {
      const sessionId = resolveEventSessionId(payload);
      if (sessionId) callTelemetry.cleanupSession(sessionId);
    };
    for (const name of SESSION_LIFECYCLE_EVENTS) {
      try {
        ctx.on(name, cleanupSessionEvent);
      } catch {
        // Skip an event name this host does not recognize.
      }
    }
  }

  if (typeof ctx.effect === 'function') {
    // Cordis 4.2 dropped the 'dispose' event; own teardown through an effect cleanup.
    ctx.effect(() => async () => {
      logger.debug?.('[dsh-call-session] Disposing plugin, flushing pending writes...');
      try {
        callTelemetry.clear();
        await boardStore.close();
      } catch (err) {
        logger.warn?.(`[dsh-call-session] Error during dispose flush: ${err?.message || err}`);
      }
    });
  } else if (typeof ctx.on === 'function') {
    try {
      ctx.on('dispose', async () => {
        logger.debug?.('[dsh-call-session] Disposing plugin, flushing pending writes...');
        try {
          callTelemetry.clear();
          await boardStore.close();
        } catch (err) {
          logger.warn?.(`[dsh-call-session] Error during dispose flush: ${err?.message || err}`);
        }
      });
    } catch {
      // Hosts without the legacy dispose event never reach this handler.
    }
  }

  // Read-only telemetry Web surface for the Canvas view. A webless profile
  // keeps the plugin tool-only instead of blocking boot.
  try {
    installTelemetryWebSurface(ctx, { logger });
  } catch (err) {
    logger.warn?.(`[dsh-call-session] Telemetry web surface unavailable: ${err?.message || err}`);
  }

  if (config.enabled !== false && ctx.systemPrompt) {
    const usageSection = {
      name: 'dsh-call-session:usage',
      order: config.promptSectionOrder ?? 118,
      text: () => usageSectionText(ctx, config)
    };
    if (typeof ctx.systemPrompt.section === 'function') {
      // Current systemPrompt section API; 'add' remains the legacy fallback.
      ctx.systemPrompt.section(usageSection);
    } else if (typeof ctx.systemPrompt.add === 'function') {
      ctx.systemPrompt.add(usageSection.name, usageSection.text, { order: usageSection.order });
    }
  }

  if (config.enabled !== false && ctx.systemPrompt && typeof ctx.systemPrompt.context === 'function') {
    ctx.systemPrompt.context({
      name: 'board:remind',
      order: config.remindContextOrder ?? 130,
      text: (context) => boardToolsAdapter.getAuthorReminder(context?.agent, ctx, config)
    });
    ctx.systemPrompt.context({
      name: 'task:remind',
      order: DEFAULT_TASK_REMIND_CONTEXT_ORDER,
      text: (context) => {
        const sessionId = resolveAgentSessionId(context?.agent);
        return callTelemetry.getPendingTaskReminder(sessionId, ctx, config);
      }
    });
  }

  if (typeof ctx.on === 'function') {
    const guard = createTurnStoppingGuard({
      getPendingTasksForSession: callTelemetry.getPendingTasksForSession.bind(callTelemetry),
      buildReminder: (pendingTasks) => getCatalog(resolveLocale(ctx, config)).prompts.taskHardTurnReminder(pendingTasks),
      buildUserMessage: (rawMessage, agent, pendingTasks) => buildTurnReminderMessage(rawMessage, agent, ctx, pendingTasks),
      logger
    });

    ctx.on('agent/turn-stopping', guard.hookListener);
    const forgetSessionEvent = (payload) => {
      const sessionId = resolveEventSessionId(payload);
      if (sessionId) guard.forgetSession(sessionId);
    };
    for (const name of SESSION_LIFECYCLE_EVENTS) {
      try {
        ctx.on(name, forgetSessionEvent);
      } catch {
        // Skip an event name this host does not recognize.
      }
    }

    installRuntimeSelfCheck(ctx, callTelemetry, guard);
  }

  registerNativeTools(ctx, { boardStore, boardToolsAdapter, config, logger });

  logger.debug?.('[dsh-call-session] Plugin initialized.');
}

export const provide = ['callTelemetry', 'boardStore'];

export default {
  name,
  inject,
  provide,
  Config,
  apply,
  usageSectionText
};
