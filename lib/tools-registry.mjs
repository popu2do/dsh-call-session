/**
 * DSH Native Tools Registry Module
 *
 * Encapsulates registration, schemas, dual-layer output rendering,
 * and dispatch execution for all 6 native collaboration tools:
 * - board_post, board_list, board_clear
 * - session_call, session_query, session_create
 */

import { executeSessionCall } from './session-call.mjs';
import { CALL_TYPES, DEFAULT_CALL_TYPE } from './native-message-transport.mjs';
import { executeSessionQuery } from './session-directory.mjs';
import { PeerSessionFactory } from './session-create.mjs';
import { resolveLocale, getCatalog, resolveMessages } from './locales/index.mjs';
import { describeNamingNote, describeRejectionNote } from './locales/naming.mjs';
import { BoardToolsAdapter } from './board-tools-adapter.mjs';

const noopLogger = Object.freeze({
  debug() {},
  info() {},
  warn() {},
  error() {}
});

function renderToolMessage(value, fallbackFn) {
  if (value?.message) return value.message;
  return typeof fallbackFn === 'function' ? fallbackFn() : '';
}

function assertNoUndeclaredProperties(toolName, args, declaredSet, locale) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return;
  }
  const extraKeys = Object.keys(args).filter(key => !declaredSet.has(key));
  if (extraKeys.length > 0) {
    // 拒绝信息必须自证契约（ADR-0039 4.3、ADR-0045 4.3）：模型看不到入参 schema 时，只能靠这条报错找到合法键
    const declared = [...declaredSet].join(', ') || 'none';
    // 命名纠偏单独一句：被拒的往往正是出参写法，只说「未声明」模型仍会照抄出参重试（ADR-0046）
    const namingNote = describeRejectionNote(locale, extraKeys[0]);
    throw new Error(`[InvalidParameter] ${toolName}: undeclared parameter(s): ${extraKeys.join(', ')}. Declared parameters: ${declared}. ${namingNote}`);
  }
}

/**
 * 原生工具名清单，六个工具共用同一套命名规约。
 */
export const NATIVE_TOOL_NAMES = Object.freeze([
  'board_post',
  'board_list',
  'board_clear',
  'session_call',
  'session_query',
  'session_create'
]);

/**
 * 给工具描述追加命名尾注，装配期算一次并缓存，避免每次渲染重新拼串。
 *
 * @param {string} locale 语言标签
 * @returns {(description: string) => string}
 */
function namingNoteAppender(locale) {
  const note = describeNamingNote(locale);
  const cache = new Map();
  return (description) => {
    const cached = cache.get(description);
    if (cached !== undefined) return cached;
    const next = `${description}\n\n${note}`;
    cache.set(description, next);
    return next;
  };
}

/**
 * 构造 6 大原生工具定义列表
 *
 * @param {any} ctx Cordis 根上下文
 * @param {object} options
 * @param {any} [options.boardStore] 黑板存储实例
 * @param {BoardToolsAdapter} [options.boardToolsAdapter] 黑板工具适配器实例
 * @param {any} [options.config] 插件配置
 * @param {any} [options.logger] 日志记录器
 * @returns {any[]}
 */
