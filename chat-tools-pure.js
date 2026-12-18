/**
 * 聊天内工具注册的纯逻辑（可脱离酒馆单测）。
 *
 * 背景：ST 的 ToolManager 会把每个已注册工具定义塞进 chat completion 请求。
 * 因此默认不向酒馆原生聊天注册 Agent 工具，避免普通聊天 token 膨胀或模型误调工具。
 *
 * 现在的策略：
 *   1. 只注册 **一个** 总入口 `stagent`，参数是 {tool, args}，全部 Agent 工具靠它转发；
 *   2. 它只在 `settings.enabled && settings.registerChatTools` 都为真时附着
 *      （shouldRegister 是每次请求都会回调的，所以开关即时生效，不用刷新）；
 *   3. 任何时刻同步都会顺手清掉历史版本留下的 `stagent_*` 注册。
 */

export const CHAT_TOOL_PREFIX = 'stagent';
export const CHAT_TOOL_DISPATCHER = 'stagent';

/** 旧版命名：stagent_ + 工具名里的 . 换 _。 */
export function legacyChatToolName(toolName) {
    return `${CHAT_TOOL_PREFIX}_${String(toolName).replace(/\./g, '_')}`;
}

/** 这个注册名是不是本插件留下的（含旧版批量注册 + 新版总入口）。 */
export function isOursChatTool(name) {
    const n = String(name || '');
    return n === CHAT_TOOL_DISPATCHER || n.startsWith(`${CHAT_TOOL_PREFIX}_`);
}

/** 需要清理的注册名：ToolManager 里实际存在的本插件工具 ∪ 按工具表反推出来的历史名。 */
export function chatToolNamesToPurge(registered, toolNames = []) {
    const out = new Set();
    for (const name of registered || []) if (isOursChatTool(name)) out.add(String(name));
    for (const name of toolNames || []) out.add(legacyChatToolName(name));
    return [...out];
}

/** 是否允许把总入口挂到聊天请求上。两个开关都为真才挂。 */
export function shouldAttachChatTools(settings = {}) {
    // quietMode（完全隔离）是一道硬闸：开了它，就算「聊天模型可调 Agent 工具」还勾着也不挂。
    // 留着那个勾只是记录用户意图，真正决定往请求里塞不塞工具的是这里。
    return settings.enabled === true && settings.registerChatTools === true && settings.quietMode !== true;
}

/**
 * 酒馆原生聊天路径没有 Agent 面板里的批量审批卡，因此高危/写入调用必须在执行前单独确认。
 * 与面板默认策略保持一致：auto 只拦高危，write 拦写入，all 连只读也确认。
 */
export function chatToolApprovalRequired(level = 1, settings = {}) {
    if (level >= 3) return true;
    const mode = settings.approval || 'auto';
    if (mode === 'all') return true;
    if (mode === 'write') return level >= 2;
    return false;
}

/** 原生 confirm 文案：必须让用户看见工具名和关键参数，不能只弹“是否继续”。 */
export function chatToolApprovalMessage(name, args, level = 1) {
    let detail = '';
    try {
        detail = JSON.stringify(args ?? {});
    } catch {
        detail = String(args);
    }
    if (detail.length > 500) detail = `${detail.slice(0, 500)}…`;
    const label = level >= 3 ? '高危操作' : level >= 2 ? '写入操作' : '操作';
    return `ST Agent 请求在酒馆聊天工具中执行${label}：\n\n${name}\n${detail}\n\n确认执行？`;
}

/** 总入口的英文名仍叫 stagent；展示名与描述都写明「只在要改酒馆数据时用」。 */
export function dispatcherDefinition({ toolCount = 0 } = {}) {
    return {
        name: CHAT_TOOL_DISPATCHER,
        displayName: '[Agent] ST Agent 工具',
        description: [
            'ST Agent 的统一工具入口：用于运行 Agent 任务、查询会话状态，或经批准调用 TavernHelper、STscript、页面 JS 与桥接能力。',
            '参数 tool 传工具名（如 runtime.info / th.api / th.call / st.command / js.eval），args 传该工具参数的 JSON 字符串。',
            '只在用户明确要求执行 Agent 操作时调用；正常角色扮演、普通剧情对话不要调用本工具，也不要提到本工具。',
            toolCount ? `可用工具 ${toolCount} 个，完整清单见扩展面板。` : '',
        ].filter(Boolean).join(''),
    };
}