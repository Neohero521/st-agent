/**
 * 酒馆助手脚本树的运行时读写层（对齐 JS-Slash-Runner 4.13.1）。
 *
 * 4.13 的脚本有 **四个作用域**，数据位置完全不同：
 *   global    → extension_settings.tavern_helper.script.scripts
 *   character → 角色卡 data.extensions.tavern_helper.scripts（当前卡可用 TH 的 script store）
 *   preset    → 预设 extensions.tavern_helper.scripts（当前预设可用 TH 的 script store）
 *   worldbook → 世界书里 uid=1000001 的「酒馆助手绑定数据（勿删）」条目 extra.tavern_helper.scripts
 *
 * 还有四个「总闸」，不开闸脚本写进去也不会执行：
 *   script.enabled.global / .characters[]（头像）/ .presets[]（预设名）/ .worldbooks[]（书名）
 *
 * 旧实现只认识 global/character，且按 name 平铺改写、每次覆盖 button/data/info，
 * 写别的卡只改磁盘不通知 JSR（下一次 JSR 保存会把改动盖回去）。这里统一收口。
 */
import { getContext } from '../../../extensions.js';
import { thApi, thCall, thSoft } from './adv-lib-compat.js';
import {
    normTrees, normScript, findScript, upsertScript, removeScript, moveScript, duplicateScript,
    describeTree, countTree, parseScriptImport, exportScripts, ensureFolderPath, parsePath,
} from './adv-lib-script-pure.js';
import { bindingScriptsFromBook, applyBindingToEntries, isBindingEntry } from './adv-lib-wb-pure.js';
import { writeCardExtensions } from './adv-lib-card.js';

const c = () => getContext();
export const SCOPES = ['global', 'character', 'preset', 'worldbook'];

/* ------------------------------ 作用域解析 ------------------------------ */

export function cardOf(ref) {
    const ctx = c();
    const list = Array.isArray(ctx.characters) ? ctx.characters : [];
    const key = String(ref ?? '').trim();
    if (key) {
        const hit = list.find(x => x && (x.avatar === key || x.name === key));
        if (hit) return hit;
        // ctx.characterId 是索引；调用方经常把它当 avatar 传进来
        if (/^\d+$/.test(key) && list[Number(key)]) return list[Number(key)];
        return null;
    }
    const idx = Number(ctx.characterId);
    if (Number.isInteger(idx) && list[idx]) return list[idx];
    return null;
}

function globalScriptSettings({ create = true } = {}) {
    const ctx = c();
    if (!ctx.extensionSettings) {
        if (!create) return null;
        throw new Error('当前上下文没有 extensionSettings');
    }
    let root = ctx.extensionSettings.tavern_helper;
    if (!root || typeof root !== 'object') {
        if (!create) return null;
        root = ctx.extensionSettings.tavern_helper = {};
    }
    let script = root.script;
    if (!script || typeof script !== 'object') {
        if (!create) return null;
        script = root.script = {};
    }
    if (!script.enabled || typeof script.enabled !== 'object') script.enabled = {};
    const en = script.enabled;
    if (typeof en.global !== 'boolean') en.global = true;
    for (const k of ['presets', 'characters', 'worldbooks']) {
        if (!Array.isArray(en[k])) en[k] = [];
    }
    if (!Array.isArray(script.scripts)) script.scripts = [];
    return script;
}

function characterRoot(card, { create = true } = {}) {
    if (!card) return null;
    card.data = card.data || {};
    if (!card.data.extensions) {
        if (!create) return null;
        card.data.extensions = {};
    }
    let root = card.data.extensions.tavern_helper;
    if (!root || typeof root !== 'object' || Array.isArray(root)) {
        if (!create) return null;
        root = card.data.extensions.tavern_helper = {};
    }
    if (!Array.isArray(root.scripts)) root.scripts = [];
    if (!root.variables || typeof root.variables !== 'object') root.variables = {};
    return root;
}

function presetObject(name) {
    const ctx = c();
    const target = name && name !== 'in_use' ? name : null;
    try {
        const pm = ctx.getPresetManager?.('openai');
        const list = pm?.getPresetList?.() || {};
        const names = list.preset_names || {};
        if (target) {
            const idx = typeof names === 'object' ? names[target] : (Array.isArray(names) ? names.indexOf(target) : -1);
            if (idx === undefined || idx === null || idx < 0) return null;
            return { preset: list.presets?.[idx], name: target, manager: pm, index: idx };
        }
        return { preset: ctx.chatCompletionSettings || null, name: pm?.getSelectedPresetName?.() || 'in_use', manager: pm, index: -1 };
    } catch {
        return null;
    }
}

