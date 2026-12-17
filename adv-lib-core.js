import { entryFields, loadBook, getEntries, setEntry, deleteEntry, bindChatBook, POSITIONS, ROLES, setInject, clearInject, listInject } from './adv-lib-world.js';
import { allRegexes, buildRegExp, testRegex, setRegexEnabled, loadPreset, listPresets, setPersona, helper, helperInfo, listScripts, setScript, scriptMod, getScriptModule } from './adv-lib-ext.js';
import { branchChatAt, renameChatTo, attachedTriggers, triggerList, detachTrigger, attachTrigger, addTrigger, removeTrigger, listTriggers, personaAvatar, listPersonas, setPersonaDesc, switchPersona, listGroups, activateGroup, countTokens, expandMacros, genInfo, stopGen, setGlobalBook, qrApi, persistQuickReplies, qrSets, qrList, qrCreateSet, qrAdd, qrDelete, qrRun, searchAllChats, genRaw, SAMPLER_KEYS, samplerStore, samplerGet, samplerSet } from './adv-lib-aux.js';

/**
 * 进阶工具层：变量（MVU）、楼层消息、世界书条目、Prompt 注入、正则试跑、预设/人格。
 * 全部走酒馆内部的 getContext() 接口，改动立刻同步到酒馆内存缓存。
 * 若检测到「酒馆助手」(JS-Slash-Runner) 的 window.TavernHelper，额外放开脚本树读写。
 */
import { getContext } from '../../../extensions.js';
import { thApi, thSoft } from './adv-lib-compat.js';

export const c = () => getContext();

/* ------------------------------ 基础 ------------------------------ */

export function participants() {
    try {
        const map = c().characters ?? [];
        const ch = map[c().characterId];
        return { user: c().name1 || 'User', char: ch?.name || c().name2 || 'Character' };
    } catch {
        return { user: 'User', char: 'Character' };
    }
}

export function indexOfId(id) {
    const n = c().chat?.length ?? 0;
    if (id === 'latest' || id === undefined) return n - 1;
    const i = Number(id);
    if (!Number.isInteger(i)) throw new Error(`楼层号不合法：${id}`);
    const real = i < 0 ? n + i : i;
    if (real < 0 || real >= n) throw new Error(`楼层 ${id} 超出范围，共 ${n} 层`);
    return real;
}

export function roleOf(m) {
    if (m?.extra?.type === 'narrator') return 'system';
    return m?.is_user ? 'user' : 'assistant';
}

export function msgVars(m) {
    if (!m.variables) m.variables = [{}];
    const idx = m.swipe_id ?? 0;
    if (!m.variables[idx]) m.variables[idx] = {};
    return m.variables[idx];
}

export function parseValue(v) {
    if (v === null || v === undefined) return v;
    if (typeof v !== 'string') return v;
    try { return JSON.parse(v); } catch { return v; }
}

export function stringifyValue(v) {
    if (v === null || v === undefined) return '';
    if (typeof v === 'string') return v;
    return JSON.stringify(v);
}

export async function persistChat() {
    try { await c().saveChat?.(); } catch { /* ignore */ }
}

export function refreshMessage(id) {
    try { c().updateMessageBlock?.(id, c().chat[id]); } catch { /* ignore */ }
}

/* ------------------------------ 变量 ------------------------------ */

