/**
 * v1.53 预设读取纯函数层。
 *
 * 之前两条通路都「读不全」：
 *   1) preset.prompts 默认 contentLimit=80，只回正文前 80 字，还只回 budget 四项；
 *   2) 塞进 Agent 系统提示的「读用户预设」只认带 system_prompt 的块，预设里
 *      用「插入到聊天中（in_chat）」写的破限、nudge、作者注全被丢掉，且总量被
 *      硬编码在 6000 字。
 *
 * 这里把「一条提示词怎么摊平」「整份预设怎么统计」「哪些块能进 Agent 提示」
 * 做成不依赖浏览器与酒馆的纯函数，两个调用方共用，测试也能直接测。
 */

/** v1.53.1：0 = 全文不截断（用户要求「每次发送都带上完整预设」）。 */
export const DEFAULT_PRESET_CHAR_LIMIT = 0;
export const MIN_PRESET_CHAR_LIMIT = 1000;
export const MAX_PRESET_CHAR_LIMIT = 200000;

/** 这些 id 是 PromptManager 的占位符，本体内容由酒馆在生成时填充，读出来只有空壳。 */
export const PLACEHOLDER_IDS = [
    'worldInfoBefore', 'worldInfoAfter', 'chatHistory', 'dialogueExamples',
    'personaDescription', 'charDescription', 'charPersonality', 'scenario',
];

export function clampPresetCharLimit(v, fallback = DEFAULT_PRESET_CHAR_LIMIT) {
    const n = Number(v);
    if (!Number.isFinite(n) || n === 0) return 0;          // 0 / 空 / 非法 → 全文
    if (n < 0) return fallback;
    if (n < MIN_PRESET_CHAR_LIMIT) return MIN_PRESET_CHAR_LIMIT;
    return Math.min(MAX_PRESET_CHAR_LIMIT, Math.round(n));
}

export function positionOf(p) {
    const pos = p?.position;
    if (!pos || !pos.type) return { type: 'none', depth: null, order: null, label: '(占位符)' };
    if (pos.type === 'in_chat') {
        const depth = Number.isFinite(Number(pos.depth)) ? Number(pos.depth) : null;
        const order = Number.isFinite(Number(pos.order)) ? Number(pos.order) : null;
        return { type: 'in_chat', depth, order, label: `in_chat d${depth ?? '?'} o${order ?? '?'}` };
    }
    return { type: String(pos.type), depth: null, order: null, label: String(pos.type) };
}

/**
 * 摊平一条提示词。limit 省略 / <=0 表示全文（v1.53 起默认全文）。
 */
export function promptBrief(p, limit = 0) {
    const body = String(p?.content ?? '');
    const lim = Number(limit);
    const useLimit = Number.isFinite(lim) && lim > 0;
    const pos = positionOf(p);
    return {
        id: String(p?.id ?? ''),
        name: p?.name ?? '',
        enabled: !!p?.enabled,
        role: p?.role ?? 'system',
        marker: !!p?.marker,
        system_prompt: !!p?.system_prompt,
        forbid_overrides: !!p?.forbid_overrides,
        position: pos.label,
        position_type: pos.type,
        depth: pos.depth,
        order: pos.order,
        chars: body.length,
        truncated: useLimit && body.length > lim,
        content: useLimit && body.length > lim ? body.slice(0, lim) : body,
    };
}

export function presetStats(preset) {
    const all = [...(preset?.prompts || []), ...(preset?.prompts_unused || [])];
    return {
        total: all.length,
        enabled: (preset?.prompts || []).filter(p => p?.enabled).length,
        chars: all.reduce((n, p) => n + String(p?.content ?? '').length, 0),
        used_chars: (preset?.prompts || []).reduce((n, p) => n + String(p?.content ?? '').length, 0),
        unused_chars: (preset?.prompts_unused || []).reduce((n, p) => n + String(p?.content ?? '').length, 0),
    };
}

function extensionSummary(ext) {
    if (!ext || typeof ext !== 'object') return { keys: [], sizes: {} };
    const sizes = {};
    for (const [k, v] of Object.entries(ext)) {
        if (Array.isArray(v)) sizes[k] = `${v.length} 项`;
        else if (v && typeof v === 'object') sizes[k] = `${Object.keys(v).length} 键`;
        else sizes[k] = typeof v;
    }
    return { keys: Object.keys(ext), sizes };
}