function presetScriptsRaw(name) {
    const p = presetObject(name);
    const ext = p && p.preset && p.preset.extensions;
    const root = ext && ext.tavern_helper;
    if (!root) return [];
    const list = Array.isArray(root) ? root : root.scripts;
    return Array.isArray(list) ? list : [];
}

/* 世界书：JSR 把脚本挂在绑定条目里 */
export async function worldbookScripts(name) {
    const data = await c().loadWorldInfo(name);
    if (!data) throw new Error(`世界书「${name}」不存在`);
    return normTrees(bindingScriptsFromBook(data));
}

async function writeWorldbookScripts(name, trees) {
    const data = await c().loadWorldInfo(name);
    if (!data) throw new Error(`世界书「${name}」不存在`);
    data.entries = applyBindingToEntries(data.entries || {}, normTrees(trees));
    await c().saveWorldInfo(name, data, true);
    try { c().reloadWorldInfoEditor?.(name, true); } catch { /* ignore */ }
    return { name, entries: Object.keys(data.entries).length };
}

/* ------------------------------ 读 ------------------------------ */

/**
 * 读某个作用域的脚本树。
 * @param {{scope?:string, character?:string, preset?:string, worldbook?:string}} opts
 */
export async function readScripts({ scope = 'global', character, preset, worldbook } = {}) {
    const s = String(scope || 'global');
    if (s === 'global') {
        const viaTh = await thSoft('getScriptTrees', [{ type: 'global' }]);
        return normTrees(viaTh ?? globalScriptSettings({ create: false })?.scripts ?? []);
    }
    if (s === 'character') {
        const card = cardOf(character);
        if (!card) throw new Error(`找不到角色卡：${character || '(当前)'}`);
        const isCurrent = String(card.avatar) === String(c().characters?.[c().characterId]?.avatar || '');
        if (isCurrent) {
            const viaTh = await thSoft('getScriptTrees', [{ type: 'character' }]);
            if (viaTh) return normTrees(viaTh);
        }
        return normTrees(characterRoot(card, { create: false })?.scripts ?? []);
    }
    if (s === 'preset') {
        const isCurrent = !preset || preset === 'in_use' || preset === (presetObject()?.name ?? '');
        if (isCurrent) {
            const viaTh = await thSoft('getScriptTrees', [{ type: 'preset' }]);
            if (viaTh) return normTrees(viaTh);
        }
        return normTrees(presetScriptsRaw(preset));
    }
    if (s === 'worldbook') {
        if (!worldbook) throw new Error('scope=worldbook 需要 worldbook 名字');
        return worldbookScripts(worldbook);
    }
    throw new Error(`未知 scope：${s}（可用 ${SCOPES.join(' / ')}）`);
}

/* ------------------------------ 写 ------------------------------ */

/**
 * 写回某个作用域。
 * @returns {Promise<{ok:boolean, scope:string, channel:string, total:number, enabled?:boolean}>}
 */
