import { getContext } from '../../../extensions.js';
import { c, participants, indexOfId, roleOf, msgVars, parseValue, stringifyValue, persistChat, refreshMessage, varStore, readVar, writeVar, deleteVar, describeMessage, getMessages, setMessage, createMessage, deleteMessages, swipeMessage } from './adv-lib-core.js';
import { allRegexes, buildRegExp, testRegex, setRegexEnabled, loadPreset, listPresets, setPersona, helper, helperInfo, listScripts, setScript, scriptMod, getScriptModule } from './adv-lib-ext.js';
import { branchChatAt, renameChatTo, attachedTriggers, triggerList, detachTrigger, attachTrigger, addTrigger, removeTrigger, listTriggers, personaAvatar, listPersonas, setPersonaDesc, switchPersona, listGroups, activateGroup, countTokens, expandMacros, genInfo, stopGen, setGlobalBook, qrApi, persistQuickReplies, qrSets, qrList, qrCreateSet, qrAdd, qrDelete, qrRun, searchAllChats, genRaw, SAMPLER_KEYS, samplerStore, samplerGet, samplerSet } from './adv-lib-aux.js';
import { wbToStEntry, wbPosNum, wbRoleNum } from './adv-lib-spec-pure.js';
import {
    normalizeWbEntry, fromTavernEntry, toTavernEntry,
    isBindingEntry, bindingScriptsFromBook, maxUidOf,
    BINDING_UID, BINDING_NAME,
} from './adv-lib-wb-pure.js';
import { thSoft } from './adv-lib-compat.js';

/**
 * 世界书条目（对齐 ST 1.19.1 的 40 字段 schema）。
 *
 * 展示口径同时给两套字段：
 *   - ST 原始（keys / secondary_keys / enabled / position ...）：现有工具与读卡器习惯这套；
 *   - 语义化（strategy / recursion / effect ...）：和 JSR 4.13 的 WorldbookEntry 对齐，便于写脚本。
 * 关键新增：`protected` —— JSR 把脚本绑在世界书的 uid=1000001 条目里，误删等于静默删脚本。
 */
export function entryFields(e, { contentLimit } = {}) {
    const n = normalizeWbEntry(e);
    const t = toTavernEntry(n);
    return {
        uid: n.uid,
        display_index: n.displayIndex ?? null,
        keys: n.key,
        secondary_keys: n.keysecondary,
        content: contentLimit ? String(n.content).slice(0, contentLimit) : n.content,
        comment: n.comment,
        enabled: !n.disable,
        constant: n.constant,
        selective: n.selective,
        selective_logic: t.strategy.keys_secondary.logic,
        position: n.position,
        position_name: t.position.type,
        role: n.role,
        order: n.order,
        depth: n.depth,
        probability: n.probability,
        use_probability: n.useProbability,
        vectorized: n.vectorized,
        group: n.group,
        group_override: n.groupOverride,
        group_weight: n.groupWeight,
        scan_depth: n.scanDepth,
        case_sensitive: n.caseSensitive,
        match_whole_words: n.matchWholeWords,
        recursion: t.recursion,
        effect: t.effect,
        filters: {
            persona: n.matchPersonaDescription,
            character: n.matchCharacterDescription,
            personality: n.matchCharacterPersonality,
            depth_prompt: n.matchCharacterDepthPrompt,
            scenario: n.matchScenario,
            creator_notes: n.matchCreatorNotes,
        },
        character_filter: t.characterFilter,
        triggers: n.triggers,
        outlet_name: n.outletName,
        automation_id: n.automationId,
        add_memo: n.addMemo,
        ignore_budget: n.ignoreBudget,
        // 兼容旧读卡器字段
        preventRecursion: n.preventRecursion,
        excludeRecursion: n.excludeRecursion,
        delayUntilRecursion: n.delayUntilRecursion,
        extensions: n.extensions,
        chars: String(n.content || '').length,
        protected: isBindingEntry(n),
    };
}

export async function loadBook(name) {
    if (!name) throw new Error('需要世界书名字（先用 world.list 查）');
    const data = await c().loadWorldInfo(name);
    if (!data) throw new Error(`世界书「${name}」不存在或为空`);
    data.entries = data.entries || {};
    return data;
}

function bindingMeta(data) {
    const entries = Object.values(data.entries || {}).filter(isBindingEntry);
    if (!entries.length) return null;
    return {
        protected: true,
        uid: BINDING_UID,
        name: BINDING_NAME,
        scripts: bindingScriptsFromBook(data).length,
        entries: entries.length,
    };
}

