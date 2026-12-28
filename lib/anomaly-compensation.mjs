/**
 * Anomaly compensation: when a session dies in the error branch, notify every
 * caller still waiting on it, then clear the pending-task ledger in one pass.
 *
 * The notice is informational only. It is never a task_report and settles no
 * report obligation on either side (ADR-0048).
 */
import { getCatalog, resolveLocale } from './locales/index.mjs';
import {
  canonicalSessionId,
  resolveCanvasSessionDisplayTitle,
  resolveSessionTitle
} from './session-directory.mjs';
import { readHostService } from './host-services.mjs';
import {
  buildNativeUserMessage,
  classifyError,
  dispatchNativeMessage
} from './native-message-transport.mjs';

const NOTIFIED_CALL_ID_LIMIT = 1000;
const NOTIFY_COOLDOWN_MS = 5000;

export class AnomalyCompensation {
  /**
   * @param {any} callTelemetry 调用遥测与未结任务账本
   * @param {any} logger 日志记录器
   * @param {{ ctx?: any, config?: any, boardStore?: any, now?: () => number }} [options]
   */
  constructor(callTelemetry, logger, options = {}) {
    this.callTelemetry = callTelemetry;
    this.logger = logger;
    this.ctx = options.ctx || null;
    this.config = options.config || {};
    this.boardStore = options.boardStore || null;
    this.now = typeof options.now === 'function' ? options.now : Date.now;
    this._notifiedCallIds = new Set();
    this._lastNotifiedAt = new Map();
  }

  /**
   * 通知该会话名下未结待办的发起方，然后统一清账。
   *
   * 只处理 agent/error 这一支：载荷里的 error 是宿主当场抛出的原始错误，
   * 不能改读 agent.lastError，那里可能尚未赋值。
   *
   * @param {string} targetSessionId 异常终止的会话 ID
   * @param {unknown} error agent/error 载荷中的原始错误
   * @param {any} [agent] 目标 Agent 实例，仅用于读取展示标题
   */
  finalizeLedger(targetSessionId, error, agent) {
    if (!targetSessionId) return;
    const sessionId = String(targetSessionId).trim();
    if (!sessionId) return;

    let pending = [];
    try {
      pending = this.callTelemetry.getPendingTasksForSession(sessionId) || [];
    } catch (err) {
      this.logger?.debug?.(`[AnomalyCompensation] Pending task lookup failed for ${sessionId}: ${err?.message || err}`);
      return;
    }

    const now = this.now();
    const fresh = this._selectFreshTasks(sessionId, pending, now);

    // A previous cleanup may have thrown, leaving a ledger whose callIds are
    // already recorded as notified. Cleanup therefore runs whenever the ledger
    // was read, even when there is nothing fresh left to announce.
    try {
      if (fresh.length === 0) {
        this.logger?.debug?.(`[AnomalyCompensation] No unnotified pending tasks for ${sessionId}`);
      } else {
        const classified = classifyError(error);
        const targetTitle = this._resolveTargetTitle(sessionId, agent);
        const catalog = getCatalog(resolveLocale(this.ctx, this.config));
        for (const [callerSessionId, tasks] of this._groupByCaller(fresh)) {
          this._notifyCaller({ callerSessionId, tasks, sessionId, targetTitle, classified, catalog, now });
        }
      }
    } finally {
      try {
        this.callTelemetry.cleanupSession(sessionId);
      } catch (err) {
        this.logger?.debug?.(`[AnomalyCompensation] Ledger cleanup failed for ${sessionId}: ${err?.message || err}`);
      }
      this._lastNotifiedAt.set(sessionId, now);
    }
  }

  /**
   * 解析目标会话的展示标题，与会话看板口径一致；取不到时退回会话 ID。
   *
   * @param {string} sessionId
   * @param {any} [agent]
   * @returns {string}
   */
  _resolveTargetTitle(sessionId, agent) {
    const rawTitle = resolveSessionTitle(this.ctx, agent).trim();
    return rawTitle ? resolveCanvasSessionDisplayTitle(rawTitle, agent) : sessionId;
  }

  /**
   * 丢弃会话的冷却时间窗记录，供会话销毁、归档、移除时对称清理。
   *
   * @param {string | { id?: string }} sessionId
   */
  forgetSession(sessionId) {
    const id = typeof sessionId === 'string' ? sessionId.trim() : sessionId?.id;
    if (!id) return;
    this._lastNotifiedAt.delete(id);
  }

  /**
   * 过滤掉已通报过的 callId。没有 callId 的脏记录退回时间窗判据，
   * 有 callId 时时间窗永不压过新待办，避免新任务被冷却吞掉。
   *
   * @param {string} sessionId
   * @param {Array<object>} pending
   * @param {number} now
   * @returns {Array<object>}
   */
  _selectFreshTasks(sessionId, pending, now) {
    const fresh = [];
    const lastNotifiedAt = this._lastNotifiedAt.get(sessionId) || 0;
    for (const task of pending) {
      if (!task) continue;
      if (task.callId) {
        if (!this._notifiedCallIds.has(task.callId)) fresh.push(task);
        continue;
      }
      if (now - lastNotifiedAt >= NOTIFY_COOLDOWN_MS) fresh.push(task);
    }
    return fresh;
  }

