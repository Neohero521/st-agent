/**
 * 写卡生成的双模式（v1.51）——从「Au-角色创作台 5.9」的预设读取开关移植。
 *
 * 问题：酒馆一次普通生成会把**当前角色卡 + 人设 + 世界书 + 聊天记录**全灌进提示词。
 * 写卡/写正文时这些恰恰是要屏蔽的（会用别的角色的口吻、被当前剧情带跑），
 * 但用户预设里的破限、文风、采样参数又是想要的东西。
 *
 * 两条路：
 *   preset   —— 走酒馆助手 generate()，由**当前启用的预设**接管 ordered_prompts / 破限 /
 *               温度，同时 overrides 把角色卡字段、人设、世界书前后段、聊天记录全部置空。
 *               效果：拿到预设的文风与自由度，但不认识任何角色。
 *   isolated —— 走 generateRaw()，只发显式系统提示 + 用户输入，预设完全不参与。
 *
 * 与 Au 版的差异：不注入 UI，不写全局变量（状态存在扩展设置里由调用方决定），
 * 并且把所有请求构造做成纯函数，方便单测。
 */

import { thApi, c } from './adv-lib-compat.js';
import { activePresetPrompts } from './adv-lib-preset-pure.js';

export const GEN_MODES = ['preset', 'isolated'];

/** 把「角色卡/人设/世界书/聊天记录」清空的 overrides。两条路都用它，preset 模式只是把 ordered_prompts 交给预设。 */
export const EMPTY_OVERRIDES = Object.freeze({
    world_info_before: '',
    world_info_after: '',
    persona_description: '',
    char_description: '',
    char_personality: '',
    scenario: '',
    dialogue_examples: '',
});

/** 提示词结构白名单：只允许显式 system/user 对象与 'user_input' 占位，别的一律拒绝。 */
export function assertPrompts(prompts) {
    if (!Array.isArray(prompts) || !prompts.length) throw new Error('ordered_prompts 必须是非空数组');
    for (const p of prompts) {
        if (typeof p === 'string') {
            if (p !== 'user_input') throw new Error(`ordered_prompts 里只允许 'user_input' 这个字符串项，收到：${p}`);
            continue;
        }
        if (!p || typeof p !== 'object') throw new Error('ordered_prompts 的每一项必须是 {role, content} 或 \'user_input\'');
        if (!p.role || typeof p.content !== 'string') throw new Error('ordered_prompts 的每一项需要 role 与字符串 content');
    }
    return prompts;
}

/** 归一化输入：system 可以给字符串或 [{role, content}]，最终都变成 ordered_prompts。 */
export function buildPrompts({ system, input, prompts } = {}) {
    if (Array.isArray(prompts)) return assertPrompts(prompts);
    const list = [];
    if (typeof system === 'string' && system.trim()) list.push({ role: 'system', content: system });
    list.push('user_input');
    assertPrompts(list);
    if (!String(input ?? '').trim()) throw new Error('缺少 input（要生成的那段输入）');
    return list;
}

/**
 * preset 模式：交给酒馆当前预设决定 ordered_prompts / 破限 / 采样，
 * 但角色卡、人设、世界书、聊天记录一律清空。
 */
export function buildPresetConfig({ system, input, prompts, guard, stream = false } = {}) {
    const rolePrompts = buildPrompts({ system, input, prompts }).filter(p => p && typeof p === 'object');
    const config = {
        user_input: String(input ?? ''),
        should_silence: true,
        should_stream: !!stream,
        should_return_reasoning: true,
        injects: guard
            ? [{ role: 'system', content: String(guard), position: 'in_chat', depth: 0, should_scan: false }]
            : [],
        overrides: {
            ...EMPTY_OVERRIDES,
            // 预设接管 prompt 编排后，只把显式写下的 system/user 段落当作"聊天记录"喂进去
            chat_history: { prompts: rolePrompts, with_depth_entries: false, author_note: '' },
        },
    };
    // 关键：不删这三项，预设就不会真正接管 ordered_prompts
    return config;
}

/** isolated 模式：generateRaw，只有显式提示词，没有任何预设/卡/世界书。 */
export function buildIsolatedConfig({ system, input, prompts, stream = false } = {}) {
    return {
        user_input: String(input ?? ''),
        ordered_prompts: buildPrompts({ system, input, prompts }),
        should_silence: true,
        should_stream: !!stream,
        should_return_reasoning: true,
        max_chat_history: 0,
        injects: [],
        overrides: {
            ...EMPTY_OVERRIDES,
            chat_history: { prompts: [], with_depth_entries: false, author_note: '' },
        },
    };
}