export function buildToolDefinitions(ctx, options = {}) {
  const { boardStore, config = {}, logger = noopLogger } = options;
  const boardToolsAdapter = options.boardToolsAdapter
    || (boardStore ? new BoardToolsAdapter(boardStore, { ctx, config, logger }) : null);
  const currentLocale = resolveLocale(ctx, config);
  const catalog = getCatalog(currentLocale);
  const withNamingNote = namingNoteAppender(currentLocale);

  const tools = [
    // 1. board_post
    {
      name: 'board_post',
      description: withNamingNote(catalog.tools.board_post.description),
      isConcurrencySafe: () => true,
      parameters: {
        type: 'object',
        properties: {
          topic: {
            type: 'string',
            description: catalog.tools.board_post.parameters.topic
          },
          content: {
            type: 'string',
            description: catalog.tools.board_post.parameters.content
          },
          tags: {
            type: 'array',
            items: { type: 'string' },
            description: catalog.tools.board_post.parameters.tags
          },
          ttl: {
            type: 'integer',
            default: 3600,
            description: catalog.tools.board_post.parameters.ttl
          },
          metadata: {
            type: 'object',
            description: catalog.tools.board_post.parameters.metadata
          }
        },
        required: ['topic', 'content'],
        additionalProperties: false
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            postId: { type: 'string' },
            topic: { type: 'string' },
            authorSessionId: { type: 'string' },
            createdAt: { type: 'string' },
            expiresAt: { type: 'string' },
            scope: { type: 'string' },
            message: { type: 'string' },
            error: { type: 'string' }
          },
          additionalProperties: false
        },
        render(_args, value) {
          return [{
            type: 'text',
            text: renderToolMessage(value, () => value?.success ? resolveMessages(ctx, config).boardPostSuccess(value?.postId) : resolveMessages(ctx, config).boardPostFailure(value?.error))
          }];
        }
      },
      execute: (args, exec) => {
        return boardToolsAdapter.executePost({ args, exec, ctx });
      }
    },

    // 2. board_list
    {
      name: 'board_list',
      description: withNamingNote(catalog.tools.board_list.description),
      isConcurrencySafe: () => true,
      parameters: {
        type: 'object',
        properties: {
          id: {
            type: 'string',
            description: catalog.tools.board_list.parameters.id
          },
          topic: {
            type: 'string',
            description: catalog.tools.board_list.parameters.topic
          },
          topic_prefix: {
            type: 'string',
            description: catalog.tools.board_list.parameters.topic_prefix
          },
          tag: {
            type: 'string',
            description: catalog.tools.board_list.parameters.tag
          },
          active_only: {
            type: 'boolean',
            default: true,
            description: catalog.tools.board_list.parameters.active_only
          },
          cross_workspace: {
            type: 'boolean',
            default: false,
            description: catalog.tools.board_list.parameters.cross_workspace
          },
          titles_only: {
            type: 'boolean',
            default: true,
            description: catalog.tools.board_list.parameters.titles_only
          },
          limit: {
            type: 'integer',
            default: 20,
            description: catalog.tools.board_list.parameters.limit
          }
        },
        additionalProperties: false
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            error: { type: 'string' },
            count: { type: 'number' },
            scope: { type: 'string' },
            titlesOnly: { type: 'boolean' },
            posts: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  id: { type: 'string' },
                  topic: { type: 'string' },
                  content: { type: 'string' },
                  tags: { type: 'array', items: { type: 'string' } },
                  authorSessionId: { type: 'string' },
                  authorTitle: { type: 'string' },
                  authorWorkspace: { type: 'string' },
                  createdAt: { type: 'string' },
                  expiresAt: { type: 'string' },
                  status: { type: 'string' },
                  scope: { type: 'string' }
                },
                additionalProperties: true
              }
            }
          },
          additionalProperties: false
        },
        render(_args, value) {
          return [{
            type: 'text',
            text: JSON.stringify(value, null, 2)
          }];
        }
      },
      execute: (args, exec) => {
        return boardToolsAdapter.executeList({ args, exec, ctx });
      }
    },

    // 3. board_clear
    {
      name: 'board_clear',
      description: withNamingNote(catalog.tools.board_clear.description),
      isConcurrencySafe: () => true,
      parameters: {
        type: 'object',
        properties: {
          id: {
            type: 'string',
            description: catalog.tools.board_clear.parameters.id
          },
          topic: {
            type: 'string',
            description: catalog.tools.board_clear.parameters.topic
          },
          mode: {
            type: 'string',
            enum: ['dismiss', 'purge'],
            default: 'dismiss',
            description: catalog.tools.board_clear.parameters.mode
          }
        },
        additionalProperties: false
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            clearedCount: { type: 'number' },
            action: { type: 'string' },
            message: { type: 'string' },
            error: { type: 'string' }
          },
          additionalProperties: false
        },
        render(_args, value) {
          return [{
            type: 'text',
            text: renderToolMessage(value, () => value?.success ? resolveMessages(ctx, config).boardClearSuccess(value?.clearedCount, value?.action) : resolveMessages(ctx, config).boardClearFailure(value?.error))
          }];
        }
      },
      execute: (args, exec) => {
        return boardToolsAdapter.executeClear({ args, exec, ctx });
      }
    },

    // 4. session_call
    {
      name: 'session_call',
      description: withNamingNote(catalog.tools.session_call.description),
      isConcurrencySafe: () => true,
      parameters: {
        type: 'object',
        properties: {
          target_session_id: {
            type: 'string',
            description: catalog.tools.session_call.parameters.target_session_id
          },
          message: {
            type: 'string',
            description: catalog.tools.session_call.parameters.message
          },
          call_type: {
            type: 'string',
            enum: [...CALL_TYPES],
            default: DEFAULT_CALL_TYPE,
            description: catalog.tools.session_call.parameters.call_type
          },
          context_post_ids: {
            type: 'array',
            items: { type: 'string' },
            description: catalog.tools.session_call.parameters.context_post_ids
          },
          wait_ms: {
            type: 'integer',
            description: catalog.tools.session_call.parameters.wait_ms
          }
        },
        required: ['target_session_id', 'message'],
        additionalProperties: false
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            targetSessionId: { type: 'string' },
            targetTitle: { type: 'string' },
            targetStatus: { type: 'string' },
            deliveryMode: { type: 'string' },
            callType: { type: 'string' },
            callerSessionId: { type: 'string' },
            contextPostIds: {
              type: 'array',
              items: { type: 'string' }
            },
            deliveryState: { type: 'string' },
            executionState: { type: 'string' },
            message: { type: 'string' },
            error: {
              oneOf: [
                { type: 'string' },
                { type: 'object' },
                { type: 'null' }
              ]
            }
          },
          additionalProperties: false
        },
        render(_args, value) {
          const err = typeof value?.error === 'object' && value?.error !== null ? (value.error.message || JSON.stringify(value.error)) : value?.error;
          return [{
            type: 'text',
            text: renderToolMessage(value, () => value?.success ? resolveMessages(ctx, config).sessionCallSuccess(value?.targetSessionId, value?.deliveryMode, value?.callType, value?.executionState, value?.deliveryState) : resolveMessages(ctx, config).sessionCallFailure(err))
          }];
        }
      },
      execute: async (args, exec) => {
        return executeSessionCall({ ctx, args, exec, options: { logger, config } });
      }
    },

    // 5. session_query
    {
      name: 'session_query',
      description: withNamingNote(catalog.tools.session_query.description),
      isConcurrencySafe: () => true,
      parameters: {
        type: 'object',
        properties: {
          query: {
            type: 'string',
            description: catalog.tools.session_query.parameters.query
          },
          running_only: {
            type: 'boolean',
            default: false,
            description: catalog.tools.session_query.parameters.running_only
          },
          cross_workspace: {
            type: 'boolean',
            default: false,
            description: catalog.tools.session_query.parameters.cross_workspace
          },
          top_level_only: {
            type: 'boolean',
            default: true,
            description: catalog.tools.session_query.parameters.top_level_only
          },
          limit: {
            type: 'integer',
            default: 50,
            description: catalog.tools.session_query.parameters.limit
          }
        },
        additionalProperties: false
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            totalCount: { type: 'integer' },
            activeCount: { type: 'integer' },
            idleCount: { type: 'integer' },
            errorCount: { type: 'integer' },
            scope: { type: 'string' },
            sessions: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  sessionId: { type: 'string' },
                  title: { type: 'string' },
                  status: { type: 'string', enum: ['running', 'idle', 'error'] },
                  error: {
                    oneOf: [
                      { type: 'object' },
                      { type: 'string' },
                      { type: 'null' }
                    ]
                  },
                  workspace: { type: 'string' },
                  cwd: { type: 'string' },
                  isCurrent: { type: 'boolean' }
                },
                required: ['sessionId', 'title', 'status', 'workspace', 'isCurrent']
              }
            }
          },
          required: ['totalCount', 'activeCount', 'idleCount', 'sessions']
        },
        render(_args, value) {
          const sessions = Array.isArray(value?.sessions) ? value.sessions : [];
          const total = typeof value?.totalCount === 'number' ? value.totalCount : sessions.length;
          const active = typeof value?.activeCount === 'number' ? value.activeCount : sessions.filter(s => s.status === 'running').length;
          const idle = typeof value?.idleCount === 'number' ? value.idleCount : sessions.filter(s => s.status === 'idle').length;

          const counts = { total, active, idle };
          const msg = resolveMessages(ctx, config);
          if (sessions.length === 0) {
            return [{
              type: 'text',
              text: msg.sessionQueryEmpty(counts)
            }];
          }

          return [{
            type: 'text',
            text: msg.sessionQueryOverview(sessions, counts)
          }];
        }
      },
      execute: async (args, exec) => {
        return executeSessionQuery({ ctx, args, exec });
      }
    },

    // 6. session_create
    {
      name: 'session_create',
      description: withNamingNote(catalog.tools.session_create.description),
      isConcurrencySafe: () => true,
      parameters: {
        type: 'object',
        properties: {
          title: {
            type: 'string',
            description: catalog.tools.session_create.parameters.title
          },
          initial_message: {
            type: 'string',
            description: catalog.tools.session_create.parameters.initial_message
          },
          call_type: {
            type: 'string',
            enum: [...CALL_TYPES],
            default: DEFAULT_CALL_TYPE,
            description: catalog.tools.session_create.parameters.call_type
          },
          context_post_ids: {
            type: 'array',
            items: { type: 'string' },
            description: catalog.tools.session_create.parameters.context_post_ids
          },
          model: {
            type: 'string',
            description: catalog.tools.session_create.parameters.model
          },
          reasoning_effort: {
            type: 'string',
            description: catalog.tools.session_create.parameters.reasoning_effort
          },
          preset: {
            type: 'string',
            description: catalog.tools.session_create.parameters.preset
          },
          workspace: {
            type: 'string',
            description: catalog.tools.session_create.parameters.workspace
          },
          wait_ms: {
            type: 'integer',
            description: catalog.tools.session_create.parameters.wait_ms
          }
        },
        additionalProperties: false
      },
      output: {
        schema: {
          type: 'object',
          properties: {
            success: { type: 'boolean' },
            sessionId: { type: 'string' },
            title: { type: 'string' },
            workspace: { type: 'string' },
            status: { type: 'string' },
            generation: { type: 'number' },
            bootstrapPostId: {
              oneOf: [
                { type: 'string' },
                { type: 'null' }
              ]
            },
            contextPostIds: {
              type: 'array',
              items: { type: 'string' }
            },
            deliveryState: { type: 'string' },
            executionState: { type: 'string' },
            error: {
              oneOf: [
                { type: 'string' },
                { type: 'object' },
                { type: 'null' }
              ]
            },
            message: { type: 'string' }
          },
          additionalProperties: false
        },
        render(_args, value) {
          const err = typeof value?.error === 'object' && value?.error !== null ? (value.error.message || JSON.stringify(value.error)) : value?.error;
          const hasTask = Boolean(typeof _args?.initial_message === 'string' && _args.initial_message.trim());
          return [{
            type: 'text',
            text: renderToolMessage(value, () => value?.success ? resolveMessages(ctx, config).sessionCreateSuccess(value?.sessionId, value?.title, value?.status, value?.generation, value?.executionState, value?.deliveryState, hasTask) : resolveMessages(ctx, config).sessionCreateFailure(err))
          }];
        }
      },
      execute: async (args, exec) => {
        const effectiveStore = boardStore || boardToolsAdapter?.store || null;
        const factory = new PeerSessionFactory(ctx, { boardStore: effectiveStore, config });
        return factory.create({ args, exec, options: { config } });
      }
    }
  ];

  return applyStrictArgumentGuard(tools, currentLocale);
}