  /**
   * 每个发起方一条通知，避免同一会话收到多条重复文案。
   *
   * @param {Array<object>} tasks
   * @returns {Map<string, Array<object>>}
   */
  _groupByCaller(tasks) {
    const groups = new Map();
    for (const task of tasks) {
      const callerSessionId = task.callerSessionId || 'unknown-caller';
      if (!groups.has(callerSessionId)) groups.set(callerSessionId, []);
      groups.get(callerSessionId).push(task);
    }
    return groups;
  }

  /**
   * 单播通报；发起方不在内存或投递失败时改投公共黑板。
   *
   * @param {object} params
   */
  _notifyCaller({ callerSessionId, tasks, sessionId, targetTitle, classified, catalog, now }) {
    const callTypes = Array.from(new Set(tasks.map(t => t.callType).filter(Boolean)));
    const body = catalog.messages.anomalyTerminationNotice({
      targetSessionId: sessionId,
      targetTitle,
      callTypes,
      category: classified.category,
      code: classified.code,
      message: classified.message
    });

    const callerAgent = this._resolveCallerAgent(callerSessionId);
    if (callerAgent) {
      try {
        const userMessage = buildNativeUserMessage({
          rawMessage: body,
          form: 'notice',
          callerSessionId: sessionId,
          callerTitle: targetTitle,
          callType: 'notice'
        });
        dispatchNativeMessage(callerAgent, userMessage);
        this._markNotified(tasks);
        return;
      } catch (err) {
        this.logger?.debug?.(`[AnomalyCompensation] Unicast to ${callerSessionId} failed, falling back to the board: ${err?.message || err}`);
      }
    } else {
      this.logger?.debug?.(`[AnomalyCompensation] Caller ${callerSessionId} is not live, falling back to the board`);
    }

    if (this._postFallback({ callerSessionId, tasks, sessionId, targetTitle, body, classified, now })) {
      this._markNotified(tasks);
    }
  }

  /**
   * 解析发起方 Agent：先按规范 ID 查，再回退裸 ID 与名册匹配，
   * 与 session-directory 的目标解析口径一致。
   *
   * @param {string} callerSessionId
   * @returns {any | null}
   */
  _resolveCallerAgent(callerSessionId) {
    const agents = readHostService(this.ctx, 'agents');
    if (!agents || typeof agents.get !== 'function') return null;
    const canonical = canonicalSessionId(String(callerSessionId));
    try {
      const direct = agents.get(canonical) || agents.get(callerSessionId);
      if (direct) return direct;
      if (typeof agents.list !== 'function') return null;
      return (agents.list() || []).find(
        a => a?.id && canonicalSessionId(String(a.id)) === canonical
      ) || null;
    } catch {
      return null;
    }
  }

  /**
   * 发起方不可达时把通报落到 report:fallback 主题，供其下次读板获知。
   * 条目显式带 status 与 createdAtMs，否则默认 active 列表读不到它。
   *
   * @param {object} params
   * @returns {boolean} 是否写入成功
   */
  _postFallback({ callerSessionId, tasks, sessionId, targetTitle, body, classified, now }) {
    const boardStore = this.boardStore || readHostService(this.ctx, 'boardStore');
    if (!boardStore || typeof boardStore.post !== 'function') return false;
    try {
      boardStore.post({
        id: `post-${now}-${Math.random().toString(36).slice(2, 8)}`,
        topic: 'report:fallback',
        content: body,
        tags: ['report', 'fallback'],
        authorSessionId: sessionId,
        authorTitle: targetTitle,
        createdAt: new Date(now).toISOString(),
        createdAtMs: now,
        status: 'active',
        scope: 'global',
        metadata: {
          targetSessionId: sessionId,
          targetTitle,
          callerSessionId,
          callId: tasks[0]?.callId || null,
          callIds: tasks.map(t => t.callId).filter(Boolean),
          crashedError: { category: classified.category, code: classified.code, message: classified.message }
        }
      });
      return true;
    } catch (err) {
      this.logger?.debug?.(`[AnomalyCompensation] Board fallback for ${callerSessionId} failed: ${err?.message || err}`);
      return false;
    }
  }

  /**
   * 记录已通报的 callId，并按上限淘汰最早条目。
   *
   * @param {Array<object>} tasks
   */
  _markNotified(tasks) {
    for (const task of tasks) {
      if (!task?.callId) continue;
      this._notifiedCallIds.add(task.callId);
      if (this._notifiedCallIds.size > NOTIFIED_CALL_ID_LIMIT) {
        const oldest = this._notifiedCallIds.values().next().value;
        this._notifiedCallIds.delete(oldest);
      }
    }
  }
}
