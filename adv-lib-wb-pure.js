/**
 * 世界书条目的「全字段」纯函数层（对齐 SillyTavern 1.19.1 world-info.js）。
 *
 * 背景：ST 的条目不是一个松散对象，newWorldInfoEntryDefinition 里定义了 40 个字段，
 * 少一个就会在某个场景里出问题（selective=null → 次级关键词直接失效；role=null → at_depth
 * 的 role 变成 0 之外的怪值；缺 triggers/characterFilter → 迁移或过滤时被重置）。
 * 旧实现 entryFields() 只回填了 26 个，且默认值有几处和官方不一致（selective=null、role=null）。
 *
 * 另一件事：JS-Slash-Runner 4.13 会把「绑定在某本世界书上的脚本」存进世界书里的一条特殊条目
 * （uid=1000001、comment=酒馆助手绑定数据（勿删）、extra.tavern_helper.scripts）。
 * Agent 若把它当普通条目统计 / 覆盖 / 删除，等于静默删掉用户的脚本。这里统一做识别与保护。
 */

export const WB_POSITIONS = [
    { num: 0, name: 'before_character_definition', label: '角色定义前' },
    { num: 1, name: 'after_character_definition', label: '角色定义后' },
    { num: 2, name: 'before_author_note', label: '作者注释前' },
    { num: 3, name: 'after_author_note', label: '作者注释后' },
    { num: 4, name: 'at_depth', label: '@深度' },
    { num: 5, name: 'before_example_messages', label: '示例消息前' },
    { num: 6, name: 'after_example_messages', label: '示例消息后' },
    { num: 7, name: 'outlet', label: 'outlet（命名出口）' },
];

export const WB_LOGIC = { and_any: 0, not_all: 1, not_any: 2, and_all: 3 };
export const WB_ROLE = { system: 0, user: 1, assistant: 2 };

export const WB_ENTRY_DEFAULTS = {
    key: [],
    keysecondary: [],
    comment: '',
    content: '',
    constant: false,
    vectorized: false,
    selective: true,
    selectiveLogic: 0,
    addMemo: false,
    order: 100,
    position: 0,
    disable: false,
    ignoreBudget: false,
    excludeRecursion: false,
    preventRecursion: false,
    matchPersonaDescription: false,
    matchCharacterDescription: false,
    matchCharacterPersonality: false,
    matchCharacterDepthPrompt: false,
    matchScenario: false,
    matchCreatorNotes: false,
    delayUntilRecursion: 0,
    probability: 100,
    useProbability: true,
    depth: 4,
    outletName: '',
    group: '',
    groupOverride: false,
    groupWeight: 100,
    scanDepth: null,
    caseSensitive: null,
    matchWholeWords: null,
    useGroupScoring: null,
    automationId: '',
    role: 0,
    sticky: null,
    cooldown: null,
    delay: null,
    triggers: [],
};

export const BINDING_UID = 1000001;
export const BINDING_NAME = '酒馆助手绑定数据（勿删）';
export const BINDING_FIELD = 'tavern_helper';

export function posNameToNum(v) {
    if (v === null || v === undefined || v === '') return 0;
    if (typeof v === 'number' || /^\d+$/.test(String(v))) {
        const n = Number(v);
        return Number.isFinite(n) ? Math.max(0, Math.min(7, n)) : 0;
    }
    const hit = WB_POSITIONS.find(p => p.name === String(v));
    if (hit) return hit.num;
    const alias = {
        before_char: 0, after_char: 1, antop: 2, anbottom: 3, atdepth: 4, emtop: 5, embottom: 6,
        before_character_definition: 0, after_character_definition: 1, before_author_note: 2, after_author_note: 3,
        before_example_messages: 5, after_example_messages: 6, outlet: 7,
    }[String(v).toLowerCase()];
    return alias === undefined ? 0 : alias;
}

export function posNumToName(n) {
    const hit = WB_POSITIONS.find(p => p.num === Number(n));
    return hit ? hit.name : 'before_character_definition';
}

export function logicNameToNum(v) {
    if (typeof v === 'number' || /^\d+$/.test(String(v ?? ''))) return Math.max(0, Math.min(3, Number(v)));
    return WB_LOGIC[String(v || 'and_any')] ?? 0;
}

