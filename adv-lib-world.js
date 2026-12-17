import { getContext } from '../../../extensions.js';
import { c, participants, indexOfId, roleOf, msgVars, parseValue, stringifyValue, persistChat, refreshMessage, varStore, readVar, writeVar, deleteVar, describeMessage, getMessages, setMessage, createMessage, deleteMessages, swipeMessage } from './adv-lib-core.js';
import { allRegexes, buildRegExp, testRegex, setRegexEnabled, loadPreset, listPresets, setPersona, helper, helperInfo, listScripts, setScript, scriptMod, getScriptModule } from './adv-lib-ext.js';
import { branchChatAt, renameChatTo, attachedTriggers, triggerList, detachTrigger, attachTrigger, addTrigger, removeTrigger, listTriggers, personaAvatar, listPersonas, setPersonaDesc, switchPersona, listGroups, activateGroup, countTokens, expandMacros, genInfo, stopGen, setGlobalBook, qrApi, persistQuickReplies, qrSets, qrList, qrCreateSet, qrAdd, qrDelete, qrRun, searchAllChats, genRaw, SAMPLER_KEYS, samplerStore, samplerGet, samplerSet } from './adv-lib-aux.js';
import { wbToStEntry, wbPosNum, wbRoleNum } from './adv-lib-spec-pure.js';

export function entryFields(e) {
    return {
        uid: e.uid,
        keys: e.key,
        secondary_keys: e.keysecondary,
        content: e.content,
        comment: e.comment,
        order: e.order,
        position: e.position,
        depth: e.depth,
        probability: e.probability,
        useProbability: e.useProbability,
        constant: e.constant,
        selective: e.selective,
        enabled: !e.disable,
        role: e.role,
        selectiveLogic: e.selectiveLogic,
        preventRecursion: e.preventRecursion,
        excludeRecursion: e.excludeRecursion,
        delayUntilRecursion: e.delayUntilRecursion,
        group: e.group,
        groupOverride: e.groupOverride,
        groupWeight: e.groupWeight,
        scanDepth: e.scanDepth,
        caseSensitive: e.caseSensitive,
        matchWholeWords: e.matchWholeWords,
        vectorized: e.vectorized,
        extensions: e.extensions,
        extra: e.extra,
    };
}

export async function loadBook(name) {
    if (!name) throw new Error('需要世界书名字（先用 world.list 查）');
    const data = await c().loadWorldInfo(name);
    if (!data) throw new Error(`世界书「${name}」不存在或为空`);
    data.entries = data.entries || {};
    return data;
}