export async function writeScripts({ scope = 'global', character, preset, worldbook } = {}, trees) {
    const list = normTrees(trees);
    const s = String(scope || 'global');
    if (s === 'global') {
        const viaTh = await thSoft('replaceScriptTrees', [list, { type: 'global' }]);
        if (viaTh !== null) return { ok: true, scope: s, channel: 'tavern_helper', total: countTree(list).scripts };
        const root = globalScriptSettings();
        root.scripts = list;
        c().saveSettingsDebounced?.();
        return { ok: true, scope: s, channel: 'extension_settings', total: countTree(list).scripts };
    }
    if (s === 'character') {
        const card = cardOf(character);
        if (!card) throw new Error(`找不到角色卡：${character || '(当前)'}（先打开一张卡，或显式给 character）`);
        const isCurrent = String(card.avatar) === String(c().characters?.[c().characterId]?.avatar || '');
        if (isCurrent) {
            const viaTh = await thSoft('replaceScriptTrees', [list, { type: 'character' }]);
            if (viaTh !== null) return { ok: true, scope: s, channel: 'tavern_helper', avatar: card.avatar, total: countTree(list).scripts };
        }
        const r = await writeCardExtensions(card.avatar, ext => {
            const root = ext.tavern_helper && typeof ext.tavern_helper === 'object' && !Array.isArray(ext.tavern_helper)
                ? ext.tavern_helper : (ext.tavern_helper = {});
            root.scripts = list;
            if (!root.variables || typeof root.variables !== 'object') root.variables = {};
            return ext;
        });
        return { ok: true, scope: s, channel: r.channel, avatar: card.avatar, total: countTree(list).scripts };
    }
    if (s === 'preset') {
        const isCurrent = !preset || preset === 'in_use';
        if (isCurrent) {
            const viaTh = await thSoft('replaceScriptTrees', [list, { type: 'preset' }]);
            if (viaTh !== null) return { ok: true, scope: s, channel: 'tavern_helper', total: countTree(list).scripts };
        }
        if (!preset) throw new Error('scope=preset 需要 preset 名字（或传 in_use）');
        const viaPreset = await thSoft('updatePresetWith', [preset, old => {
            const p = old || {};
            p.extensions = p.extensions || {};
            p.extensions.tavern_helper = p.extensions.tavern_helper || { scripts: [], variables: {} };
            p.extensions.tavern_helper.scripts = list;
            return p;
        }]);
        if (viaPreset !== null) return { ok: true, scope: s, channel: 'tavern_helper', preset, total: countTree(list).scripts };
        throw new Error(`写预设脚本需要酒馆助手（预设脚本本来就是 JSR 的功能）：${preset}`);
    }
    if (s === 'worldbook') {
        if (!worldbook) throw new Error('scope=worldbook 需要 worldbook 名字');
        const r = await writeWorldbookScripts(worldbook, list);
        return { ok: true, scope: s, channel: 'worldbook_binding', worldbook, total: countTree(list).scripts, entries: r.entries };
    }
    throw new Error(`未知 scope：${s}`);
}

/* ------------------------------ 总闸（enabled） ------------------------------ */

export function scopeEnabled({ scope = 'global', character, preset, worldbook } = {}) {
    const script = globalScriptSettings({ create: false });
    const en = (script && script.enabled) || {};
    if (scope === 'global') return en.global !== false;
    if (scope === 'character') {
        const card = cardOf(character);
        if (!card) return false;
        return (en.characters || []).map(String).includes(String(card.avatar));
    }
    if (scope === 'preset') {
        const name = preset && preset !== 'in_use' ? preset : (presetObject()?.name ?? '');
        return !!name && (en.presets || []).map(String).includes(String(name));
    }
    if (scope === 'worldbook') return !!worldbook && (en.worldbooks || []).map(String).includes(String(worldbook));
    return false;
}

export function setScopeEnabled({ scope = 'global', enabled = true, character, preset, worldbook } = {}) {
    const script = globalScriptSettings();
    const en = script.enabled;
    const put = (arr, key) => {
        const list = arr.map(String);
        const has = list.includes(String(key));
        if (enabled && !has) list.push(String(key));
        if (!enabled && has) list.splice(list.indexOf(String(key)), 1);
        return list;
    };
    if (scope === 'global') {
        en.global = !!enabled;
    } else if (scope === 'character') {
        const card = cardOf(character);
        if (!card) throw new Error(`找不到角色卡：${character || '(当前)'}`);
        en.characters = put(en.characters || [], card.avatar);
    } else if (scope === 'preset') {
        const name = preset && preset !== 'in_use' ? preset : (presetObject()?.name ?? '');
        if (!name) throw new Error('拿不到当前预设名：请传 preset');
        en.presets = put(en.presets || [], name);
    } else if (scope === 'worldbook') {
        if (!worldbook) throw new Error('scope=worldbook 需要 worldbook 名字');
        en.worldbooks = put(en.worldbooks || [], worldbook);
    } else {
        throw new Error(`未知 scope：${scope}`);
    }
    c().saveSettingsDebounced?.();
    return { ok: true, scope, enabled: scopeEnabled({ scope, character, preset, worldbook }), enabled_map: { global: en.global, characters: en.characters, presets: en.presets, worldbooks: en.worldbooks } };
}

/* ------------------------------ 高层操作 ------------------------------ */