export async function getEntries({ name, uid, keyword, limit = 50, includeBinding = false, contentLimit } = {}) {
    const data = await loadBook(name);
    let list = Object.values(data.entries).map(e => entryFields(e, { contentLimit }));
    if (uid !== undefined && uid !== null && uid !== '') {
        const found = list.find(e => String(e.uid) === String(uid));
        return { name, count: found ? 1 : 0, entries: found ? [found] : [] };
    }
    if (!includeBinding) list = list.filter(e => !e.protected);
    if (keyword) {
        const k = String(keyword).toLowerCase();
        list = list.filter(e => [e.comment, e.content, ...(e.keys || []), ...(e.secondary_keys || [])].join(' ').toLowerCase().includes(k));
    }
    const total = list.length;
    const page = list.slice(0, Number(limit) || 50);
    return { name, count: total, returned: page.length, binding: bindingMeta(data), entries: page };
}

/**
 * 写卡器条目 meta（snake_case，照抄 ENTRY_TEMPLATES）→ 酒馆 entry 字段（camelCase）。
 * 只应用模板里真实给出的键，没给的保持原值，避免把 AI 手写的配置覆盖成默认。
 */
const META_FIELD_MAP = {
    constant: 'constant',
    selective: 'selective',
    position: 'position',
    depth: 'depth',
    order: 'order',
    insertion_order: 'order',
    enabled: 'enabled',
    prevent_recursion: 'preventRecursion',
    exclude_recursion: 'excludeRecursion',
    delay_until_recursion: 'delayUntilRecursion',
    cooldown: 'cooldown',
    delay: 'delay',
    sticky: 'sticky',
    use_regex: 'useRegex',
    match_whole_words: 'matchWholeWords',
    scan_depth: 'scanDepth',
    selectiveLogic: 'selectiveLogic',
    probability: 'probability',
    useProbability: 'useProbability',
    group: 'group',
    group_weight: 'groupWeight',
    keys: 'key',
    secondary_keys: 'keysecondary',
};

export function applyEntryMeta(target, meta) {
    if (!meta || typeof meta !== 'object') return target;
    // 写卡器 TavernHelper 风格嵌套：strategy{type,keys,keys_secondary} / recursion{prevent_*}
    if (meta.strategy && typeof meta.strategy === 'object') {
        const st = meta.strategy;
        if (st.type) {
            target.constant = st.type === 'constant';
            target.vectorized = st.type === 'vectorized';
            if (st.type === 'selective') target.selective = true;
        }
        if (Array.isArray(st.keys)) target.key = st.keys.filter(k => typeof k === 'string' && k);
        const sec = Array.isArray(st.keys_secondary) ? st.keys_secondary
            : (st.keys_secondary && Array.isArray(st.keys_secondary.keys) ? st.keys_secondary.keys : null);
        if (sec) target.keysecondary = sec.filter(k => typeof k === 'string' && k);
        if (st.keys_secondary && st.keys_secondary.logic) target.selectiveLogic = st.keys_secondary.logic;
        if (st.scan_depth !== undefined) target.scanDepth = st.scan_depth === 'same_as_global' ? null : st.scan_depth;
    }
    if (meta.recursion && typeof meta.recursion === 'object') {
        const rc = meta.recursion;
        if (rc.prevent_outgoing !== undefined) target.excludeRecursion = !!rc.prevent_outgoing;
        if (rc.prevent_incoming !== undefined) target.preventRecursion = !!rc.prevent_incoming;
        if (rc.delay_until !== undefined) target.delayUntilRecursion = Number(rc.delay_until) || 0;
    }
    if (meta.effect && typeof meta.effect === 'object') {
        const ef = meta.effect;
        if (ef.sticky !== undefined) target.sticky = ef.sticky === null ? null : Number(ef.sticky);
        if (ef.cooldown !== undefined) target.cooldown = ef.cooldown === null ? null : Number(ef.cooldown);
        if (ef.delay !== undefined) target.delay = ef.delay === null ? null : Number(ef.delay);
    }
    if (meta.position && typeof meta.position === 'object') {
        const p = meta.position;
        if (p.type !== undefined) target.position = wbPosNum(p.type);
        if (p.role !== undefined) target.role = wbRoleNum(p.role);
        if (p.depth !== undefined) target.depth = Number(p.depth);
        if (p.order !== undefined) target.order = Number(p.order);
    }
    if (meta.character_filter && typeof meta.character_filter === 'object') {
        const cf = meta.character_filter;
        if (cf.isExclude !== undefined) target.characterFilterExclude = !!cf.isExclude;
        if (Array.isArray(cf.names)) target.characterFilterNames = cf.names;
        if (Array.isArray(cf.tags)) target.characterFilterTags = cf.tags;
    }
    for (const [k, v] of Object.entries(meta)) {
        const field = META_FIELD_MAP[k];
        if (!field) continue;
        if (v === undefined) continue;
        if (field === 'enabled') { target.disable = !v; continue; }
        if (field === 'order') { if (v !== null) target.order = Number(v); continue; }
        if (field === 'depth') { if (v !== null) target.depth = Number(v); continue; }
        if (field === 'position') { if (v !== null) target.position = wbPosNum(v); continue; }
        if (field === 'role') { if (v !== null) target.role = wbRoleNum(v); continue; }
        if (field === 'probability') { if (v !== null) target.probability = Number(v); continue; }
        if (field === 'groupWeight') { if (v !== null) target.groupWeight = Number(v); continue; }
        if (field === 'key' || field === 'keysecondary') {
            const arr = Array.isArray(v) ? v : String(v || '').split(/[,，]/).map(s => s.trim()).filter(Boolean);
            target[field] = arr;
            continue;
        }
        target[field] = v === null ? null : v;
    }
    return target;
}