export function roleNameToNum(v) {
    if (typeof v === 'number' || /^\d+$/.test(String(v ?? ''))) return Math.max(0, Math.min(2, Number(v)));
    return WB_ROLE[String(v || 'system')] ?? 0;
}

function asStringArray(v) {
    if (Array.isArray(v)) return v.map(x => String(x)).filter(s => s !== '');
    if (v === null || v === undefined || v === '') return [];
    return String(v).split(/[,，\n]/).map(s => s.trim()).filter(Boolean);
}

function pickNum(v, fallback) {
    if (v === null || v === undefined || v === '') return fallback;
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
}

function pickNullableNum(v) {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
}

/**
 * 把一条原始 ST 条目补齐成官方全字段（保留未知字段与 extra），并在缺失时给出正确默认值。
 * 不修改入参。
 */
export function normalizeWbEntry(raw = {}, uidFallback) {
    const src = (raw && typeof raw === 'object') ? raw : {};
    const out = { ...src };
    out.uid = Number.isFinite(Number(src.uid)) ? Number(src.uid) : (uidFallback !== undefined ? Number(uidFallback) : 0);
    out.key = asStringArray(src.key);
    out.keysecondary = asStringArray(src.keysecondary);
    out.comment = String(src.comment ?? '');
    out.content = String(src.content ?? '');
    for (const k of ['constant', 'vectorized', 'selective', 'addMemo', 'disable', 'ignoreBudget', 'excludeRecursion', 'preventRecursion',
        'matchPersonaDescription', 'matchCharacterDescription', 'matchCharacterPersonality', 'matchCharacterDepthPrompt',
        'matchScenario', 'matchCreatorNotes', 'useProbability', 'groupOverride']) {
        out[k] = src[k] === undefined || src[k] === null ? WB_ENTRY_DEFAULTS[k] : !!src[k];
    }
    out.selectiveLogic = src.selectiveLogic === undefined || src.selectiveLogic === null
        ? WB_ENTRY_DEFAULTS.selectiveLogic : logicNameToNum(src.selectiveLogic);
    out.position = src.position === undefined || src.position === null ? 0 : posNameToNum(src.position);
    out.role = src.role === undefined || src.role === null ? 0 : roleNameToNum(src.role);
    out.order = pickNum(src.order, 100);
    out.depth = pickNum(src.depth, 4);
    out.probability = pickNum(src.probability, 100);
    out.groupWeight = pickNum(src.groupWeight, 100);
    out.delayUntilRecursion = src.delayUntilRecursion === false ? 0 : pickNum(src.delayUntilRecursion, 0);
    out.scanDepth = pickNullableNum(src.scanDepth);
    out.caseSensitive = src.caseSensitive === null || src.caseSensitive === undefined ? null : !!src.caseSensitive;
    out.matchWholeWords = src.matchWholeWords === null || src.matchWholeWords === undefined ? null : !!src.matchWholeWords;
    out.useGroupScoring = src.useGroupScoring === null || src.useGroupScoring === undefined ? null : !!src.useGroupScoring;
    out.sticky = pickNullableNum(src.sticky);
    out.cooldown = pickNullableNum(src.cooldown);
    out.delay = pickNullableNum(src.delay);
    out.outletName = String(src.outletName ?? '');
    out.group = String(src.group ?? '');
    out.automationId = String(src.automationId ?? '');
    out.triggers = asStringArray(src.triggers);
    // characterFilter 三个字段在 ST 里是平铺的，JSR 侧聚成对象；两边都保留
    out.characterFilterNames = asStringArray(src.characterFilterNames);
    out.characterFilterTags = asStringArray(src.characterFilterTags);
    out.characterFilterExclude = !!src.characterFilterExclude;
    if (out.extra === undefined) out.extra = {};
    if (out.extensions === undefined) out.extensions = undefined;
    return out;
}

export function isBindingEntry(entry) {
    if (!entry || typeof entry !== 'object') return false;
    if (Number(entry.uid) === BINDING_UID) return true;
    if (entry.comment === BINDING_NAME) return true;
    return !!(entry.extra && typeof entry.extra === 'object' && entry.extra[BINDING_FIELD]);
}