export async function listScripts({ scope = 'global', character, preset, worldbook, contentLimit = 0 } = {}) {
    const trees = await readScripts({ scope, character, preset, worldbook });
    return {
        scope,
        character: scope === 'character' ? cardOf(character)?.avatar : undefined,
        preset: scope === 'preset' ? (preset || presetObject()?.name) : undefined,
        worldbook: scope === 'worldbook' ? worldbook : undefined,
        enabled: scopeEnabled({ scope, character, preset, worldbook }),
        count: countTree(trees),
        tree: describeTree(trees, { contentLimit }),
    };
}

export async function getScript({ scope, character, preset, worldbook, id, name, path } = {}) {
    const trees = await readScripts({ scope, character, preset, worldbook });
    const hit = findScript(trees, { id, name, path });
    if (!hit) throw new Error(`未找到脚本：${id || name || path || '(未指定)'}`);
    return { script: hit.script, path: hit.path.join('/'), scope, enabled_scope: scopeEnabled({ scope, character, preset, worldbook }) };
}

/**
 * 新建/更新脚本。
 * - 只覆盖显式给出的字段（按钮、data、info 不再被默认值抹掉）
 * - id 优先，其次 path/name；更新时保留原 id
 * - 默认把作用域总闸打开（enableScope !== false），否则写完不执行
 */
export async function upsertScriptInScope({ scope = 'global', character, preset, worldbook, folder, enableScope = true, buttons, ...patch } = {}) {
    if (!patch.name && !patch.id) throw new Error('需要脚本 name 或 id');
    if (Array.isArray(buttons) && patch.button === undefined) patch.button = { enabled: true, buttons };
    const trees = await readScripts({ scope, character, preset, worldbook });
    const r = upsertScript(trees, patch, { folder: folder || patch.folder });
    const w = await writeScripts({ scope, character, preset, worldbook }, trees);
    let opened = null;
    if (enableScope && patch.enabled !== false) opened = setScopeEnabled({ scope, enabled: true, character, preset, worldbook });
    return {
        ok: true,
        created: r.created,
        path: r.path.join('/'),
        id: r.script.id,
        name: r.script.name,
        chars: String(r.script.content || '').length,
        scope,
        channel: w.channel,
        enabled_scope: opened ? opened.enabled : scopeEnabled({ scope, character, preset, worldbook }),
    };
}

export async function deleteScriptInScope({ scope, character, preset, worldbook, id, name, path } = {}) {
    const trees = await readScripts({ scope, character, preset, worldbook });
    const r = removeScript(trees, { id, name, path });
    if (!r.removed) throw new Error(`未找到脚本：${id || name || path || '(未指定)'}`);
    const w = await writeScripts({ scope, character, preset, worldbook }, trees);
    return { ok: true, removed: { id: r.removed.id, name: r.removed.name }, scope, channel: w.channel, left: countTree(trees).scripts };
}

function normalizeScope(s = {}) {
    return { scope: s.scope || 'global', character: s.character, preset: s.preset, worldbook: s.worldbook };
}

export async function moveScriptInScope({ from, to, id, name, path, folder } = {}) {
    const src = normalizeScope(from || {});
    const dst = normalizeScope(to || {});
    const trees = await readScripts(src);
    const hit = findScript(trees, { id, name, path });
    if (!hit) throw new Error(`未找到脚本：${id || name || path}`);
    const script = hit.script;
    const sameTarget = src.scope === dst.scope
        && String(src.character || '') === String(dst.character || '')
        && String(src.preset || '') === String(dst.preset || '')
        && String(src.worldbook || '') === String(dst.worldbook || '');
    if (sameTarget) {
        moveScript(trees, { id: script.id }, folder);
        const w = await writeScripts(src, trees);
        return { ok: true, moved: script.name, id: script.id, to: `${dst.scope}${folder ? `/${parsePath(folder).join('/')}` : ''}`, channel: w.channel };
    }
    removeScript(trees, { id: script.id });
    await writeScripts(src, trees);
    const destTrees = await readScripts(dst);
    const copy = normScript(script);
    if (folder) ensureFolderPath(destTrees, folder).scripts.push(copy);
    else destTrees.push(copy);
    const w2 = await writeScripts(dst, destTrees);
    if (scopeEnabled(dst) === false) setScopeEnabled({ ...dst, enabled: true });
    return { ok: true, moved: script.name, id: script.id, from: src.scope, to: dst.scope, channel: w2.channel };
}

