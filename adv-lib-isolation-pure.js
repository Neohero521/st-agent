/**
 * 「插件到底往正常聊天里塞了什么」的纯逻辑（可脱离酒馆单测）。
 *
 * 背景：这个扩展的能力是「改酒馆」，所以它天然有好几条能漏进**所有**聊天请求的通道：
 *   ① ToolManager 注册（每个注册的工具都会进 data.tools）；
 *   ② ST 的 extensionPrompts 全局槽位（写一次每张卡每轮都带）；
 *   ③ 预设提示词（preset.promptAdd / promptEdit 改的是**当前预设**，任何输入框发出的请求都用它）；
 *   ④ 事件触发器（挂在 message_received 上会对你每一条正常消息开跑 Agent）；
 *   ⑤ 全局正则（promptOnly 的全局正则会在发模型前改写正文）。
 *
 * 这里只做「认领」和「汇总」，不碰任何酒馆状态，方便单测与审计。
 */

/** 我们自己写过 / 会写的 extensionPrompts 槽位名 */
export const OWN_KEY_RE = /^(st[-_]?agent|stagent)(?=$|[-_:.])/i;

/** 我们生成的提示词 id 前缀（preset.promptAdd 的默认 id、脚本 id 同族） */
export const OWN_PROMPT_ID_RE = /^(stagent|st[-_]agent)[-_.]/i;

/** 提示词显示名里的显式署名（用户手写的「ST Agent 相关说明」不会以这些形式开头） */
export const OWN_PROMPT_NAME_RE = /^\s*[[【(（]?\s*ST[ _-]?Agent\b/i;

/** 正文里的显式标记，只有我们自己的工具会写 */
export const OWN_CONTENT_MARK = '[st-agent]';

export function isOwnInjectKey(key) {
    return OWN_KEY_RE.test(String(key ?? '').trim());
}

/**
 * 一条预设提示词是不是「本插件写进去的」。
 * 判定只用显式证据：id 前缀、名字署名、正文标记；不做内容相似度猜测，
 * 免得把用户自己写的「讲讲 ST Agent」误判成插件产物。
 */
export function promptLooksOurs(prompt) {
    if (!prompt || typeof prompt !== 'object') return false;
    const id = String(prompt.id ?? '');
    const name = String(prompt.name ?? '');
    const content = String(prompt.content ?? '');
    if (OWN_PROMPT_ID_RE.test(id)) return true;
    if (OWN_PROMPT_NAME_RE.test(name)) return true;
    if (content.slice(0, 200).includes(OWN_CONTENT_MARK)) return true;
    return false;
}

/** 我们自己生成的全局正则 id（adv-lib-regex 的命名规则） */
export function regexLooksOurs(regex) {
    const id = String(regex?.id ?? '');
    const name = String(regex?.scriptName ?? '');
    return /^st[-_]?agent[-_]/i.test(id) || OWN_PROMPT_NAME_RE.test(name) || name.startsWith('st-agent');
}

/** 把各通道的残留摊平成一张表，并给出「每轮会多进多少字符」的粗估 */
export function summarizeLeaks({ tools = [], injects = [], presetPrompts = [], triggers = [], regexes = [] } = {}) {
    const ownInjects = injects.filter(x => isOwnInjectKey(x.key));
    const ownPrompts = presetPrompts.filter(promptLooksOurs);
    const ownRegexes = regexes.filter(regexLooksOurs);
    const activeTriggers = triggers.filter(t => t && t.enabled !== false);
    const injectChars = ownInjects.reduce((n, x) => n + Number(x.chars || 0), 0);
    const promptChars = ownPrompts.reduce((n, x) => n + String(x.content || '').length, 0);
    const leakChars = injectChars + promptChars;
    const total = tools.length + ownInjects.length + ownPrompts.length + activeTriggers.length + ownRegexes.length;
    return {
        total,
        leak_chars: leakChars,
        level: total === 0 ? 'clean' : (leakChars > 0 || tools.length ? 'leaking' : 'leftovers'),
        chat_tools: tools,
        injects: ownInjects,
        preset_prompts: ownPrompts.map(p => ({
            id: p.id ?? null,
            name: p.name ?? null,
            enabled: p.enabled !== false,
            chars: String(p.content || '').length,
            preview: String(p.content || '').slice(0, 80),
        })),
        triggers: activeTriggers,
        regexes: ownRegexes.map(r => ({ id: r.id ?? null, name: r.scriptName ?? null, promptOnly: !!r.promptOnly })),
    };
}