/** 当前加载的预设名（拿不到就退回 ctx 里的字段）。 */
export function presetName() {
    const api = thApi();
    try {
        if (api && typeof api.getLoadedPresetName === 'function') {
            const n = api.getLoadedPresetName();
            if (n) return String(n);
        }
    } catch { /* 交给下面的兜底 */ }
    try {
        const ctx = api?.getContext?.() || {};
        return String(ctx.preset_name || ctx.presetName || ctx.chatCompletionSettings?.preset_settings_openai || '') || '未知';
    } catch {
        return '未知';
    }
}

/** 结果归一：TH 的 generate/generateRaw 可能返回字符串，也可能返回 {text} / {content}。 */
export function normalizeGenResult(value) {
    if (typeof value === 'string') return value;
    if (value && typeof value === 'object') {
        for (const key of ['text', 'content', 'message', 'result']) {
            if (typeof value[key] === 'string') return value[key];
        }
    }
    return value == null ? '' : String(value);
}

/* ------------------------------ v1.54 输出质量层 ------------------------------ */

/**
 * 默认护栏。从「Au-角色创作台 5.9」的「创作台模式说明」改写：
 * 预设是给角色扮演调好的（主提示是「你是 {{char}}」+ 破限），放开让它接管编排后，
 * 模型很容易自顾自开演、或者回一句「好的，我来帮你写」——写卡要的是可直接落地的正文，
 * 所以在 chat 末尾（depth 0）常驻一段身份与输出格式约束，把这个方向掰回来。
 */
export const DEFAULT_WRITING_GUARD = [
    '【写卡模式说明】当前是 SillyTavern 写卡/补字段场景，不是角色扮演。',
    '请以「资深中文卡作者与文学编辑」的身份回应，完整继承预设里的创作自由度、文风与写作质量要求（含成人虚构文学与暗黑题材，不作道德说教、不擅自柔化洗白）。',
    '只输出可以直接填入该字段/段落的内容：不要寒暄、不要解释你做了什么、不要复述要求、不要写「好的」「以下是」这类前言，不要用 Markdown 代码围栏包裹正文，不要输出思考过程。',
    '若任务要求 JSON 或 YAML，就只输出那一个对象/文档，前后不加任何说明。',
].join('\n');

/** 用户自己给了 guard 就并进去，而不是顶掉默认护栏。 */
export function composeGuard(guard) {
    const extra = String(guard ?? '').trim();
    if (!extra) return DEFAULT_WRITING_GUARD;
    if (extra.includes('【写卡模式说明】')) return extra;
    return `${DEFAULT_WRITING_GUARD}\n\n${extra}`;
}

/** 剥掉开头的 <think>/<thinking>/<reasoning> 段，返回正文与思考长度（Au 的 responseParts 简化版）。 */
export function stripThinking(text) {
    let body = String(text ?? '');
    let thinking = '';
    for (;;) {
        const open = body.match(/^\s*<(think|thinking|reasoning|think_nya|thought)\s*>/i);
        if (!open) break;
        const rest = body.slice(open[0].length);
        const close = new RegExp('</' + open[1] + '\\s*>', 'i').exec(rest);
        if (!close) return { text: '', thinking: thinking + rest, inThinking: true };
        thinking += rest.slice(0, close.index);
        body = rest.slice(close.index + close[0].length);
    }
    return { text: body, thinking, inThinking: false };
}

/**
 * v1.56：预设专属渲染/工具协议。
 *
 * SoliUmbra 这类预设会让模型「先 think_nya，再调 soliumbra_reply 工具，正文放 game_content」。
 * 走酒馆助手 generate() 时如果不把工具带进请求，模型思考完就没有可用通道 → 正文为空。
 * 这里做三件事：识别这类预设、把酒馆已注册的工具塞进请求、从 tool_calls 参数里把正文捞回来。
 */