/** 读出世界书里所有绑定条目的脚本（多个绑定条目按出现顺序合并、按 id 去重，和 JSR mergeBindings 一致） */
export function bindingScriptsFromBook(book) {
    const entries = (book && book.entries) || {};
    const list = Object.values(entries)
        .filter(isBindingEntry)
        .sort((a, b) => (Number(a.uid) === BINDING_UID ? -1 : 0) - (Number(b.uid) === BINDING_UID ? -1 : 0));
    const seen = new Set();
    const scripts = [];
    for (const e of list) {
        const raw = e && e.extra && e.extra[BINDING_FIELD];
        const arr = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.scripts) ? raw.scripts : []);
        for (const s of arr) {
            const id = s && s.id ? String(s.id) : '';
            if (id && seen.has(id)) continue;
            if (id) seen.add(id);
            scripts.push(s);
        }
    }
    return scripts;
}

export function maxUidOf(entries) {
    return Object.values(entries || {}).reduce((n, e) => Math.max(n, Number(e && e.uid) || 0), 0);
}

/** 构造一条 JSR 同款绑定条目（禁用、向量化、概率 0，永远不会被激活） */
export function makeBindingEntry(scripts, displayIndex = 0) {
    return {
        uid: BINDING_UID,
        key: [],
        keysecondary: [],
        comment: BINDING_NAME,
        content: '这里故意没有填写内容, 不用管它. 这个条目保存着酒馆助手绑定在这本世界书上的数据, 请不要删除这个条目。\nThis entry is intentionally left empty, just ignore it. It stores the Tavern Helper data bound to this worldbook, please do not delete it.',
        constant: false,
        vectorized: true,
        selective: true,
        selectiveLogic: 0,
        addMemo: true,
        order: 1000000,
        position: 0,
        disable: true,
        excludeRecursion: true,
        preventRecursion: true,
        delayUntilRecursion: false,
        probability: 0,
        useProbability: true,
        depth: 4,
        group: '',
        groupOverride: false,
        groupWeight: 100,
        scanDepth: null,
        caseSensitive: null,
        matchWholeWords: null,
        useGroupScoring: null,
        automationId: '',
        role: 0,
        sticky: null,
        cooldown: null,
        delay: null,
        displayIndex: Number(displayIndex) || 0,
        extra: { [BINDING_FIELD]: { scripts } },
    };
}

/** 把绑定条目写回 entries（先清掉所有旧的，再在末尾追加唯一一条；scripts 为空则只清不写） */
export function applyBindingToEntries(entries, scripts) {
    const out = { ...entries };
    for (const [uid, e] of Object.entries(out)) {
        if (isBindingEntry(e)) delete out[uid];
    }
    const list = Array.isArray(scripts) ? scripts : [];
    if (list.length) {
        const maxDisplay = Object.values(out).reduce((n, e) => Math.max(n, Number(e && e.displayIndex) || 0), -1);
        out[BINDING_UID] = makeBindingEntry(list, maxDisplay + 1);
    }
    return out;
}

/** 给 Agent 看的摘要（content 截断、带上保护标记） */
export function summarizeWbEntry(entry, { contentLimit = 200 } = {}) {
    const e = normalizeWbEntry(entry);
    return {
        uid: e.uid,
        comment: e.comment,
        enabled: !e.disable,
        constant: e.constant,
        selective: e.selective,
        position: e.position,
        position_name: posNumToName(e.position),
        role: e.role,
        order: e.order,
        depth: e.depth,
        keys: e.key,
        secondary_keys: e.keysecondary,
        selective_logic: e.selectiveLogic,
        vectorized: e.vectorized,
        probability: e.useProbability ? e.probability : 100,
        recursion: { prevent_incoming: e.excludeRecursion, prevent_outgoing: e.preventRecursion, delay_until: e.delayUntilRecursion || null },
        effect: { sticky: e.sticky, cooldown: e.cooldown, delay: e.delay },
        chars: e.content.length,
        content: String(e.content).slice(0, Math.max(0, contentLimit)),
        protected: isBindingEntry(e),
    };
}