/**
 * 严格入参闸门：合法键在装配期编译成 Set（ADR-0039 5.2），避免每次调用重建。
 *
 * 定义以新对象返回而不是就地改写，夹具在装配产物之上派生定义时闸门因此按新 schema 重新编译；
 * 若改成就地写死 execute，派生出来的定义会绕过闸门，测试覆盖的就不再是生产路径。
 *
 * @param {any[]} tools 工具定义列表
 * @param {string} [locale] 语言标签，决定拒绝信息里的命名纠偏句
 * @returns {any[]} 过闸后的新列表
 */
export function applyStrictArgumentGuard(tools, locale = 'en') {
  return tools.map(tool => {
    if (tool.parameters?.additionalProperties !== false || typeof tool.execute !== 'function') {
      return tool;
    }
    const declaredSet = new Set(Object.keys(tool.parameters.properties || {}));
    const originalExecute = tool.execute;
    return {
      ...tool,
      execute: (args, exec) => {
        assertNoUndeclaredProperties(tool.name, args, declaredSet, locale);
        return originalExecute(args, exec);
      }
    };
  });
}

/**
 * 注册插件全量原生工具至 Cordis 工具注册表
 *
 * @param {any} ctx Cordis 根上下文
 * @param {object} options
 * @param {any} [options.boardStore] 黑板存储实例
 * @param {BoardToolsAdapter} [options.boardToolsAdapter] 黑板工具适配器实例
 * @param {any} [options.config] 插件配置
 * @param {any} [options.logger] 日志记录器
 */
export function registerNativeTools(ctx, options = {}) {
  const logger = options.logger || noopLogger;
  if (!ctx.tools || typeof ctx.tools.register !== 'function') {
    return;
  }

  const registerSafe = (toolDef) => {
    try {
      const existing = typeof ctx.tools?.get === 'function' ? ctx.tools.get(toolDef.name) : null;
      if (existing) {
        logger.debug?.(`[dsh-call-session] Tool "${toolDef.name}" is already in registry, updating execute/output.`);
        existing.execute = toolDef.execute;
        if (toolDef.output) existing.output = toolDef.output;
        return;
      }
      ctx.tools.register(toolDef);
      logger.debug?.(`[dsh-call-session] Tool "${toolDef.name}" registered successfully.`);
    } catch (err) {
      logger.warn?.(`[dsh-call-session] Failed to register tool "${toolDef.name}": ${err?.message || err}`);
    }
  };

  const tools = buildToolDefinitions(ctx, options);
  for (const tool of tools) {
    registerSafe(tool);
  }
}