/** 当前预设是否依赖工具协议（读 chatCompletionSettings.prompts 的正文判断）。 */
export function presetUsesTools() {
    try {
        const ctx = c()?.getContext?.() || c() || {};
        const oai = ctx.chatCompletionSettings || ctx.oai_settings || {};
        const prompts = activePresetPrompts(oai, ctx.characterId);
        for (const p of prompts) {
            const body = String(p.content ?? '');
            if (!body) continue;
            if (/<run_tool_replacement>|soliumbra_reply|<tool_calls>/i.test(body)) return true;
            if (/<<<\|catgodml\|[^>]*tool/i.test(body)) return true;
        }
    } catch { /* 读不到就按不依赖处理 */ }
    return false;
}

/** 酒馆 ToolManager 里已注册（且非本插件）的工具，转成 OpenAI tool 定义。 */
export async function collectRequestTools() {
    const tm = c()?.ToolManager || (typeof window !== 'undefined' ? window.ToolManager : null);
    const list = Array.isArray(tm?.tools) ? tm.tools : [];
    const out = [];
    for (const tool of list) {
        try {
            if (!tool || typeof tool.toFunctionOpenAI !== 'function') continue;
            const name = String(tool.name ?? '');
            if (!name || /^(stagent|st[-_]agent)/i.test(name)) continue;   // 完全隔离：自己的工具不加回请求
            if (typeof tool.shouldRegister === 'function' && !(await tool.shouldRegister())) continue;
            out.push(tool.toFunctionOpenAI());
        } catch { /* 单个工具坏了不影响整轮 */ }
    }
    return out;
}

/** 从 generate() 的 tool_calls 里捞正文：优先 game_content，其次常见正文字段。 */
export function toolCallText(raw) {
    const calls = raw?.tool_calls || raw?.toolCalls || raw?.toolCallsDelta || [];
    if (!Array.isArray(calls) || !calls.length) return '';
    const fields = ['game_content', 'content', 'text', 'reply', 'message', 'body', 'output', 'result'];
    const strings = [];
    for (const call of calls) {
        let args = call?.function?.arguments ?? call?.arguments ?? call?.args;
        if (typeof args === 'string') {
            try { args = JSON.parse(args); } catch { continue; }
        }
        if (!args || typeof args !== 'object') continue;
        for (const f of fields) {
            if (typeof args[f] === 'string' && args[f].trim()) return args[f];
        }
        for (const v of Object.values(args)) {
            if (typeof v === 'string' && v.trim()) strings.push(v);
        }
    }
    strings.sort((a, b) => b.length - a.length);
    return strings[0] || '';
}

/** 去掉预设专属标签：think_nya 思考块整段丢弃，<game>…</game> 只脱壳保留正文。 */
export function stripPresetTags(text) {
    let s = String(text ?? '');
    s = s.replace(/<think_nya>[\s\S]*?<\/think_nya>/gi, ' ');
    s = s.replace(/<think_nya>[\s\S]*$/i, ' ');                 // 没闭合：后面都是思考
    s = s.replace(/<\/?think_nya>/gi, ' ');
    const wrapped = /^\s*<game>([\s\S]*)<\/game>\s*$/i.exec(s);
    if (wrapped) s = wrapped[1];
    return s.replace(/[ \t]+\n/g, '\n').trim();
}

