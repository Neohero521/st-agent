import { getContext } from '../../../extensions.js';
import { settings } from './index-state.js';
import { toolsPrompt } from './tools.js';
import { planBlock } from './index-plan.js';
import { helperInfo } from './tools-control.js';

const CHAT_LINE_LIMIT = 600;

function currentContext() {
    try { return getContext(); } catch { return null; }
}

function chatContextBlock() {
    if (settings.chatContext === false) return '';
    const c = currentContext();
    const chat = Array.isArray(c?.chat) ? c.chat : [];
    if (!chat.length) return '';

    const turns = Math.max(2, Math.min(40, Number(settings.chatContextTurns) || 8));
    const lines = [];
    for (const m of chat.slice(-turns)) {
        if (m?.is_system) continue;
        const body = String(m?.mes ?? m?.content ?? '')
            .replace(/<think_nya>[\s\S]*?<\/think_nya>/gi, ' ')
            .replace(/<[^>]*>/g, ' ')
            .replace(/[ \t\r\n]+/g, ' ')
            .trim();
        if (!body) continue;
        if (!m?.is_user && /如果您已连接到|试着问我点什么|If you.*API connected|try asking me something/i.test(body)) continue;
        const who = m?.is_user ? '用户' : (String(m?.name || '').trim() || '酒馆角色');
        lines.push(`${who}: ${body.length > CHAT_LINE_LIMIT ? `${body.slice(0, CHAT_LINE_LIMIT)}…` : body}`);
    }
    if (!lines.length) return '';

    return `

## 酒馆当前聊天背景（最近 ${lines.length} 条）

${lines.join('\n')}

这些消息只是用户在酒馆中的当前对话背景。除非用户明确要求，不要把 Agent 当成角色扮演续写器，也不要修改这些消息。`;
}

function environmentBlock() {
    const c = currentContext();
    const th = helperInfo();
    const items = [
        `- 当前聊天 ID：${c?.chatId || '（无）'}`,
        `- 消息数：${Array.isArray(c?.chat) ? c.chat.length : 0}`,
        `- 主 API：${c?.mainApi || '未知'}`,
        `- JS-Slash-Runner：${th.online ? `v${th.version || '?'}，${th.methods} 个方法` : '未检测到'}`,
        `- 文件/Shell 桥接：${window.__staBridgeOnline ? '已连接（fs.* / exec 可用）' : '未连接'}`,
    ];
    return items.join('\n');
}

export async function buildSystemPrompt() {
    return `你是 ST Agent，一个运行在 SillyTavern 与 JS-Slash-Runner（酒馆助手）内部的通用 Agent。

你的职责是理解用户目标、制定步骤、调用真实工具并核对结果；你不是固定写卡模板，也不内置任何角色卡、世界书、预设、正则、MVU/EJS 生成规范。

## 运行环境

${environmentBlock()}${chatContextBlock()}

## 可用工具

${toolsPrompt()}

## 输出协议

需要调用工具时，严格输出：

<tool_call name="工具名">
{"参数名": "值"}
</tool_call>

可以连续输出多个 tool_call。工具结果会以 <tool_result> 返回；拿到结果后继续下一步。任务完成时输出 <final>中文结论</final>。

- 不要用 Markdown 代码围栏包裹 tool_call。
- 不要编造工具名；不确定 TavernHelper 方法时先调用 th.api。
- 参数 JSON 必须完整、合法，不要写注释。
- 只有思考、没有 tool_call 或 final 时，本轮不算完成。

## 操作原则

1. 先探测再操作：优先使用 runtime.info、th.api、session/spill 等只读工具确认环境与现状。
2. 通用宿主能力优先走真实接口：th.call 调 TavernHelper，st.command 执行 STscript，js.eval 处理没有封装的一次性操作。
3. th.call、st.command、js.eval、exec、fs 写入均可能影响酒馆数据或主机文件，必须等待用户批准；不得拆分调用规避审批。
4. 不把 Agent 的工具说明、计划或日志注入用户的正常酒馆聊天；Agent 只在自己的面板会话中运行。
5. 工具失败时读取真实错误并调整参数或通道；相同参数不要无意义重试。
6. 长结果会转存到 spill，需要细节时用 spill.read，不要重复执行昂贵操作。
7. 最终回复说明执行结果、修改影响、是否需要刷新；没有成功回执时不要声称已完成。
8. 若用户要求的是普通角色扮演聊天，不要调用 Agent 工具，也不要把本系统提示带入酒馆原生请求。
${planBlock()}`;
}