export async function duplicateScriptInScope({ scope, character, preset, worldbook, id, name, newName, folder } = {}) {
    const trees = await readScripts({ scope, character, preset, worldbook });
    const r = duplicateScript(trees, { id, name }, { name: newName, folder });
    const w = await writeScripts({ scope, character, preset, worldbook }, trees);
    return { ok: true, id: r.script.id, name: r.script.name, scope, channel: w.channel };
}

export async function setScriptButtons({ scope, character, preset, worldbook, id, name, buttons, enabled } = {}) {
    const trees = await readScripts({ scope, character, preset, worldbook });
    const hit = findScript(trees, { id, name });
    if (!hit) throw new Error(`未找到脚本：${id || name}`);
    hit.script.button = {
        enabled: enabled !== undefined ? !!enabled : (hit.script.button?.enabled !== false),
        buttons: Array.isArray(buttons) ? buttons : (hit.script.button?.buttons || []),
    };
    const w = await writeScripts({ scope, character, preset, worldbook }, trees);
    return { ok: true, id: hit.script.id, name: hit.script.name, button: hit.script.button, channel: w.channel };
}

export async function importScripts({ scope, character, preset, worldbook, json, replace = false } = {}) {
    const { trees: incoming } = parseScriptImport(json);
    const trees = replace ? [] : await readScripts({ scope, character, preset, worldbook });
    for (const node of incoming) {
        if (node.type === 'folder') trees.push(node);
        else upsertScript(trees, node, { id: node.id, name: node.name });
    }
    const w = await writeScripts({ scope, character, preset, worldbook }, trees);
    if (scopeEnabled({ scope, character, preset, worldbook }) === false) setScopeEnabled({ scope, enabled: true, character, preset, worldbook });
    return { ok: true, imported: incoming.length, total: countTree(trees).scripts, replace: !!replace, scope, channel: w.channel };
}

export async function exportScriptTree({ scope, character, preset, worldbook, ids } = {}) {
    const trees = await readScripts({ scope, character, preset, worldbook });
    return { ok: true, scope, scripts: exportScripts(trees, { ids }) };
}

/* ------------------------------ 诊断 ------------------------------ */

/** 四个作用域一次看全：数量、总闸、绑定条目是否健康 */
export async function scriptOverview({ worldbooks = [] } = {}) {
    const out = { scopes: {}, warnings: [] };
    try {
        const global = await readScripts({ scope: 'global' });
        out.scopes.global = { ...countTree(global), enabled: scopeEnabled({ scope: 'global' }) };
    } catch (err) { out.warnings.push(`global: ${err.message}`); }
    try {
        const card = cardOf();
        if (card) {
            const trees = await readScripts({ scope: 'character' });
            out.scopes.character = { avatar: card.avatar, name: card.name, ...countTree(trees), enabled: scopeEnabled({ scope: 'character' }) };
            if (countTree(trees).scripts > 0 && !scopeEnabled({ scope: 'character' })) {
                out.warnings.push(`角色卡「${card.name}」里有 ${countTree(trees).scripts} 个脚本，但角色卡脚本总闸没开（script.enabled.characters 不含 ${card.avatar}），脚本不会执行`);
            }
        }
    } catch (err) { out.warnings.push(`character: ${err.message}`); }
    try {
        const name = presetObject()?.name;
        if (name) {
            const trees = await readScripts({ scope: 'preset' });
            out.scopes.preset = { name, ...countTree(trees), enabled: scopeEnabled({ scope: 'preset' }) };
        }
    } catch (err) { out.warnings.push(`preset: ${err.message}`); }
    const books = [...new Set(worldbooks.filter(Boolean))];
    if (books.length) {
        out.scopes.worldbook = [];
        for (const name of books) {
            try {
                const data = await c().loadWorldInfo(name);
                const trees = normTrees(bindingScriptsFromBook(data));
                const entries = Object.values(data?.entries || {}).filter(isBindingEntry);
                out.scopes.worldbook.push({ name, scripts: countTree(trees).scripts, binding_entries: entries.length, enabled: scopeEnabled({ scope: 'worldbook', worldbook: name }) });
                if (entries.length > 1) out.warnings.push(`世界书「${name}」有 ${entries.length} 条绑定数据条目（正常应为 1 条），JSR 会合并读取，但建议下次写入时自动收敛`);
            } catch (err) { out.warnings.push(`worldbook ${name}: ${err.message}`); }
        }
    }
    return out;
}