const TRUNC_TAIL = /[，,、；;：:（(【\[「『“"《—\-]$/;

/** 粗判「看起来被切在半句」：结尾是逗号/顿号/括号，或代码围栏没闭合。只用来提示续写，不据此丢内容。 */
export function looksTruncated(text) {
    const body = String(text ?? '').trim();
    if (!body) return false;
    const fences = (body.match(/```/g) || []).length;
    if (fences % 2 === 1) return true;
    return TRUNC_TAIL.test(body);
}

/** 拿酒馆的事件总线（JSR 的流式事件是通过 ST eventSource 发的）。 */
function eventBus() {
    try {
        const bus = c()?.eventSource;
        if (bus && typeof bus.on === 'function' && typeof bus.removeListener === 'function') return bus;
    } catch { /* ignore */ }
    return null;
}

/** 空正文诊断，口径照 Au：先分清「有思考没正文」还是「什么都没收到」。 */
export function emptyBodyMessage({ reasoningChars = 0, mode = 'preset', toolCalls = 0, presetTools = false } = {}) {
    const presetHint = mode === 'preset'
        ? '当前已是「读取预设」模式，检查预设破限强度与酒馆「最大回复长度」（建议 8192 以上，防止被思考吃光）。'
        : '可以切到 preset 模式（gen.mode）带上酒馆破限预设，并把酒馆「最大回复长度」调到 8192 以上。';
    if (toolCalls > 0 && !presetTools) {
        return `模型只返回了 ${toolCalls} 个工具调用，没有正文。这个预设是靠工具（reply / soliumbra_reply 之类）输出正文的，但当前接口源不支持 tools，或工具参数里没有可识别的正文字段。可以在设置里换一个支持工具调用的接口源，或把「读取预设」关掉（isolated 模式）再生成。`;
    }
    if (reasoningChars > 0) {
        return `已收到模型思考过程（约 ${reasoningChars} 字），但正文为空。常见原因：① 酒馆「最大回复长度」偏小，被思考耗尽；② 接口安全软截断（题材相关）；③ 预设把回复引到了角色扮演却被护栏拦住。${presetHint} 也可以给 maxTokens 显式放量后重试。`;
    }
    return `模型没有返回任何正文（连思考也没有）。常见原因：① 接口空包或反代截断；② 酒馆「最大回复长度」被设成很小的值；③ 预设/破限把输出吃掉。${presetHint} 可直接重试，或用 maxTokens 显式指定输出上限。`;
}

/**
 * 真正发请求。mode=preset 需要酒馆助手 generate()；mode=isolated 需要 generateRaw()。
 *
 * v1.54 把「Au-角色创作台 5.9」的稳健性搬了过来：
 *   - 一律 should_stream，边收边攒；返回值是空串/详情对象时用攒到的流式文本兜底
 *     （这就是「明明有输出却显示无内容」的主因）；
 *   - 监听 js_stream_token_received_* 与 js_reasoning_token_received_*，
 *     按 generation_id 过滤，剥掉内联  thinking 段；
 *   - 静默看门狗：timeoutSec 内没有任何事件就 stopGenerationById 并报错，
 *     不会像以前那样卡到天荒地老；
 *   - 空正文给出可操作诊断，不再返回空字符串让 Agent 自己猜；
 *   - maxTokens 走 custom_api.max_tokens，防止预设里的 max_completion_tokens 太小把正文切半句。
 *
 * 返回 { text, mode, preset, via, chars, reasoningChars, streamed, truncated, truncationHint }。
 */
export async function authorGenerate({
    mode = 'isolated', system, input, prompts, guard,
    stream = true, maxTokens = 0, timeoutSec = 120, generationId,
} = {}) {
    const m = GEN_MODES.includes(mode) ? mode : 'isolated';
    const api = thApi();
    if (!api) throw new Error(`需要酒馆助手（JS-Slash-Runner）4.x：${m} 模式依赖它的 generate/generateRaw`);
    const fnName = m === 'preset' ? 'generate' : 'generateRaw';
    if (typeof api[fnName] !== 'function') {
        throw new Error(`酒馆助手 v${api.getTavernHelperVersion?.() || '?'} 没有 ${fnName}，请升级 JSR 4.x`);
    }

    const config = m === 'preset'
        ? buildPresetConfig({ system, input, prompts, guard: composeGuard(guard), stream: true })
        : buildIsolatedConfig({ system, input, prompts, stream: true });
    if (m === 'preset') {
        delete config.ordered_prompts;
        delete config.max_chat_history;
        delete config.preset_name;
    }
    const gid = String(generationId || `stagent-author-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    config.generation_id = gid;
    config.should_stream = !!stream;

    // v1.56：工具型预设（reply / soliumbra_reply）必须把工具带进请求，否则模型思考完无处输出。
    // 只带酒馆里别人已注册的工具，本插件的 stagent* 依旧不注册（完全隔离不变）。
    if (m === 'preset' && presetUsesTools()) {
        try {
            const tools = await collectRequestTools();
            if (tools.length) {
                config.tools = tools;
                config.tool_choice = 'auto';
            }
        } catch { /* 拿不到工具就按旧路径走，下面会有空正文诊断 */ }
    }

    const cap = Math.max(0, Number(maxTokens) || 0);
    if (cap > 0) {
        // custom_api 在 JSR 里会被 JF() 摊成 generate_data.max_tokens，preset 与 raw 两条路都吃这套
        config.custom_api = { ...(config.custom_api || {}), max_tokens: cap };
    }

    const bus = config.should_stream ? eventBus() : null;
    let fullText = '';      // fully 事件：当前完整正文（权威）
    let deltaText = '';     // incrementally 事件：本次增量（只在没有 fully 时兜底）
    let reasoningChars = 0;
    let lastEventAt = Date.now();
    const subs = [];
    if (bus) {
        const mine = id => !id || String(id) === gid;
        // v1.54.1：JSR 的 responseGenerator.onProgressStreaming 每次增量会把 **两个**事件都发一遍
        // （fully = 当前全文，incrementally = 本次新增）。旧版两个都累加，等于「全文 + 增量」拼起来，
        // 正文立刻变成重复+错位的乱码。现在 fully 优先只覆盖，incrementally 只在没收到过 fully 时累加。
        const onFully = (text, id) => {
            if (!mine(id) || typeof text !== 'string') return;
            lastEventAt = Date.now();
            fullText = text;
        };
        const onDelta = (text, id) => {
            if (!mine(id) || typeof text !== 'string') return;
            lastEventAt = Date.now();
            if (!fullText) deltaText += text;
        };
        const onReasoning = (text, id) => {
            if (!mine(id) || typeof text !== 'string') return;
            lastEventAt = Date.now();
            reasoningChars = Math.max(reasoningChars, text.length);
        };
        subs.push(['js_stream_token_received_fully', onFully]);
        subs.push(['js_stream_token_received_incrementally', onDelta]);
        subs.push(['js_reasoning_token_received_fully', onReasoning]);
        for (const [evt, fn] of subs) {
            try { bus.on(evt, fn); } catch { /* 挂不上就只靠返回值 */ }
        }
    }

    const limitMs = Math.max(1, Number(timeoutSec) || 120) * 1000;
    let timer = null;
    let timedOut = false;
    let cancelReject = null;
    // 超时必须能把 await 打断：JSR 的 generate() 在没有响应时不会自己 reject（旧版会一直挂着）
    // v1.54.1：看门狗不再依赖 bus——stream=false 时也要有超时，否则一旦接口挂起就永久卡住。
    const cancelled = new Promise((_, reject) => { cancelReject = reject; });
    timer = setInterval(() => {
        if (timedOut) return;
        if (Date.now() - lastEventAt >= limitMs) {
            timedOut = true;
            try { api.stopGenerationById?.(gid); } catch { /* ignore */ }
            try { api.stopAllGeneration?.(); } catch { /* ignore */ }
            cancelReject?.(new Error('timeout'));
        }
    }, 250);

    let raw;
    const call = Promise.resolve(api[fnName](config));
    call.catch(() => { /* race 之后由下面的分支决定报什么错，避免 unhandled rejection */ });
    try {
        raw = await Promise.race([call, cancelled]);
    } catch (err) {
        if (!timedOut) throw err;
        const got = stripThinking(fullText || deltaText).text.trim();
        throw new Error(`连续 ${Math.round(limitMs / 1000)} 秒没收到有效响应，已中止本次生成${got ? `（已收到 ${got.length} 字，可调大 timeout 重试）` : ''}。`);
    } finally {
        if (timer) clearInterval(timer);
        if (bus) for (const [evt, fn] of subs) { try { bus.removeListener(evt, fn); } catch { /* ignore */ } }
    }

    const fromReturn = stripThinking(normalizeGenResult(raw));
    const direct = stripPresetTags(fromReturn.text.trim());
    const fromTool = stripPresetTags(stripPresetTags(stripThinking(toolCallText(raw)).text).trim());
    const text = direct || fromTool || stripPresetTags(stripThinking(fullText || deltaText).text.trim());
    const reasoning = reasoningChars || fromReturn.thinking.length || String(raw?.reasoning ?? '').length;
    if (!text) throw new Error(emptyBodyMessage({ reasoningChars: reasoning, mode: m, toolCalls: Array.isArray(raw?.tool_calls) ? raw.tool_calls.length : 0, presetTools: m === 'preset' && presetUsesTools() }));

    const truncated = looksTruncated(text);
    return {
        text,
        mode: m,
        preset: m === 'preset' ? presetName() : null,
        via: fromTool && !direct ? 'tool_call' : fnName,
        chars: text.length,
        reasoningChars: reasoning,
        streamed: !direct && !!text,
        truncated,
        truncationHint: truncated
            ? '结尾像被切在半句（逗号/顿号/未闭合代码块）。多半是「最大回复长度」或预设 max_completion_tokens 不够：调大酒馆最大回复长度，或调用时给 maxTokens（例如 8192）。'
            : '',
    };
}