export function varStore(scope, messageId) {
    const scopeName = scope || 'chat';
    if (scopeName === 'chat') {
        if (!c().chatMetadata.variables) c().chatMetadata.variables = {};
        return { store: c().chatMetadata.variables, save: () => c().saveMetadataDebounced?.() };
    }
    if (scopeName === 'global') {
        const s = c().extensionSettings;
        if (!s.variables) s.variables = { global: {} };
        if (!s.variables.global) s.variables.global = {};
        return { store: s.variables.global, save: () => c().saveSettingsDebounced?.() };
    }
    if (scopeName === 'message') {
        const i = indexOfId(messageId ?? 'latest');
        const m = c().chat[i];
        if (!m) throw new Error(`楼层 ${messageId} 不存在`);
        return { store: msgVars(m), save: () => persistChat(), message: m, index: i };
    }
    if (scopeName === 'character') {
        const ch = c().characters?.[c().characterId];
        if (!ch) throw new Error('当前没有角色卡');
        ch.data = ch.data || {};
        ch.data.extensions = ch.data.extensions || {};
        if (!ch.data.extensions.variables) ch.data.extensions.variables = {};
        return { store: ch.data.extensions.variables, save: () => c().saveSettingsDebounced?.() };
    }
    throw new Error(`未知变量作用域：${scope}（可用 chat / message / global / character）`);
}

export function readVar(scope, key, messageId) {
    const { store } = varStore(scope, messageId);
    if (key === undefined || key === null || key === '') return Object.fromEntries(Object.entries(store).map(([k, v]) => [k, parseValue(v)]));
    if (!(key in store)) return null;
    return parseValue(store[key]);
}

export function writeVar(scope, key, value, messageId) {
    if (!key) throw new Error('var.set 需要 key');
    const s = varStore(scope, messageId);
    s.store[key] = stringifyValue(value);
    s.save();
    return { ok: true, scope: scope || 'chat', key, value: parseValue(s.store[key]), ...(s.index !== undefined ? { message_id: s.index } : {}) };
}

export function deleteVar(scope, key, messageId) {
    const s = varStore(scope, messageId);
    if (!(key in s.store)) return { ok: false, reason: `变量 ${key} 不存在` };
    delete s.store[key];
    s.save();
    return { ok: true, scope: scope || 'chat', deleted: key };
}

/* ------------------------------ 楼层消息 ------------------------------ */

export function describeMessage(id) {
    const m = c().chat[id];
    if (!m) return null;
    const swipeCount = Array.isArray(m.swipes) ? m.swipes.length : 0;
    return {
        id,
        role: roleOf(m),
        name: m.name,
        hidden: !!m.is_system,
        swipes: swipeCount,
        swipe_id: m.swipe_id ?? 0,
        chars: (m.mes || '').length,
        text: (m.mes || '').slice(0, 1200),
        variables: Object.keys(m.variables?.[m.swipe_id ?? 0] ?? {}),
    };
}

function rangeString(from, to, total) {
    const start = from === undefined || from === null || from === '' ? 0 : Math.max(0, indexOfId(from));
    const end = to === undefined || to === null || to === '' ? Math.max(0, total - 1) : Math.min(total - 1, indexOfId(to));
    return { start, end, str: `${start}-${end}` };
}

/**
 * 读楼层。有酒馆助手时走 getChatMessages（会带出 swipe 数组、当前 swipe 的 data/extra，
 * 并且与 JSR 的 role / hide_state 口径完全一致），没有就退回直接读 chat 数组。
 */
export async function getMessages({ from, to, role, hide, includeSwipes = false } = {}) {
    const total = c().chat?.length ?? 0;
    if (!total) return { total: 0, messages: [] };
    const { start, end, str } = rangeString(from, to, total);
    const hideState = hide === 'hidden' ? 'hidden' : hide === 'visible' ? 'unhidden' : 'all';
    if (thApi()?.getChatMessages) {
        const list = await thSoft('getChatMessages', [str, { role: role || 'all', hide_state: hideState, include_swipes: !!includeSwipes }]);
        if (Array.isArray(list)) {
            const messages = list.map(m => ({
                id: m.message_id,
                role: m.role,
                name: m.name,
                hidden: !!m.is_hidden,
                swipes: Array.isArray(m.swipes) ? m.swipes.length : 1,
                swipe_id: m.swipe_id ?? 0,
                chars: String(m.message ?? '').length,
                text: String(m.message ?? '').slice(0, 1200),
                variables: Object.keys(m.data || {}),
                ...(includeSwipes ? { all_swipes: m.swipes } : {}),
            }));
            return { total, range: [start, end], count: messages.length, channel: 'tavern_helper', messages };
        }
    }
    const out = [];
    for (let i = start; i <= end; i++) {
        const d = describeMessage(i);
        if (!d) continue;
        if (role && role !== 'all' && d.role !== role) continue;
        if (hide === 'hidden' && !d.hidden) continue;
        if (hide === 'visible' && d.hidden) continue;
        out.push(d);
    }
    return { total, range: [start, end], count: out.length, channel: 'st-chat', messages: out };
}

