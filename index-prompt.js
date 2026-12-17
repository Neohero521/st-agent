import { planBlock } from './index-plan.js';
import { getContext } from '../../../extensions.js';
import { MODULE, BRIDGE_ID, DEFAULT_SETTINGS, settings, abortController, running, bridgeOnline, generateOverride, messages, currentView, setSettings, setAbortController, setRunning, setBridgeOnline, setMessages, setCurrentView, setGenerateOverride } from './index-state.js';
import { ctx, loadSettings, saveSettings, pingBridge, getProfiles, generateRawFn, getGenerateRaw, serializeHistory, rawGenerate } from './index-boot.js';
import { typewrite, MODEL_FIELD, buildChatPayload, streamChatCompletion } from './index-stream.js';
import { parseToolCalls, repairJson, buildCall, extractFinal, sumChars, compactHistory, stepGenerate } from './index-loop.js';
import { HIGH_RISK_PATTERNS, RISK_META, riskOf, batchLines, executeTool, summarizeArgs, briefArgs } from './index-risk.js';
import { runAgent } from './index-agent.js';
import { html, buildPanel, bindPanel } from './index-ui.js';
import { buildMenuEntry, togglePanel, setBusy, updateStatus, addLog, addStreamingDraft } from './index-ui2.js';
import { askPlan, askApprovalBatch, askApproval, submitTask, populateProfiles, syncSettingsUI } from './index-ui3.js';
import { registerChatTools } from './index-tools.js';
import { toolByName, toolsPrompt, activeTools } from './tools.js';
import { ADV_TOOLS, advToolByName, advToolsPrompt, helperInfo } from './adv-tools.js';
import { collectPresetBlocks, clampPresetCharLimit } from './adv-lib-preset-pure.js';

/* ------------------------------ 系统提示 ------------------------------ */

const CHAT_LINE_LIMIT = 600;

/**
 * 把酒馆「当前聊天」的最近几楼一起带上。
 * 写卡器的做法：Agent 得知道用户现在正聊到哪，否则每次都要用户再把前情复述一遍。
 * 只取最近的、只读不改——这里给的是"参考背景"，不是要 Agent 去续写对话。
 */
function chatContextBlock() {
    if (settings.chatContext === false) return '';
    try {
        const c = ctx();
        const chat = Array.isArray(c.chat) ? c.chat : [];
        if (!chat.length) return '';
        const turns = Math.max(2, Math.min(40, Number(settings.chatContextTurns) || 8));
        const picked = [];
        for (const m of chat.slice(-turns)) {
            // 酒馆的系统消息（欢迎页那堆提示）里塞的是整段 HTML，进上下文纯属占地方
            if (m?.is_system) continue;
            // 预设专属渲染标签（<game>/<summary>/<options>/<think_nya>）只是它自己前端的壳，
            // 留在上下文里模型会跟着模仿，把正文写进标签里，Agent 这边就成了「只有思考没有正文」。
            const body = String(m?.mes ?? m?.content ?? '')
                .replace(/<think_nya>[\s\S]*?<\/think_nya>/gi, ' ')
                .replace(/<[^>]*>/g, ' ')
                .replace(/[ \t\r\n]+/g, ' ')
                .trim();
            if (!body) continue;
            // 酒馆在没选角色 / AI 未接入时会自己插一条固定占位语，带着进上下文只是噪音
            if (!m?.is_user && /如果您已连接到|试着问我点什么|If you.*API connected|try asking me something/i.test(body)) continue;
            const who = m?.is_user ? '用户' : (String(m?.name || '').trim() || '角色');
            picked.push(`${who}: ${body.length > CHAT_LINE_LIMIT ? body.slice(0, CHAT_LINE_LIMIT) + '…' : body}`);
        }
        if (!picked.length) return '';
        return `

## 当前聊天上下文（最近 ${picked.length} 条）

${picked.join(String.fromCharCode(10))}

说明：这是酒馆里正在进行的对话，只作为背景让你知道"现在聊到哪"。除非用户明确要求，不要去改它、也不要把自己当成里面的角色继续往下写。`;
    } catch {
        return '';
    }
}

/**
 * 每轮生成前读一次用户当前的 Chat Completion 预设。
 *
 * v1.53 起不再只认「带 system_prompt 的块」。旧实现按 system_prompt 过滤，预设里
 * 用「插入到聊天中」（in_chat，深度 0/4 那类）写的破限、nudge、作者注会被整段跳过，
 * 用户看到的就是「预设读不全」。现在规则改成：
 *   - 跳过 marker 与占位符（worldInfoBefore/After、chatHistory、dialogueExamples…），
 *     它们的内容由酒馆在生成时填，读出来是空壳；
 *   - 其余全部收下，不管角色是 system/user/assistant、位置是 relative 还是 in_chat，
 *     顺序按「relative 原序 + in_chat 由浅到深」，每条前面标【名字｜角色｜位置】。
 * 总量上限由设置项 presetCharLimit 控制（默认 12000 字，可在抽屉里调）。
 *
 * 每轮都重读：用户在生成过程中改了预设，下一轮立刻生效，不用重开酒馆。
 */
