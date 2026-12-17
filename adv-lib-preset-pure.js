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


/* ------------------------------ v1.56 预设协议隔离 ------------------------------ */

/**
 * 有些预设不是「一段提示词」，而是一整套渲染/工具协议：
 *   - `SPresetSettings`（几十万字的 JSON 配置，SoliUmbra 的 SPreset 用）
 *   - `<<<|catgodml|...>>>` 宏指令、`<run_tool_replacement>`
 *   - 「用 reply 工具回复 / 在 think_nya 里思考」这类工具绑定
 *   - 「正文必须包在 <game></game> 里」这类渲染标签要求
 *
 * 这些内容进了 Agent 的 system 提示，模型就会去调一个我们根本不提供的 reply 工具：
 * 思考完 → 工具调不动 → 正文为空。用户看到的就是「输出思维链后就没了」。
 *
 * 处理原则：语义块（文风、设定、口味、质量要求）全部保留；协议块跳过并在结果里列出来，
 * 让用户知道「不是没读到，是这类块对 Agent 无意义」。原文仍可用 preset.get 全量读。
 */

/** 纯配置块：内容是一整份 JSON，读进提示词只会占地方。 */
export const PRESET_CONFIG_IDS = ['SPresetSettings', 'SPresetSettingsV2', 'spreset_settings', 'version_info'];

export function looksLikeConfigBlob(body) {
    const s = String(body ?? '').trim();
    if (s.length < 600) return false;
    if (!(s.startsWith('{') || s.startsWith('['))) return false;
    try { JSON.parse(s); return true; } catch { return false; }
}

/** 工具绑定 / 工具调用协议：模型会照做，但 Agent 侧没有这些工具。 */
export const PRESET_TOOL_RE = /<run_tool_replacement>|soliumbra_reply|(?:使用|调用)\s*`?reply`?\s*工具|<tool_calls>|<tool_call\b/i;

/** 渲染标签协议：正文必须包在 <game> / <summary> / <options> / <think_nya> 里。 */
export const PRESET_RENDER_RE = /<(?:game|summary|options|comment|think_nya)>/i;

/** 去掉 catgodml 宏、run_tool_replacement 标记与 ST 注释宏，只留人能读的正文。 */
export function stripPresetDirectives(text) {
    let s = String(text ?? '');
    s = s.replace(/<<<\|[^>\n]*>>>/g, ' ');                 // <<<|catgodml|menu:...>>>
    s = s.replace(/<\/?run_tool_replacement>/gi, ' ');
    s = s.replace(/\{\{\/\/[\s\S]*?\}\}/g, ' ');            // {{// 注释 }}
    s = s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
    return s.trim();
}

/**
 * 判定一条预设块该不该进 Agent 提示。
 * 返回 { keep, reason, content }，reason ∈
 *   normal | empty | config | tool-protocol | render-protocol | trigger
 *
 * 注意 render-protocol 只跳过「短的纯格式指令块」（≤800 字）。长文风块里顺带提到
 * <summary>/<options> 之类标签时不能整段误杀——用户要求预设语义尽量全读，
 * 标签冲突由系统提示里的「私有协议不生效」统一兜底。
 */
export function classifyPresetBlock(block) {
    const raw = String(block?.content ?? '').trim();
    const id = String(block?.id ?? '');
    if (!raw) return { keep: false, reason: 'empty', content: '' };
    if (PRESET_CONFIG_IDS.includes(id) || looksLikeConfigBlob(raw)) {
        return { keep: false, reason: 'config', content: '' };
    }
    if (PRESET_TOOL_RE.test(raw)) return { keep: false, reason: 'tool-protocol', content: '' };
    if (raw.length <= 800 && PRESET_RENDER_RE.test(raw)) {
        return { keep: false, reason: 'render-protocol', content: '' };
    }
    const content = stripPresetDirectives(raw);
    if (!content) return { keep: false, reason: 'empty', content: '' };
    return { keep: true, reason: 'normal', content };
}

/**
 * 该块是否绑定了生成类型触发器（injection_trigger）。
 * 预设里的「继续时触发 / 模拟用户时触发」块不属于普通对话生成，Agent 每轮带着会误导读法。
 * 没有触发器或包含 normal 都视为普通块。
 */
export function isTriggerOnly(p, generationType = 'normal') {
    const triggers = p?.injection_trigger;
    if (!Array.isArray(triggers) || !triggers.length) return false;
    return !triggers.map(String).includes(generationType);
}

/**
 * 选出当前真正启用的提示词。
 *
 * ST 的启用状态与顺序不在 prompts[].enabled（Prompt 类构造时根本不存 enabled），
 * 而在 prompt_order[角色组].order[].enabled；全局策略的 dummyId 在 1.19 是 100001，
 * 旧版/角色策略可能是 100000 或角色 id。拿不到 prompt_order 时才退回 enabled 字段。
 */