/** 改一条楼层（text / name / role / hidden / data / extra），优先 TH（会触发 MESSAGE_EDITED 等事件） */
export async function setMessage({ id, text, name, role, hidden, data, extra } = {}) {
    const i = indexOfId(id);
    const m = c().chat[i];
    if (!m) throw new Error(`楼层 ${id} 不存在`);
    if (thApi()?.setChatMessages) {
        const patch = { message_id: i };
        if (typeof text === 'string') patch.message = text;
        if (name) patch.name = name;
        if (role) patch.role = role;
        if (typeof hidden === 'boolean') patch.is_hidden = hidden;
        if (data && typeof data === 'object') patch.data = data;
        if (extra && typeof extra === 'object') patch.extra = extra;
        const ok = await thSoft('setChatMessages', [[patch], { refresh: 'affected' }]);
        if (ok !== null) return { ...describeMessage(i), channel: 'tavern_helper' };
    }
    if (typeof text === 'string') {
        m.mes = text;
        if (Array.isArray(m.swipes)) m.swipes[m.swipe_id ?? 0] = text;
    }
    if (name) m.name = name;
    if (role) {
        if (role === 'system') { m.extra = m.extra || {}; m.extra.type = 'narrator'; }
        else {
            m.is_user = role === 'user';
            if (m.extra?.type === 'narrator') delete m.extra.type;
        }
    }
    if (typeof hidden === 'boolean') m.is_system = hidden;
    if (data && typeof data === 'object') {
        if (!Array.isArray(m.variables)) m.variables = [{}];
        m.variables[m.swipe_id ?? 0] = data;
    }
    if (extra && typeof extra === 'object') {
        m.extra = extra;
        if (!Array.isArray(m.swipe_info)) m.swipe_info = [];
        m.swipe_info[m.swipe_id ?? 0] = extra;
    }
    persistChat();
    refreshMessage(i);
    return { ...describeMessage(i), channel: 'st-chat' };
}

/** 批量改楼层：一次 setChatMessages，刷新一次（大量改楼时比逐条快一个数量级） */
export async function setMessages({ items = [], refresh = 'affected' } = {}) {
    const list = (Array.isArray(items) ? items : []).map(x => ({ ...x, message_id: indexOfId(x.id ?? x.message_id) }));
    if (!list.length) return { ok: true, updated: 0 };
    if (thApi()?.setChatMessages) {
        const ok = await thSoft('setChatMessages', [list, { refresh }]);
        if (ok !== null) return { ok: true, updated: list.length, channel: 'tavern_helper', refresh };
    }
    for (const item of list) {
        const m = c().chat[item.message_id];
        if (!m) continue;
        if (typeof item.message === 'string') { m.mes = item.message; if (Array.isArray(m.swipes)) m.swipes[m.swipe_id ?? 0] = item.message; }
        if (item.name) m.name = item.name;
        if (item.role) { m.is_user = item.role === 'user'; if (item.role === 'system') { m.extra = m.extra || {}; m.extra.type = 'narrator'; } }
        if (typeof item.is_hidden === 'boolean') m.is_system = item.is_hidden;
    }
    persistChat();
    try { c().printMessages?.(); } catch { /* ignore */ }
    return { ok: true, updated: list.length, channel: 'st-chat', refresh };
}