export async function setEntry({ name, uid, keys, content, comment, order, position, depth, probability, constant, enabled, secondary_keys, role, meta, entry, force = false }) {
    const data = await loadBook(name);
    let target;
    let created = false;
    const explicitUid = uid !== undefined && uid !== null && String(uid).trim() !== '';
    if (explicitUid && data.entries[uid]) {
        target = data.entries[uid];
        if (isBindingEntry(target) && !force) {
            throw new Error(`uid=${uid} 是酒馆助手的脚本绑定条目（${BINDING_NAME}），改它等于改/毁脚本；确需改请传 force=true`);
        }
    } else if (explicitUid) {
        target = { uid: Number(uid) };
        data.entries[Number(uid)] = target;
        created = true;
    } else {
        const max = maxUidOf(data.entries);
        target = { uid: Math.max(max + 1, BINDING_UID + 1) };
        data.entries[target.uid] = target;
        created = true;
    }
    // 支持整条 TavernHelper 风格 entry（strategy/position/recursion/effect）
    if (entry && typeof entry === 'object') {
        const converted = fromTavernEntry({ ...entry, uid: target.uid }, target.displayIndex ?? 0);
        Object.assign(target, converted);
    }
    if (Array.isArray(keys)) target.key = keys;
    else if (typeof keys === 'string' && keys) target.key = keys.split(/[,，]/).map(s => s.trim()).filter(Boolean);
    if (secondary_keys !== undefined) target.keysecondary = Array.isArray(secondary_keys) ? secondary_keys : String(secondary_keys || '').split(/[,，]/).map(s => s.trim()).filter(Boolean);
    if (content !== undefined) target.content = content;
    if (comment !== undefined) target.comment = comment;
    if (order !== undefined) target.order = Number(order);
    if (position !== undefined) target.position = wbPosNum(position);
    if (depth !== undefined) target.depth = Number(depth);
    if (probability !== undefined) target.probability = Number(probability);
    if (constant !== undefined) target.constant = !!constant;
    if (enabled !== undefined) target.disable = !enabled;
    if (role !== undefined) target.role = wbRoleNum(role);
    if (meta) applyEntryMeta(target, meta);
    // 官方 40 字段补齐（保留 extra / 未知字段；selective 默认 true、role 默认 0）
    data.entries[target.uid] = normalizeWbEntry(target, target.uid);
    await c().saveWorldInfo(name, data, true);
    try { c().reloadWorldInfoEditor?.(name, true); } catch { /* ignore */ }
    return { ok: true, created, entry: entryFields(data.entries[target.uid]) };
}

export async function deleteEntry({ name, uid, force = false }) {
    if (uid === undefined || uid === null || uid === '') throw new Error('lb.deleteEntry 需要 uid');
    const data = await loadBook(name);
    if (!data.entries[uid]) return { ok: false, reason: `条目 ${uid} 不存在` };
    if (isBindingEntry(data.entries[uid]) && !force) {
        throw new Error(`uid=${uid} 是酒馆助手的脚本绑定条目（${BINDING_NAME}），删除会丢掉这本世界书上的全部脚本；确需删除请传 force=true`);
    }
    const removed = entryFields(data.entries[uid]);
    delete data.entries[uid];
    await c().saveWorldInfo(name, data, true);
    try { c().reloadWorldInfoEditor?.(name, true); } catch { /* ignore */ }
    return { ok: true, removed: { uid: removed.uid, comment: removed.comment, protected: removed.protected } };
}

