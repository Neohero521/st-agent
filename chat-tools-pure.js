/**
 * 聊天内工具注册的纯逻辑（可脱离酒馆单测）。
 *
 * 背景：ST 的 ToolManager 会把**每个注册过的工具定义**塞进每一次 chat completion 请求
 * （openai.js → registerFunctionToolsOpenAI → data.tools）。旧版把 244 个工具全注册进去，
 * 只要预设勾了「函数调用」，正常角色卡聊天每一轮都会带上几百 KB 的中文工具说明：
 * token 暴涨、模型开始输出工具调用而不是正文。这是「装了插件以后聊天不对劲」的主因。
 *
 * 现在的策略：
 *   1. 只注册 **一个** 总入口 `stagent`，参数是 {tool, args}，244 个工具靠它转发；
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

/** 总入口的英文名仍叫 stagent；展示名与描述都写明「只在要改酒馆数据时用」。 */
export function dispatcherDefinition({ toolCount = 0 } = {}) {
    return {
        name: CHAT_TOOL_DISPATCHER,
        displayName: '[Agent] ST Agent 工具',
        description: [
            'ST Agent 扩展的统一入口：调用它来读/改酒馆里的数据（角色卡、世界书、聊天楼层、正则、预设、酒馆助手脚本）。',
            '参数 tool 传工具名（如 char.get / world.get / entry.upsert / script.upsert / regex.upsert / msg.set），args 传该工具参数的 JSON 字符串。',
            '只在用户明确要求改动酒馆内容时调用；正常角色扮演、剧情对话一律不要调用本工具，也不要提到本工具。',
            toolCount ? `可用工具 ${toolCount} 个，完整清单见扩展面板。` : '',
        ].filter(Boolean).join(''),
    };
}