export async function createMessage({ role = 'user', text = '', name, hidden = false, at, data, extra } = {}) {
    const total = c().chat?.length ?? 0;
    let insertBefore = total;
    if (at !== undefined && at !== null && at !== '') {
        insertBefore = at === 'end' ? total : Math.max(0, Math.min(total, Number(at)));
    }
    if (thApi()?.createChatMessages) {
        const payload = { role, message: String(text ?? ''), ...(name ? { name } : {}), ...(hidden ? { is_hidden: true } : {}) };
        if (data && typeof data === 'object') payload.data = data;
        if (extra && typeof extra === 'object') payload.extra = extra;
        const ok = await thSoft('createChatMessages', [[payload], { insert_at: insertBefore, refresh: 'affected' }]);
        if (ok !== null) return { ok: true, inserted_at: insertBefore, total: c().chat.length, channel: 'tavern_helper', message: describeMessage(insertBefore) };
    }
    const p = participants();
    const message = {
        name: name || (role === 'user' ? p.user : role === 'system' ? 'system' : p.char),
        is_user: role === 'user',
        is_system: !!hidden,
        mes: String(text ?? ''),
        ...(role === 'system' ? { extra: { type: 'narrator' } } : {}),
        ...(data ? { variables: [data] } : {}),
        ...(extra ? { extra } : {}),
    };
    c().chat.splice(insertBefore, 0, message);
    if (insertBefore === total && typeof c().addOneMessage === 'function') {
        try { c().addOneMessage(message, { scroll: true }); } catch { /* ignore */ }
    } else {
        persistChat();
        try { c().printMessages?.(); } catch { /* ignore */ }
    }
    return { ok: true, inserted_at: insertBefore, total: c().chat.length, channel: 'st-chat', message: describeMessage(insertBefore) };
}

/** 删楼层：优先 TH deleteChatMessages（结构变更安全 + 事件）；退回官方 deleteMessage，最后才 splice */
export async function deleteMessages({ id, ids, count = 1 } = {}) {
    const total = c().chat?.length ?? 0;
    let targets = [];
    if (Array.isArray(ids) && ids.length) targets = ids.map(x => indexOfId(x));
    else targets = Array.from({ length: Math.max(1, Number(count) || 1) }, (_, k) => indexOfId(id) + k)
        .filter(i => i >= 0 && i < total);
    targets = [...new Set(targets)].sort((a, b) => b - a);
    if (!targets.length) return { ok: false, reason: '没有可删的楼层' };
    const removed = targets.map(i => ({ id: i, text: (c().chat[i]?.mes || '').slice(0, 100) })).reverse();
    if (thApi()?.deleteChatMessages) {
        const ok = await thSoft('deleteChatMessages', [targets.slice().sort((a, b) => a - b), { refresh: 'affected' }]);
        if (ok !== null) return { ok: true, removed, total: c().chat.length, channel: 'tavern_helper' };
    }
    if (typeof c().deleteMessage === 'function') {
        try {
            for (const i of targets) await c().deleteMessage(i);
            return { ok: true, removed, total: c().chat.length, channel: 'st-deleteMessage' };
        } catch { /* 落到 splice */ }
    }
    for (const i of targets) c().chat.splice(i, 1);
    persistChat();
    try { c().printMessages?.(); } catch { /* ignore */ }
    return { ok: true, removed, total: c().chat.length, channel: 'st-chat' };
}

export async function swipeMessage({ id, dir = 'right', index } = {}) {
    const i = indexOfId(id);
    const sw = c().swipe;
    if (!sw) throw new Error('当前酒馆版本不支持 swipe 接口');
    if (index !== undefined) await sw.to(index);
    else if (dir === 'left') await sw.left();
    else await sw.right();
    return describeMessage(i);
}

/* ------------------------------ 世界书条目 ------------------------------ */