export function bindChatBook({ name } = {}) {
    if (!name) throw new Error('需要世界书名字');
    if (!c().getWorldInfoNames?.().includes(name)) throw new Error(`世界书「${name}」不存在`);
    c().chatMetadata.world_info = name;
    c().saveMetadataDebounced?.();
    // 酒馆助手内存里也切一下，避免两套状态打架（没有 JSR 时静默跳过）
    thSoft('rebindChatWorldbook', [name]).catch(() => {});
    return { ok: true, chat_book: name, chat: c().chatId || '(未命名聊天)' };
}

/* ------------------------------ 批量 / 建书 ------------------------------ */

/** 新建世界书；已存在且有条目时不覆盖（避免误删用户旧书）。支持 ST 原始条目与 JSR 条目两种写法。 */
export async function createWorldbook(name, entries = []) {
    if (!name) throw new Error('需要世界书名字');
    const existing = await loadBook(name).catch(() => null);
    const existingCount = existing ? Object.values(existing.entries || {}).filter(e => !isBindingEntry(e)).length : 0;
    if (existing && existingCount) {
        return { ok: false, reason: `世界书「${name}」已存在且有 ${existingCount} 条，未覆盖`, name };
    }
    // 已有书（可能只有一条 JSR 绑定条目）时沿用原 entries，避免把脚本绑定冲掉
    const data = existing || { name, entries: {} };
    data.name = name;
    data.entries = data.entries || {};
    let nextUid = Math.max(maxUidOf(data.entries), BINDING_UID);
    for (const e of (Array.isArray(entries) ? entries : [])) {
        const norm = e && (e.strategy || e.position && typeof e.position === 'object')
            ? fromTavernEntry(e, ++nextUid)
            : normalizeWbEntry(e, ++nextUid);
        norm.uid = Number(norm.uid) > 0 ? Number(norm.uid) : nextUid;
        data.entries[norm.uid] = norm;
    }
    await c().saveWorldInfo(name, data, true);
    try { c().reloadWorldInfoEditor?.(name, true); } catch { /* ignore */ }
    return { ok: true, name, created: true, entries: Object.values(data.entries).filter(e => !isBindingEntry(e)).length };
}

/** 函数式更新世界书：updater(entriesArray) => 新数组。绑定条目永远不会交给 updater。 */
export async function updateWorldbookWith(name, updater) {
    const data = await loadBook(name);
    const bindingEntries = Object.fromEntries(Object.entries(data.entries).filter(([, e]) => isBindingEntry(e)));
    const normal = Object.values(data.entries).filter(e => !isBindingEntry(e)).map(e => normalizeWbEntry(e));
    const before = normal.map(e => ({ ...e }));
    const after = await updater(before);
    const list = Array.isArray(after) ? after : before;
    const out = { ...bindingEntries };
    list.forEach((e, i) => {
        const uid = e && e.uid != null ? Number(e.uid) : i;
        out[uid] = normalizeWbEntry(Object.assign({}, data.entries[uid] || {}, e, { uid }));
    });
    data.entries = out;
    await c().saveWorldInfo(name, data, true);
    try { c().reloadWorldInfoEditor?.(name, true); } catch { /* ignore */ }
    return { ok: true, name, entries: list.length, binding_preserved: Object.keys(bindingEntries).length };
}

/** 批量追加条目（uid 冲突时自动换新 uid，不覆盖已有条目；永远跳过绑定 uid）。 */
export async function createWorldbookEntries(name, entries = []) {
    const data = await loadBook(name);
    let maxUid = Math.max(maxUidOf(data.entries), BINDING_UID);
    let added = 0;
    for (const e of (Array.isArray(entries) ? entries : [])) {
        const norm = e && e.strategy ? fromTavernEntry(e, maxUid + 1) : normalizeWbEntry(e, maxUid + 1);
        let uid = Number(norm.uid) > 0 && Number(norm.uid) !== BINDING_UID ? Number(norm.uid) : ++maxUid;
        while (data.entries[uid] || uid === BINDING_UID) uid = ++maxUid;
        norm.uid = uid;
        data.entries[uid] = norm;
        maxUid = Math.max(maxUid, uid);
        added += 1;
    }
    await c().saveWorldInfo(name, data, true);
    try { c().reloadWorldInfoEditor?.(name, true); } catch { /* ignore */ }
    return { ok: true, name, added, total: Object.values(data.entries).filter(e => !isBindingEntry(e)).length };
}