/** 预设概览：全文提示词 + 完整采样设置 + 扩展摘要。 */
export function presetView(preset, { contentLimit = 0, includeUnused = true } = {}) {
    const stats = presetStats(preset);
    return {
        ok: true,
        stats,
        settings: { ...(preset?.settings || {}) },
        extensions: extensionSummary(preset?.extensions),
        prompts: (preset?.prompts || []).map(p => promptBrief(p, contentLimit)),
        unused: includeUnused ? (preset?.prompts_unused || []).map(p => promptBrief(p, contentLimit)) : undefined,
    };
}

/** 整份预设快照：可选原始 JSON（酒馆存盘的形状：prompts/prompts_unused/settings/extensions）。 */
export function presetSnapshot(preset, { raw = false, rawLimit = 120000 } = {}) {
    const stats = presetStats(preset);
    const out = {
        ok: true,
        stats,
        settings: { ...(preset?.settings || {}) },
        extensions: extensionSummary(preset?.extensions),
        prompts: (preset?.prompts || []).map(p => promptBrief(p, 0)),
        prompts_unused: (preset?.prompts_unused || []).map(p => promptBrief(p, 0)),
    };
    if (raw) {
        let json = '';
        try { json = JSON.stringify(preset); } catch { json = ''; }
        const lim = Math.max(0, Number(rawLimit) || 0);
        out.raw_chars = json.length;
        out.raw_truncated = lim > 0 && json.length > lim;
        out.raw = lim > 0 && json.length > lim ? json.slice(0, lim) : json;
    }
    return out;
}

/**
 * 从「已展开」的 oai_settings（chatCompletionSettings）里挑能进 Agent 系统提示的块。
 *
 * 保留策略（v1.53 放宽）：
 *   - 跳过 marker 与占位符（worldInfoBefore/After、chatHistory、dialogueExamples…）
 *   - 其余不管角色是 system / user / assistant，也不管 position 是 relative 还是
 *     in_chat，一律收；按 relative 顺序 + in_chat 由浅到深排列，并标注位置，
 *     这样预设里写在「深度 0 / 深度 4」的破限、nudge 不会再被静默丢掉。
 *
 * 返回 { name, blocks: [{id,name,role,position,chars,content}], text, truncated, chars }。
 */
export function collectPresetBlocks(oaiSettings, { limit = DEFAULT_PRESET_CHAR_LIMIT } = {}) {
    if (!oaiSettings || !Array.isArray(oaiSettings.prompts)) return null;
    const name = String(oaiSettings.preset_settings_openai || '');
    const relative = [];
    const inChat = [];

    for (const p of oaiSettings.prompts) {
        if (!p || p.marker) continue;
        const ident = String(p.identifier ?? p.id ?? '');
        if (PLACEHOLDER_IDS.includes(ident)) continue;
        const body = String(p.content ?? '').trim();
        if (!body) continue;
        const pos = positionOf(p);
        const block = {
            id: ident,
            name: String(p.name ?? ident),
            role: String(p.role ?? 'system'),
            position: pos.label,
            chars: body.length,
            content: body,
        };
        if (pos.type === 'in_chat') inChat.push({ ...block, depth: pos.depth ?? 0, order: pos.order ?? 100 });
        else relative.push(block);
    }

    inChat.sort((a, b) => (a.depth - b.depth) || (a.order - b.order) || a.id.localeCompare(b.id));
    const blocks = [...relative, ...inChat];
    if (!blocks.length) return null;

    const lim = clampPresetCharLimit(limit);
    // lim === 0：全文，一段不剪
    const parts = [];
    let used = 0;
    let truncated = false;
    for (const b of blocks) {
        const head = b.position === 'relative'
            ? `【${b.name}｜${b.role}】`
            : `【${b.name}｜${b.role}｜${b.position}】`;
        const piece = `${head}\n${b.content}`;
        if (lim === 0) { parts.push(piece); used += piece.length + 2; continue; }
        const room = lim - used;
        if (room <= 0) { truncated = true; break; }
        if (piece.length > room) {
            parts.push(piece.slice(0, room));
            truncated = true;
            break;
        }
        parts.push(piece);
        used += piece.length + 2;
    }

    return {
        name,
        blocks: blocks.map(({ content, ...rest }) => rest),
        text: parts.join('\n\n'),
        truncated,
        chars: blocks.reduce((n, b) => n + b.chars, 0),
        limit: lim,
    };
}