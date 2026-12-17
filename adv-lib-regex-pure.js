/**
 * 正则脚本的纯函数层（ST RegexScriptData ↔ JSR 4.13 TavernRegex）。
 *
 * 旧实现的两个硬伤：
 *   1. regex.test 读 target.find_regex —— ST 的字段名是 findRegex（camelCase），
 *      读不到就变成 new RegExp('')，于是「测正则」永远返回“全文匹配”；
 *   2. 全局正则只认 extension_settings.regex，预设里的 regex_scripts 完全看不见。
 * 这里把 13 个字段全部归一，并给出两个方向的转换，方便走 JSR 的
 * getTavernRegexes / updateTavernRegexesWith（内存 + 落盘 + UI 刷新一次到位）。
 */

export const REGEX_PLACEMENT = { MD_DISPLAY: 0, USER_INPUT: 1, AI_OUTPUT: 2, SLASH_COMMAND: 3, WORLD_INFO: 5, REASONING: 6 };

export const REGEX_FIELDS = ['id', 'scriptName', 'findRegex', 'replaceString', 'trimStrings', 'placement', 'disabled', 'markdownOnly', 'promptOnly', 'runOnEdit', 'substituteRegex', 'minDepth', 'maxDepth'];

export function newRegexId(seed) {
    const c = globalThis.crypto;
    if (c && typeof c.randomUUID === 'function') return c.randomUUID();
    return `st-agent-${seed !== undefined ? seed : Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function placementArray(v) {
    if (Array.isArray(v)) return [...new Set(v.map(Number).filter(n => Number.isInteger(n) && n >= 0 && n <= 6))].sort((a, b) => a - b);
    if (typeof v === 'number' || /^\d+$/.test(String(v ?? ''))) return [Number(v)];
    const names = { user_input: 1, ai_output: 2, slash_command: 3, world_info: 5, reasoning: 6 };
    if (v && typeof v === 'object') {
        return Object.entries(v).filter(([, on]) => on).map(([k]) => names[k]).filter(n => n !== undefined);
    }
    return [2];
}

/** ST 归一：13 个字段齐全，未知字段保留（旧版本可能多带 scope 等） */
export function normalizeRegexScript(raw = {}) {
    const src = raw || {};
    const out = { ...src };
    out.id = String(src.id || newRegexId());
    out.scriptName = String(src.scriptName ?? src.script_name ?? src.name ?? '');
    out.findRegex = String(src.findRegex ?? src.find_regex ?? '');
    out.replaceString = String(src.replaceString ?? src.replace_string ?? '');
    out.trimStrings = Array.isArray(src.trimStrings) ? src.trimStrings.map(String)
        : Array.isArray(src.trim_strings) ? src.trim_strings.map(String) : [];
    out.placement = placementArray(src.placement ?? src.source ?? null);
    out.disabled = src.disabled !== undefined ? !!src.disabled : src.enabled !== undefined ? !src.enabled : false;
    out.markdownOnly = !!(src.markdownOnly ?? (src.destination && src.destination.display));
    out.promptOnly = !!(src.promptOnly ?? (src.destination && src.destination.prompt));
    out.runOnEdit = !!(src.runOnEdit ?? src.run_on_edit);
    out.substituteRegex = Number(src.substituteRegex ?? 2) || 0;
    out.minDepth = src.minDepth === null || src.minDepth === undefined ? (src.min_depth ?? null) : Number(src.minDepth);
    out.maxDepth = src.maxDepth === null || src.maxDepth === undefined ? (src.max_depth ?? null) : Number(src.maxDepth);
    if (out.minDepth !== null && !Number.isFinite(Number(out.minDepth))) out.minDepth = null;
    if (out.maxDepth !== null && !Number.isFinite(Number(out.maxDepth))) out.maxDepth = null;
    return out;
}

/** ST → JSR TavernRegex（source / destination 语义化） */
export function toTavernRegex(raw) {
    const r = normalizeRegexScript(raw);
    const has = n => r.placement.includes(n);
    return {
        id: r.id,
        script_name: r.scriptName,
        enabled: !r.disabled,
        find_regex: r.findRegex,
        trim_strings: r.trimStrings,
        replace_string: r.replaceString,
        source: {
            user_input: has(REGEX_PLACEMENT.USER_INPUT),
            ai_output: has(REGEX_PLACEMENT.AI_OUTPUT),
            slash_command: has(REGEX_PLACEMENT.SLASH_COMMAND),
            world_info: has(REGEX_PLACEMENT.WORLD_INFO),
            reasoning: has(REGEX_PLACEMENT.REASONING),
        },
        destination: { display: r.markdownOnly, prompt: r.promptOnly },
        run_on_edit: r.runOnEdit,
        min_depth: r.minDepth,
        max_depth: r.maxDepth,
        substitute_regex: r.substituteRegex,
    };
}

export function fromTavernRegex(t) {
    const src = t || {};
    return normalizeRegexScript({
        id: src.id,
        scriptName: src.script_name ?? src.scriptName,
        findRegex: src.find_regex ?? src.findRegex,
        replaceString: src.replace_string ?? src.replaceString,
        trimStrings: src.trim_strings ?? src.trimStrings,
        placement: src.source ? src.source : src.placement,
        disabled: src.enabled === undefined ? src.disabled : !src.enabled,
        markdownOnly: src.destination ? !!src.destination.display : src.markdownOnly,
        promptOnly: src.destination ? !!src.destination.prompt : src.promptOnly,
        runOnEdit: src.run_on_edit ?? src.runOnEdit,
        substituteRegex: src.substitute_regex ?? src.substituteRegex,
        minDepth: src.min_depth !== undefined ? src.min_depth : src.minDepth,
        maxDepth: src.max_depth !== undefined ? src.max_depth : src.maxDepth,
    });
}

/** /pattern/flags → {pattern, flags}；非法给 null（用于静态体检，不执行 replace） */
export function parseFindRegex(findRegex) {
    const s = String(findRegex ?? '');
    const m = /^\/([\s\S]*)\/([gimsuy]*)$/.exec(s.trim());
    if (!m) {
        try { new RegExp(s, 'g'); return { pattern: s, flags: 'g', wrapped: false }; } catch { return null; }
    }
    try { new RegExp(m[1], m[2]); return { pattern: m[1], flags: m[2], wrapped: true }; } catch { return null; }
}

/**
 * 离线试跑：只做「正则替换 + trimStrings 裁捕获组」，不模拟 ST 的宏替换与 placement 过滤。
 * 真正的端到端试跑用 TH.formatAsTavernRegexedString（运行时那条）。
 */
export function testRegexReplace({ findRegex, replaceString = '', trimStrings = [], text = '' } = {}) {
    const parsed = parseFindRegex(findRegex);
    if (!parsed) return { ok: false, error: `正则无效：${findRegex}` };
    let re;
    try { re = new RegExp(parsed.pattern, parsed.flags.includes('g') ? parsed.flags : `${parsed.flags}g`); } catch (e) { return { ok: false, error: e.message }; }
    const before = String(text);
    const trims = (Array.isArray(trimStrings) ? trimStrings : []).map(String).filter(Boolean);
    const template = String(replaceString).replace(/{{match}}/gi, '$0');
    const out = before.replace(re, function (...args) {
        const groups = args.slice(0, -2);
        const maybeNamed = args[args.length - 1];
        const named = maybeNamed && typeof maybeNamed === 'object' ? maybeNamed : {};
        return template.replace(/\$(\d+)|\$<([^>]+)>/g, (_, num, name) => {
            let g = num ? groups[Number(num)] : named[name];
            if (!g) return '';
            for (const t of trims) g = String(g).split(t).join('');
            return g;
        });
    });
    return { ok: true, changed: out !== before, chars_before: before.length, chars_after: out.length, output: out };
}

/** 体检用：正则脚本的静态硬伤 */
export function auditRegexScript(raw) {
    const r = normalizeRegexScript(raw);
    const problems = [];
    const notes = [];
    const parsed = parseFindRegex(r.findRegex);
    if (!r.findRegex.trim()) problems.push('findRegex 为空');
    else if (!parsed) problems.push(`findRegex 不是合法正则：${r.findRegex.slice(0, 80)}`);
    else if (parsed.wrapped && !parsed.flags.includes('g')) notes.push('findRegex 没带 g 标志，只会替换第一处');
    if (!r.scriptName) notes.push('scriptName 为空：JSR 会显示成「未命名-<id>」');
    if (r.markdownOnly && r.promptOnly) notes.push('markdownOnly 与 promptOnly 同时为真：既改显示又改提示词，通常是误勾');
    if (!r.placement.length) problems.push('placement 为空：这条正则不会在任何位置执行');
    if (r.minDepth !== null && r.maxDepth !== null && r.minDepth > r.maxDepth) problems.push('minDepth > maxDepth，永远不会命中');
    if (/\{\{|\{%|<%/.test(r.replaceString)) notes.push('replaceString 里的模板/EJS 不会被求值（正则替换不做宏展开）');
    return { ok: problems.length === 0, problems, notes, script: r };
}