export async function getEntries({ name, uid, keyword, limit = 50 } = {}) {
    const data = await loadBook(name);
    let list = Object.values(data.entries).map(entryFields);
    if (uid !== undefined && uid !== null && uid !== '') {
        const found = list.find(e => String(e.uid) === String(uid));
        return found ? { count: 1, entries: [found] } : { count: 0, entries: [] };
    }
    if (keyword) {
        const k = String(keyword).toLowerCase();
        list = list.filter(e => [e.comment, e.content, ...(e.keys || [])].join(' ').toLowerCase().includes(k));
    }
    return { names: data.name === undefined ? name : name, count: list.length, entries: list.slice(0, Number(limit) || 50) };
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
        if (st.type) target.constant = st.type === 'constant';
        if (Array.isArray(st.keys)) target.key = st.keys.filter(k => typeof k === 'string' && k);
        const sec = Array.isArray(st.keys_secondary) ? st.keys_secondary
            : (st.keys_secondary && Array.isArray(st.keys_secondary.keys) ? st.keys_secondary.keys : null);
        if (sec) target.keysecondary = sec.filter(k => typeof k === 'string' && k);
    }
    if (meta.recursion && typeof meta.recursion === 'object') {
        const rc = meta.recursion;
        if (rc.prevent_outgoing !== undefined) target.excludeRecursion = !!rc.prevent_outgoing;
        if (rc.prevent_incoming !== undefined) target.preventRecursion = !!rc.prevent_incoming;
        if (rc.delay_until !== undefined) target.delayUntilRecursion = Number(rc.delay_until) || 0;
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

export async function setEntry({ name, uid, keys, content, comment, order, position, depth, probability, constant, enabled, secondary_keys, role, meta }) {
    const data = await loadBook(name);
    let target;
    if (uid !== undefined && uid !== null && uid !== '' && data.entries[uid]) {
        target = data.entries[uid];
    } else if (uid !== undefined && uid !== null && uid !== '' && String(uid).trim() !== '') {
        // 允许显式指定不存在的 uid 来新建
        target = { uid: Number(uid) };
        data.entries[Number(uid)] = target;
    } else {
        const max = Object.values(data.entries).reduce((n, e) => Math.max(n, Number(e.uid) || 0), 0);
        target = { uid: max + 1 };
        data.entries[target.uid] = target;
    }
    if (Array.isArray(keys)) target.key = keys;
    else if (typeof keys === 'string' && keys) target.key = keys.split(/[,，]/).map(s => s.trim()).filter(Boolean);
    if (secondary_keys !== undefined) target.keysecondary = Array.isArray(secondary_keys) ? secondary_keys : String(secondary_keys || '').split(/[,，]/).map(s => s.trim()).filter(Boolean);
    if (content !== undefined) target.content = content;
    if (comment !== undefined) target.comment = comment;
    if (order !== undefined) target.order = Number(order);
    if (position !== undefined) target.position = Number(position);
    if (depth !== undefined) target.depth = Number(depth);
    if (probability !== undefined) target.probability = Number(probability);
    if (constant !== undefined) target.constant = !!constant;
    if (enabled !== undefined) target.disable = !enabled;
    if (role !== undefined) target.role = Number(role);
    if (meta) applyEntryMeta(target, meta);
    // 补齐酒馆要求的默认字段，避免新条目在 UI 里显示异常
    if (target.key === undefined) target.key = [];
    if (target.keysecondary === undefined) target.keysecondary = [];
    if (target.content === undefined) target.content = '';
    if (target.comment === undefined) target.comment = '';
    if (target.order === undefined) target.order = 100;
    if (target.position === undefined) target.position = 0;
    if (target.disable === undefined) target.disable = false;
    if (target.constant === undefined) target.constant = false;
    if (target.selective === undefined) target.selective = null;
    if (target.additive === undefined) target.additive = 100;
    if (target.selectiveLogic === undefined) target.selectiveLogic = 0;
    if (target.useProbability === undefined) target.useProbability = true;
    if (target.probability === undefined) target.probability = 100;
    if (target.depth === undefined) target.depth = target.constant ? 4 : 4;
    if (target.group === undefined) target.group = '';
    if (target.groupOverride === undefined) target.groupOverride = false;
    if (target.groupWeight === undefined) target.groupWeight = 100;
    if (target.scanDepth === undefined) target.scanDepth = null;
    if (target.caseSensitive === undefined) target.caseSensitive = null;
    if (target.matchWholeWords === undefined) target.matchWholeWords = null;
    if (target.role === undefined) target.role = null;
    if (target.vectorized === undefined) target.vectorized = false;
    if (target.vectorIndex === undefined) target.vectorIndex = null;
    if (target.index === undefined) target.index = null;
    await c().saveWorldInfo(name, data, true);
    try { c().reloadWorldInfoEditor?.(name, true); } catch { /* ignore */ }
    return entryFields(target);
}

export async function deleteEntry({ name, uid }) {
    if (uid === undefined || uid === null || uid === '') throw new Error('lb.deleteEntry 需要 uid');
    const data = await loadBook(name);
    if (!data.entries[uid]) return { ok: false, reason: `条目 ${uid} 不存在` };
    const removed = entryFields(data.entries[uid]);
    delete data.entries[uid];
    await c().saveWorldInfo(name, data, true);
    try { c().reloadWorldInfoEditor?.(name, true); } catch { /* ignore */ }
    return { ok: true, removed: { uid: removed.uid, comment: removed.comment } };
}

export function bindChatBook({ name } = {}) {
    if (!name) throw new Error('需要世界书名字');
    if (!c().getWorldInfoNames?.().includes(name)) throw new Error(`世界书「${name}」不存在`);
    c().chatMetadata.world_info = name;
    c().saveMetadataDebounced?.();
    return { ok: true, chat_book: name, chat: c().chatId || '(未命名聊天)' };
}

/* ------------------------------ 批量 / 建书（v1.45 照抄写卡器 compat） ------------------------------ */

/** 新建世界书；已存在且有条目时不覆盖（照抄 createWorldbook，避免误删用户旧书）。 */
export async function createWorldbook(name, entries = []) {
    if (!name) throw new Error('需要世界书名字');
    const existing = await loadBook(name).catch(() => null);
    if (existing && existing.entries && Object.keys(existing.entries).length) {
        return { ok: false, reason: `世界书「${name}」已存在且有 ${Object.keys(existing.entries).length} 条，未覆盖`, name };
    }
    const data = { name, entries: {} };
    (Array.isArray(entries) ? entries : []).forEach((e, i) => {
        const norm = wbToStEntry(e, i);
        data.entries[norm.uid] = norm;
    });
    await c().saveWorldInfo(name, data, true);
    return { ok: true, name, created: true, entries: Object.keys(data.entries).length };
}

/** 函数式更新世界书：updater(entriesArray) => 新数组（照抄 updateWorldbookWith）。 */
export async function updateWorldbookWith(name, updater) {
    const data = await loadBook(name);
    const before = Object.values(data.entries).map(e => Object.assign({ uid: Number(e.uid) }, e));
    const after = await updater(before);
    const list = Array.isArray(after) ? after : before;
    const out = {};
    list.forEach((e, i) => {
        const uid = e && e.uid != null ? Number(e.uid) : i;
        out[uid] = Object.assign({}, data.entries[uid] || {}, e, { uid });
    });
    data.entries = out;
    await c().saveWorldInfo(name, data, true);
    return { ok: true, name, entries: Object.keys(out).length };
}

/** 批量追加条目（uid 冲突时自动换新 uid，不覆盖已有条目）。 */
export async function createWorldbookEntries(name, entries = []) {
    const data = await loadBook(name);
    const old = Object.values(data.entries);
    let maxUid = old.reduce((n, e) => Math.max(n, Number(e.uid) || 0), 0);
    let added = 0;
    for (const e of (Array.isArray(entries) ? entries : [])) {
        const norm = wbToStEntry(e, ++maxUid);
        if (data.entries[norm.uid]) norm.uid = ++maxUid;
        data.entries[norm.uid] = norm;
        added += 1;
    }
    await c().saveWorldInfo(name, data, true);
    return { ok: true, name, added, total: Object.keys(data.entries).length };
}

/** 批量删除：predicate 函数（收到归一后条目）或 uid 数组。 */
export async function deleteWorldbookEntries(name, predicateOrUids) {
    const data = await loadBook(name);
    const isFn = typeof predicateOrUids === 'function';
    const uids = new Set((Array.isArray(predicateOrUids) ? predicateOrUids : []).map(String));
    const removed = [];
    for (const e of Object.values(data.entries)) {
        const hit = isFn ? predicateOrUids(e) : uids.has(String(e.uid));
        if (hit) {
            removed.push({ uid: e.uid, comment: e.comment });
            delete data.entries[e.uid];
        }
    }
    await c().saveWorldInfo(name, data, true);
    return { ok: true, name, removed: removed.length, items: removed };
}

/* ------------------------------ Prompt 注入 ------------------------------ */

export const POSITIONS = { in_prompt: 0, in_chat: 1, before_prompt: 2 };
export const ROLES = { system: 0, user: 1, assistant: 2 };

export function setInject({ key = 'st-agent', text = '', position = 'in_chat', depth = 4, role = 'system', scan = false }) {
    const pos = POSITIONS[position];
    if (pos === undefined) throw new Error(`position 只能是 in_prompt / in_chat / before_prompt`);
    const r = ROLES[role];
    if (r === undefined) throw new Error(`role 只能是 system / user / assistant`);
    c().setExtensionPrompt(key, String(text), pos, Number(depth) || 0, !!scan, r);
    return { ok: true, key, position, depth: Number(depth) || 0, role, chars: String(text).length };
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