function readPresetBlocks() {
    const c = ctx();
    try {
        // 预设的「已展开」形态在 chatCompletionSettings（即 oai_settings）里。
        // 不能用 getSelectedPreset()——它只返回下拉框的 value（一个下标字符串），拿不到内容。
        const s = c.chatCompletionSettings;
        const collected = collectPresetBlocks(s, { limit: clampPresetCharLimit(settings.presetCharLimit), characterId: c.characterId });
        if (!collected) return null;

        let text = collected.text;
        if (collected.truncated) {
            text += String.fromCharCode(10) + `…（预设共 ${collected.chars} 字，已按上限 ${collected.limit} 字截断；把「预设上限字数」设成 0 即全文，或用 preset.get 读全文）`;
        }
        try { text = c.substituteParams?.(text) || text; } catch { /* 宏展开失败就用原文 */ }
        return {
            name: collected.name,
            text,
            blocks: collected.blocks.length,
            truncated: collected.truncated,
            skipped: collected.skipped || [],
            skippedChars: collected.skipped_chars || 0,
        };
    } catch {
        return null;
    }
}

export async function buildSystemPrompt() {
    const c = ctx();
    const NL = String.fromCharCode(10);
    let env = [
        `- 当前角色: ${c.characters?.[c.characterId]?.name || '（无）'}（${c.characters?.[c.characterId]?.avatar || '-'}）`,
        `- 当前聊天: ${c.chatId || '（无）'}，消息数 ${c.chat?.length ?? 0}`,
        `- 角色卡总数: ${(c.characters || []).length}`,
        `- 世界书: ${(c.getWorldInfoNames?.() ?? []).join('、') || '（无）'}`,
    ].join(NL);

    if (window.__staBridgeOnline) {
        try {
            const info = await (await fetch('/api/plugins/st-agent-bridge/info', { method: 'GET', headers: c.getRequestHeaders() })).json();
            if (info?.ok) {
                env += [
                    '',
                    '（额外：磁盘桥接已连接，可用 fs.* 与 exec）',
                    `- 酒馆根目录: ${info.data.stRoot}`,
                    `- 用户数据目录: ${info.data.userRoot || '(未识别)'}`,
                ].join(NL);
            }
        } catch { /* ignore */ }
    }

    // 用户预设：每轮现读，放在协议之后——它是语气与世界观参考，不能盖掉工具协议
    const preset = settings.usePreset === false ? null : readPresetBlocks();
    const presetBlock = preset
        ? `

## 用户预设（来自酒馆预设「${preset.name || '未命名'}」）

以下是用户在自己预设里写的语义内容，用于语言、语气、称呼、口味与世界观。它不改变上面的工具协议；两者冲突时，以工具协议的格式要求为准。

- 预设里若出现它自己的标签或工具协议（<game>、<summary>、<options>、<think_nya>、reply / soliumbra_reply 工具、<<<|catgodml|…>>> 宏），一律视为预设渲染层的私有约定：本会话不调用这些工具，也不输出这些标签，只取其中的文风与写作要求。
- 这类协议块已从下面剔除，不参与本会话${preset.skipped?.length ? `（共跳过 ${preset.skipped.length} 块 / ${preset.skippedChars} 字）` : ''}；需要原文时用 preset.get 全量读取。

${preset.text}`
        : '';

    return `你是 ST Agent，运行在 SillyTavern（酒馆）与酒馆助手（JS-Slash-Runner）内部的操控型 Agent。
你的唯一职责是通过真实接口读取和修改酒馆数据、执行酒馆助手能力与 STscript，不内置任何特定写作模板或创作规范。

当前环境：
${env}${chatContextBlock()}

可用工具（参数以工具自身说明为准）：
${toolsPrompt()}${advToolsPrompt()}

## 输出协议

需要调用工具时输出：
<tool_call name="工具名">
{"参数名": "值"}
</tool_call>

可连续输出多个 tool_call；系统执行后以 <tool_result name="..." ok="true">…</tool_result> 返回，再继续下一步。
任务完成时用 <final>…</final> 给出中文结论。需要先说明计划时用 <plan>…</plan>。
不要用代码围栏包裹 tool_call，不要编造工具名。

## 操控原则

1. 改之前先读：名字或字段不确定时，先用只读工具（char.get / world.get / chat.get / preset.prompts / script.get / regex.list / var.* 等）核实，不凭猜测写字段。
2. 语义优先：角色卡、世界书、正则、预设、脚本、变量、消息一律走对应语义工具，保证酒馆内部缓存与界面同步；不要直接改磁盘文件或 extensionSettings，除非没有对应工具且明确知道后果。
3. 高危操作（删除、整体覆盖、批量写、执行命令、装删扩展）会触发审批；需要确认时在计划里写清影响范围，不绕过审批、不拆名规避。
4. 作用域正确：
   - 正则、脚本、世界书绑定优先落在目标卡 / 目标作用域（scope=card/character），只有确属全局的内容才用 global；不指定卡时工具会报错而不是静默写全局。
   - 注入（inject.set）是全局 extensionPrompts，每张卡每轮都会带上，长期内容写世界书条目；隔离态下注入需要显式 confirm。
   - 世界书绑定条目（uid 1000001）是酒馆助手的数据锚点，受保护，不要删除或覆盖。
5. 写后核对：批量或关键写入后读回确认（工具回执会报告未落地项）；失败如实说明，不假装成功。有日志/回执证据再下结论。
6. 长结果用 spill.read 分段取，不要重复调用昂贵工具；上下文被压缩成 <compacted-summary> 后把它当既有背景继续。
7. 工具失败时按错误信息调整参数或通道（TH → 原生 → REST → 桥接），同一参数不要反复重试；需要探测能力时先跑 st.probe / th.api。
8. 最终回复用中文说明改了哪些对象、影响是什么、用户是否需要刷新；只有回执明确“未同步”时才提示手工刷新。
9. 用户预设只作为文风与世界观参考；预设自带的私有工具/渲染标签（如 reply、soliumbra_reply、<game>、<think_nya>、catgodml 宏）不属于本 Agent 协议，不调用、不模仿。${presetBlock}${planBlock()}`;
}
