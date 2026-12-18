import { getContext } from '../../../extensions.js';
import { settings } from './index-state.js';
import { executeTool, riskOf } from './index-risk.js';
import { activeTools } from './tools.js';
import {
    CHAT_TOOL_DISPATCHER,
    chatToolApprovalMessage,
    chatToolApprovalRequired,
    chatToolNamesToPurge,
    dispatcherDefinition,
    shouldAttachChatTools,
} from './chat-tools-pure.js';
import { isOwnInjectKey } from './residue-pure.js';

/* ------------------------------ 聊天内工具注册 ------------------------------
 * 只在用户显式打开「允许聊天模型调用 Agent 工具」时，注册 **一个** 总入口 `stagent`。
 *
 * 默认不注册；即使用户手动开启，也只注册一个总入口。
 * shouldRegister 每次请求都会回调，关闭开关后立即不再附着。
 */

function currentContext() {
    try {
        return getContext();
    } catch {
        return null;
    }
}

/** ToolManager 里当前注册的全部工具名（拿不到就返回空数组）。 */
function registeredToolNames(c) {
    try {
        const list = c?.ToolManager?.tools;
        return Array.isArray(list) ? list.map(t => t?.name).filter(Boolean) : [];
    } catch {
        return [];
    }
}

/** 清掉本插件留下的全部注册（旧版 stagent_* 批量注册 + 新版总入口）。 */
export function purgeChatTools() {
    const c = currentContext();
    if (!c || typeof c.unregisterFunctionTool !== 'function') return { ok: false, removed: [] };
    const names = activeTools().map(t => t.name);
    const targets = chatToolNamesToPurge(registeredToolNames(c), names);
    const removed = [];
    for (const name of targets) {
        try {
            c.unregisterFunctionTool(name);
            removed.push(name);
        } catch { /* 单个失败不影响其它 */ }
    }
    return { ok: true, removed };
}

/** 总入口本体：{ tool, args } → executeTool → JSON 文本。 */
function buildDispatcher() {
    const def = dispatcherDefinition({ toolCount: activeTools().length });
    return {
        name: def.name,
        displayName: def.displayName,
        description: def.description,
        parameters: {
            type: 'object',
            properties: {
                tool: { type: 'string', description: '工具名，例如 runtime.info、th.call、st.command、js.eval' },
                args: { type: 'string', description: '该工具参数的 JSON 字符串，例如 {"query":"variable"}；无参数传 {}' },
            },
            required: ['tool'],
        },
        // 每次请求都会回调：开关即时生效，不需要刷新页面
        shouldRegister: () => shouldAttachChatTools(settings),
        stealth: true,
        action: async payload => {
            const rawTool = String(payload?.tool || '').trim();
            if (!rawTool) return '错误：缺少 tool 参数（要调用的工具名，如 runtime.info 或 th.call）';
            let args = payload?.args ?? {};
            if (typeof args === 'string') {
                const text = args.trim();
                if (!text) args = {};
                else {
                    try {
                        args = JSON.parse(text);
                    } catch (error) {
                        return `错误：args 不是合法 JSON（${error.message}）。要传 JSON 对象字符串，例如 {"query":"variable"}；无参数传 {}`;
                    }
                }
            }
            try {
                const call = { name: rawTool, args: args && typeof args === 'object' ? args : {} };
                const level = riskOf(call);
                if (chatToolApprovalRequired(level, settings)) {
                    // 聊天模型发起的工具调用发生在 ST 原生生成链路里，不能复用 Agent 面板审批卡；
                    // 用同步确认框拦住 th.call/js.eval/st.command/exec/fs 写入，拒绝时不执行。
                    const approved = typeof window.confirm === 'function'
                        && window.confirm(chatToolApprovalMessage(rawTool, call.args, level));
                    if (!approved) {
                        return JSON.stringify({ ok: false, denied: true, error: '用户拒绝执行该操作。' });
                    }
                }
                const result = await executeTool(call);
                const out = typeof result === 'string' ? result : JSON.stringify(result);
                // 聊天模型的上下文很贵：超长结果截断，并提示去面板看全文
                const LIMIT = 8000;
                return out.length > LIMIT ? `${out.slice(0, LIMIT)}\n…（已截断，共 ${out.length} 字符；完整结果见扩展面板）` : out;
            } catch (error) {
                return `错误：${error?.message || error}`;
            }
        },
    };
}

/**
 * 同步聊天内的工具注册（幂等，可反复调用）：
 * 先清掉所有历史注册，再按开关决定要不要注册那一个总入口。
 */
export function syncChatTools() {
    const c = currentContext();
    if (!c || typeof c.registerFunctionTool !== 'function') {
        return { ok: false, reason: '当前酒馆版本没有函数调用接口', registered: 0 };
    }
    const purged = purgeChatTools();
    if (!shouldAttachChatTools(settings)) {
        return { ok: true, registered: 0, purged: purged.removed.length };
    }
    c.registerFunctionTool(buildDispatcher());
    return { ok: true, registered: 1, tool: CHAT_TOOL_DISPATCHER, purged: purged.removed.length };
}

/** 兼容旧调用点（多个模块 import 的是这个名字）。 */
export const registerChatTools = syncChatTools;

/** 清掉本插件注入到 ST extensionPrompts 的常驻槽位（默认 key = st-agent）。
 *  注入是全局槽位：留着就会进每一张卡的每一轮提示词，而这正是「正常聊天被带偏」的另一条路。 */
export function clearStaleInjectPrompts() {
    const c = currentContext();
    const prompts = c?.extensionPrompts;
    if (!prompts) return { ok: false, cleared: [] };
    const cleared = [];
    for (const key of Object.keys(prompts)) {
        if (isOwnInjectKey(key)) {
            delete prompts[key];
            cleared.push(key);
        }
    }
    return { ok: true, cleared };
}

/** 自检用：当前附着状态。 */
export function chatToolState() {
    const c = currentContext();
    const registered = registeredToolNames(c).filter(n => n === CHAT_TOOL_DISPATCHER || String(n).startsWith(`${CHAT_TOOL_DISPATCHER}_`));
    return {
        enabled: shouldAttachChatTools(settings),
        registered,
        legacy: registered.filter(n => n !== CHAT_TOOL_DISPATCHER),
    };
}