/** 批量删除：predicate 函数（收到归一后条目）或 uid 数组。绑定条目默认受保护。 */
export async function deleteWorldbookEntries(name, predicateOrUids, { force = false } = {}) {
    const data = await loadBook(name);
    const isFn = typeof predicateOrUids === 'function';
    const uids = new Set((Array.isArray(predicateOrUids) ? predicateOrUids : []).map(String));
    const removed = [];
    const skipped = [];
    for (const e of Object.values(data.entries)) {
        if (isBindingEntry(e) && !force) { skipped.push({ uid: e.uid, comment: e.comment, reason: 'JSR 脚本绑定条目' }); continue; }
        const hit = isFn ? predicateOrUids(normalizeWbEntry(e)) : uids.has(String(e.uid));
        if (hit) {
            removed.push({ uid: e.uid, comment: e.comment });
            delete data.entries[e.uid];
        }
    }
    await c().saveWorldInfo(name, data, true);
    try { c().reloadWorldInfoEditor?.(name, true); } catch { /* ignore */ }
    return { ok: true, name, removed: removed.length, items: removed, skipped_protected: skipped.length ? skipped : undefined };
}

/** 世界书导出 / 导入（JSON 文本，两种 schema 都吃） */
export async function exportWorldbookEntity(name) {
    const data = await loadBook(name);
    const entries = Object.values(data.entries).map(e => entryFields(e));
    return { ok: true, name, entries, binding: bindingMeta(data) };
}

export async function importWorldbookEntity({ name, json, mode = 'append' } = {}) {
    if (!name) throw new Error('需要世界书名字');
    let parsed = json;
    if (typeof json === 'string') {
        try { parsed = JSON.parse(json); } catch (e) { throw new Error(`不是合法 JSON：${e.message}`); }
    }
    const list = Array.isArray(parsed) ? parsed : (parsed && Array.isArray(parsed.entries) ? parsed.entries : null);
    if (!list) throw new Error('导入内容要是条目数组，或 {entries:[...]}');
    if (mode === 'replace') {
        const ok = await createWorldbook(name, list);
        if (ok.created) return { ...ok, replaced: true };
        return updateWorldbookWith(name, () => list.map((e, i) => ({ ...e, uid: i + 1 })));
    }
    return createWorldbookEntries(name, list);
}

/* ------------------------------ Prompt 注入 ------------------------------ */

export const POSITIONS = { in_prompt: 0, in_chat: 1, before_prompt: 2 };
export const ROLES = { system: 0, user: 1, assistant: 2 };

/**
 * 注入提示词。注意：ST 的 extension_prompts 是 **运行时** 状态，刷新页面即失效。
 * 要「永久」的注入，请写进世界书（constant 条目）或用酒馆助手脚本。
 */
export function setInject({ key = 'st-agent', text = '', position = 'in_chat', depth = 4, role = 'system', scan = false }) {
    const pos = POSITIONS[position];
    if (pos === undefined) throw new Error(`position 只能是 in_prompt / in_chat / before_prompt`);
    const r = ROLES[role];
    if (r === undefined) throw new Error(`role 只能是 system / user / assistant`);
    c().setExtensionPrompt(key, String(text), pos, Number(depth) || 0, !!scan, r);
    return { ok: true, key, position, depth: Number(depth) || 0, role, chars: String(text).length, persistent: false };
}

export function clearInject({ key = 'st-agent' } = {}) {
    const prompts = c().extensionPrompts;
    if (!prompts) return { ok: false, reason: '当前版本没有 extensionPrompts' };
    if (!(key in prompts)) return { ok: false, reason: `没有 key=${key} 的注入` };
    delete prompts[key];
    return { ok: true, cleared: key };
}

export function listInject() {
    const prompts = c().extensionPrompts || {};
    return {
        count: Object.keys(prompts).length,
        persistent: false,
        prompts: Object.entries(prompts).map(([k, v]) => ({
            key: k,
            position: v.position,
            depth: v.depth,
            role: v.role,
            scan: v.scan,
            chars: (v.value || '').length,
            preview: (v.value || '').slice(0, 80),
        })),
    };
}

/* ------------------------------ 正则 ------------------------------ */