export function promptOrderGroup(oaiSettings, characterId) {
    const orders = Array.isArray(oaiSettings?.prompt_order) ? oaiSettings.prompt_order : [];
    if (!orders.length) return null;
    const byId = id => orders.find(o => String(o.character_id) === String(id));
    if (characterId !== undefined && characterId !== null && characterId !== '') {
        const mine = byId(characterId);
        if (mine) return mine;
    }
    return byId(100001) || byId(100000)
        || [...orders].sort((a, b) => (b.order?.length || 0) - (a.order?.length || 0))[0]
        || null;
}

export function activePresetPrompts(oaiSettings, characterId) {
    const prompts = Array.isArray(oaiSettings?.prompts) ? oaiSettings.prompts : [];
    const group = promptOrderGroup(oaiSettings, characterId);
    if (!group || !Array.isArray(group.order)) {
        return prompts.filter(p => p && !p.marker && p.enabled !== false);
    }
    const byId = new Map(prompts.map(p => [String(p.identifier ?? p.id ?? ''), p]));
    const out = [];
    for (const entry of group.order) {
        if (!entry || entry.enabled === false) continue;
        const p = byId.get(String(entry.identifier ?? entry.id ?? ''));
        if (p) out.push(p);
    }
    return out;
}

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
    // JSR 展开形态：{ type:'in_chat'|'relative', depth, order }
    if (pos && pos.type) {
        if (pos.type === 'in_chat') {
            const depth = Number.isFinite(Number(pos.depth)) ? Number(pos.depth) : null;
            const order = Number.isFinite(Number(pos.order)) ? Number(pos.order) : null;
            return { type: 'in_chat', depth, order, label: `in_chat d${depth ?? '?'} o${order ?? '?'}` };
        }
        return { type: String(pos.type), depth: null, order: null, label: String(pos.type) };
    }
    // ST 原生形态：injection_position 0=relative（按 prompt_order 排），1=absolute/in-chat（按 depth/order 插）
    if (p && (p.injection_position === 1 || Number(p.injection_position) === 1)) {
        const depth = Number.isFinite(Number(p.injection_depth)) ? Number(p.injection_depth) : null;
        const order = Number.isFinite(Number(p.injection_order)) ? Number(p.injection_order) : null;
        return { type: 'in_chat', depth, order, label: `in_chat d${depth ?? '?'} o${order ?? '?'}` };
    }
    if (p && p.injection_position === 0) {
        return { type: 'relative', depth: null, order: null, label: 'relative' };
    }
    return { type: 'none', depth: null, order: null, label: '(占位符)' };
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
export function collectPresetBlocks(oaiSettings, { limit = DEFAULT_PRESET_CHAR_LIMIT, characterId = null } = {}) {
    if (!oaiSettings || !Array.isArray(oaiSettings.prompts)) return null;
    const name = String(oaiSettings.preset_settings_openai || '');
    const relative = [];
    const inChat = [];
    const skipped = [];

    for (const p of activePresetPrompts(oaiSettings, characterId)) {
        if (!p || p.marker) continue;
        const ident = String(p.identifier ?? p.id ?? '');
        if (PLACEHOLDER_IDS.includes(ident)) continue;
        const body = String(p.content ?? '').trim();
        if (!body) continue;
        if (isTriggerOnly(p)) {
            skipped.push({ id: ident, name: String(p.name ?? ident), reason: 'trigger', chars: body.length });
            continue;
        }
        const pos = positionOf(p);
        const verdict = classifyPresetBlock({ id: ident, name: p.name, content: body });
        if (!verdict.keep) {
            skipped.push({ id: ident, name: String(p.name ?? ident), reason: verdict.reason, chars: body.length });
            continue;
        }
        const block = {
            id: ident,
            name: String(p.name ?? ident),
            role: String(p.role ?? 'system'),
            position: pos.label,
            chars: verdict.content.length,
            content: verdict.content,
        };
        if (pos.type === 'in_chat') inChat.push({ ...block, depth: pos.depth ?? 0, order: pos.order ?? 100 });
        else relative.push(block);
    }

    inChat.sort((a, b) => (a.depth - b.depth) || (a.order - b.order) || a.id.localeCompare(b.id));
    const blocks = [...relative, ...inChat];
    if (!blocks.length && !skipped.length) return null;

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
        skipped,
        skipped_chars: skipped.reduce((n, b) => n + b.chars, 0),
        text: parts.join('\n\n'),
        truncated,
        chars: blocks.reduce((n, b) => n + b.chars, 0),
        limit: lim,
    };
}