/** ST 原始条目 → JSR 的 WorldbookEntry（strategy / position / recursion / effect 四块） */
export function toTavernEntry(raw) {
    const e = normalizeWbEntry(raw);
    return {
        uid: e.uid,
        name: e.comment,
        enabled: !e.disable,
        strategy: {
            type: e.constant ? 'constant' : e.vectorized ? 'vectorized' : 'selective',
            keys: e.key,
            keys_secondary: { logic: Object.keys(WB_LOGIC).find(k => WB_LOGIC[k] === e.selectiveLogic) || 'and_any', keys: e.keysecondary },
            scan_depth: e.scanDepth === null ? 'same_as_global' : e.scanDepth,
        },
        position: {
            type: posNumToName(e.position),
            role: Object.keys(WB_ROLE).find(k => WB_ROLE[k] === e.role) || 'system',
            depth: e.depth,
            order: e.order,
        },
        content: e.content,
        probability: e.useProbability ? e.probability : 100,
        recursion: { prevent_incoming: e.excludeRecursion, prevent_outgoing: e.preventRecursion, delay_until: e.delayUntilRecursion || null },
        effect: { sticky: e.sticky, cooldown: e.cooldown, delay: e.delay },
        addMemo: e.addMemo,
        matchPersonaDescription: e.matchPersonaDescription,
        matchCharacterDescription: e.matchCharacterDescription,
        matchCharacterPersonality: e.matchCharacterPersonality,
        matchCharacterDepthPrompt: e.matchCharacterDepthPrompt,
        matchScenario: e.matchScenario,
        matchCreatorNotes: e.matchCreatorNotes,
        group: e.group,
        groupOverride: e.groupOverride,
        groupWeight: e.groupWeight,
        caseSensitive: e.caseSensitive,
        matchWholeWords: e.matchWholeWords,
        useGroupScoring: e.useGroupScoring,
        automationId: e.automationId,
        ignoreBudget: e.ignoreBudget,
        outletName: e.outletName,
        triggers: e.triggers,
        characterFilter: { isExclude: e.characterFilterExclude, names: e.characterFilterNames, tags: e.characterFilterTags },
        extra: e.extra || {},
    };
}

/** JSR WorldbookEntry → ST 原始条目（写入前用；未知字段丢弃由 ST 自己兜底） */
export function fromTavernEntry(t, displayIndex = 0) {
    const src = t || {};
    const strat = src.strategy || {};
    const pos = src.position || {};
    const rec = src.recursion || {};
    const eff = src.effect || {};
    const cf = src.characterFilter || {};
    const role = roleNameToNum(pos.role);
    return normalizeWbEntry({
        uid: src.uid,
        displayIndex: Number(src.displayIndex ?? displayIndex) || 0,
        comment: src.name ?? src.comment ?? '',
        disable: !(src.enabled ?? true),
        constant: strat.type ? strat.type === 'constant' : true,
        selective: strat.type === 'selective',
        vectorized: strat.type === 'vectorized',
        key: strat.keys || [],
        keysecondary: (strat.keys_secondary && strat.keys_secondary.keys) || [],
        selectiveLogic: logicNameToNum((strat.keys_secondary && strat.keys_secondary.logic) || 'and_any'),
        scanDepth: strat.scan_depth === 'same_as_global' ? null : (strat.scan_depth ?? null),
        position: posNameToNum(pos.type || 'at_depth'),
        role,
        depth: pos.depth ?? 4,
        order: pos.order ?? 100,
        content: src.content ?? '',
        useProbability: true,
        probability: src.probability ?? 100,
        excludeRecursion: rec.prevent_incoming ?? false,
        preventRecursion: rec.prevent_outgoing ?? false,
        delayUntilRecursion: rec.delay_until ?? 0,
        sticky: eff.sticky ?? null,
        cooldown: eff.cooldown ?? null,
        delay: eff.delay ?? null,
        addMemo: src.addMemo,
        matchPersonaDescription: src.matchPersonaDescription,
        matchCharacterDescription: src.matchCharacterDescription,
        matchCharacterPersonality: src.matchCharacterPersonality,
        matchCharacterDepthPrompt: src.matchCharacterDepthPrompt,
        matchScenario: src.matchScenario,
        matchCreatorNotes: src.matchCreatorNotes,
        group: src.group,
        groupOverride: src.groupOverride,
        groupWeight: src.groupWeight,
        caseSensitive: src.caseSensitive,
        matchWholeWords: src.matchWholeWords,
        useGroupScoring: src.useGroupScoring,
        automationId: src.automationId,
        ignoreBudget: src.ignoreBudget,
        outletName: src.outletName,
        triggers: src.triggers,
        characterFilterExclude: cf.isExclude,
        characterFilterNames: cf.names,
        characterFilterTags: cf.tags,
        extra: src.extra || {},
    }, displayIndex);
}