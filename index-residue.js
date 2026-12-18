import { getContext } from '../../../extensions.js';
import { thApi } from './jsr-bridge.js';
import {
    classifyOwnership,
    flattenScriptTrees,
    isOwnInjectKey,
    protocolMarkers,
    sanitizeGeneratedText,
    summarizeResidue,
} from './residue-pure.js';

function ctx() {
    try { return getContext(); } catch { return null; }
}

function keyOf(...parts) {
    return parts.map(p => encodeURIComponent(String(p ?? ''))).join('|');
}

function charDisplayName(c, character) {
    return character?.name
        || c?.characters?.[c?.characterId]?.name
        || c?.name2
        || '当前角色';
}

function makeItem(category, {
    id = '', scope = '', group = '', label = '', detail = '', owned = false, residue = false,
    auto = true, raw = null, locator = null,
} = {}) {
    return {
        key: keyOf(category, scope, group, id, locator?.field, locator?.index),
        category,
        scope,
        group,
        id: String(id ?? ''),
        label: String(label || id || '未命名'),
        detail: String(detail || ''),
        owned,
        residue,
        auto: auto && (owned || residue),
        raw,
        locator,
    };
}

function addTextField(items, c, character, field, value, index = null, label = '') {
    const original = String(value ?? '');
    if (!original.trim()) return;
    const cleaned = sanitizeGeneratedText(original);
    if (!cleaned.changed || !cleaned.markers.length) return;
    items.push(makeItem('textFixes', {
        id: field,
        scope: 'current-character',
        label: label || field,
        detail: `发现 ${cleaned.markers.join('、')}；${original.length} → ${cleaned.text.length} 字`,
        residue: true,
        raw: original,
        locator: { field, index, replacement: cleaned.text },
    }));
}

async function scanCharacter(c, th) {
    const textFixes = [];
    let character = null;
    if (th?.getCharacter) {
        try { character = await th.getCharacter('current'); } catch { character = null; }
    }
    if (!character && c?.characters?.[c?.characterId]) {
        character = c.characters[c.characterId];
    }
    if (!character) return { name: '', textFixes: [], regexes: [] };

    const name = charDisplayName(c, character);
    addTextField(textFixes, c, character, 'first_mes', character.first_mes, null, '主开场白');
    if (Array.isArray(character.first_messages)) {
        character.first_messages.forEach((v, i) => addTextField(textFixes, c, character, 'first_messages', v, i, `附加开场白 ${i + 1}`));
    }
    for (const [field, label] of [
        ['description', '角色描述'],
        ['personality', '性格'],
        ['scenario', '场景'],
        ['mes_example', '示例对话'],
    ]) {
        addTextField(textFixes, c, character, field, character[field], null, label);
    }

    const regexes = [];
    const charRegex = character?.extensions?.regex_scripts
        || c?.characters?.[c?.characterId]?.data?.extensions?.regex_scripts
        || [];
    for (const r of charRegex) {
        const ownership = classifyOwnership({ id: r.id, name: r.scriptName, content: r.findRegex });
        regexes.push(makeItem('regexes', {
            scope: 'character', id: r.id, label: r.scriptName || r.id,
            detail: `${ownership.owned ? '旧版署名' : '未证明归属，请人工确认'} · 角色正则 · ${r.disabled ? '已停用' : '启用中'}`,
            owned: ownership.owned, auto: ownership.owned, raw: r,
        }));
    }
    return { name, textFixes, regexes, raw: character };
}

function scanChatMessages(c) {
    const items = [];
    const messages = Array.isArray(c?.chat) ? c.chat : [];
    messages.forEach((message, index) => {
        if (!message || message.is_user || message.is_system) return;
        const original = String(message.mes ?? '');
        if (!original.trim()) return;
        const cleaned = sanitizeGeneratedText(original);
        if (!cleaned.changed || !cleaned.markers.length) return;
        items.push(makeItem('chatMessages', {
            scope: 'current-chat',
            id: index,
            label: `第 ${index + 1} 楼 · ${message.name || '助手'}`,
            detail: `当前聊天消息残留：${cleaned.markers.join('、')}；${original.length} → ${cleaned.text.length} 字`,
            residue: true,
            raw: original,
            locator: { index, replacement: cleaned.text },
        }));
    });
    return items;
}

function scanInjects(c) {
    const items = [];
    const prompts = c?.extensionPrompts;
    if (!prompts || typeof prompts !== 'object') return items;
    for (const [key, value] of Object.entries(prompts)) {
        const content = typeof value === 'object' ? String(value.value ?? '') : String(value ?? '');
        const owned = isOwnInjectKey(key) || classifyOwnership({ content }).owned;
        if (!owned) continue;
        items.push(makeItem('injects', {
            id: key, label: key, detail: `全局注入 · ${content.length} 字`,
            owned: true, raw: { key, value },
        }));
    }
    return items;
}

function scanPreset(th) {
    const prompts = [];
    const regexes = [];
    if (!th?.getPreset) return { prompts, regexes, name: '' };
    let preset;
    try { preset = th.getPreset('in_use'); } catch { return { prompts, regexes, name: '' }; }
    const name = th.getLoadedPresetName?.() || preset?.name || '当前预设';
    const all = [
        ...(Array.isArray(preset?.prompts) ? preset.prompts.map(p => [p, '启用区']) : []),
        ...(Array.isArray(preset?.prompts_unused) ? preset.prompts_unused.map(p => [p, '未启用区']) : []),
    ];
    const builtinIds = new Set(['main', 'nsfw', 'jailbreak', 'enhanceDefinitions', 'worldInfoBefore', 'personaDescription', 'charDescription', 'charPersonality', 'scenario', 'worldInfoAfter', 'dialogueExamples', 'chatHistory']);
    for (const [p, area] of all) {
        const ownership = classifyOwnership({ id: p.id, name: p.name, content: p.content });
        // 内置占位/系统提示词即使名字命中也不列出，避免破坏预设结构。
        if (builtinIds.has(String(p.id)) && !ownership.owned) continue;
        if (!ownership.owned && builtinIds.has(String(p.id))) continue;
        prompts.push(makeItem('presetPrompts', {
            id: p.id, label: p.name || p.id,
            detail: `${ownership.owned ? '旧版署名' : '自定义提示词，请人工确认'} · ${area} · ${String(p.content || '').length} 字`,
            owned: ownership.owned, auto: ownership.owned, raw: p, group: name,
        }));
    }
    for (const r of preset?.extensions?.regex_scripts || []) {
        const ownership = classifyOwnership({ id: r.id, name: r.scriptName, content: r.findRegex });
        regexes.push(makeItem('regexes', {
            scope: 'preset', id: r.id, label: r.scriptName || r.id,
            detail: `${ownership.owned ? '旧版署名' : '未证明归属，请人工确认'} · 预设正则 · ${r.disabled ? '已停用' : '启用中'}`,
            owned: ownership.owned, auto: ownership.owned, raw: r, group: name,
        }));
    }
    return { prompts, regexes, name };
}

function scanGlobalRegex(c) {
    const out = [];
    for (const r of c?.extensionSettings?.regex || []) {
        const ownership = classifyOwnership({ id: r.id, name: r.scriptName, content: r.findRegex });
        out.push(makeItem('regexes', {
            scope: 'global', id: r.id, label: r.scriptName || r.id,
            detail: `${ownership.owned ? '旧版署名' : '未证明归属，请人工确认'} · 全局正则 · ${r.disabled ? '已停用' : '启用中'}`,
            owned: ownership.owned, auto: ownership.owned, raw: r,
        }));
    }
    return out;
}

function scanScripts(th) {
    const out = [];
    if (!th?.getScriptTrees) return out;
    for (const scope of ['global', 'character', 'preset']) {
        let trees;
        try { trees = th.getScriptTrees({ type: scope }); } catch { continue; }
        for (const s of flattenScriptTrees(trees, scope)) {
            out.push(makeItem('scripts', {
                scope, id: s.id, label: s.name,
                detail: `${s.owned ? '旧版署名' : '未证明归属，请人工确认'} · ${s.path} · ${s.chars} 字`,
                owned: s.owned, auto: s.owned, raw: { scope, tree: s.node },
            }));
        }
    }
    return out;
}

async function scanWorldbooks(th) {
    const items = [];
    let totalBooks = 0;
    let totalEntries = 0;
    if (!th?.getWorldbookNames || !th?.getWorldbook) return { items, totalBooks, totalEntries };
    let names = [];
    try { names = await th.getWorldbookNames(); } catch { return { items, totalBooks, totalEntries }; }
    totalBooks = names.length;
    for (const book of names.slice(0, 100)) {
        let entries = [];
        try { entries = await th.getWorldbook(book); } catch { continue; }
        totalEntries += entries.length;
        for (const e of entries) {
            const ownership = classifyOwnership({ id: e.uid, name: e.name || e.comment, content: e.content });
            const markers = protocolMarkers(e.content);
            const residue = markers.length > 0;
            if (!ownership.owned && !residue) continue;
            items.push(makeItem('worldEntries', {
                group: book, id: e.uid, label: e.name || e.comment || `#${e.uid}`,
                detail: `《${book}》 · ${ownership.owned ? '旧版署名' : `协议残片 ${markers.join('、')}`}`,
                owned: ownership.owned, residue, raw: e,
            }));
        }
    }
    return { items, totalBooks, totalEntries };
}

function scanTriggers(c) {
    const list = c?.extensionSettings?.['st-agent-triggers'];
    if (!Array.isArray(list) || !list.length) return [];
    return [makeItem('triggers', {
        id: 'st-agent-triggers', label: '旧版事件触发器配置',
        detail: `${list.length} 条（当前内核不会注册，可清空存储）`,
        owned: true, raw: list,
    })];
}

/** 扫描当前角色、全局/角色/预设正则、JSR 脚本、预设、注入、世界书。 */
export async function scanResidue() {
    const c = ctx();
    const th = thApi();
    const characterScan = await scanCharacter(c, th);
    const presetScan = scanPreset(th);
    const worldScan = await scanWorldbooks(th);

    const scan = {
        at: new Date().toISOString(),
        characterName: characterScan.name,
        presetName: presetScan.name,
        textFixes: characterScan.textFixes,
        chatMessages: scanChatMessages(c),
        injects: scanInjects(c),
        presetPrompts: presetScan.prompts,
        regexes: [...scanGlobalRegex(c), ...characterScan.regexes, ...presetScan.regexes],
        scripts: scanScripts(th),
        worldEntries: worldScan.items,
        triggers: scanTriggers(c),
        totals: {
            worldbooks: worldScan.totalBooks,
            worldEntries: worldScan.totalEntries,
        },
    };
    scan.summary = summarizeResidue(scan);
    return scan;
}

function selectedItems(scan, keys) {
    const set = new Set(Array.isArray(keys) ? keys : []);
    const groups = ['textFixes', 'chatMessages', 'injects', 'presetPrompts', 'regexes', 'scripts', 'worldEntries', 'triggers'];
    const out = [];
    for (const group of groups) {
        for (const item of scan[group] || []) {
            if (set.size ? set.has(item.key) : item.auto) out.push(item);
        }
    }
    return out;
}

export function buildBackup(scan, keys) {
    const items = selectedItems(scan, keys);
    const backup = {
        app: 'st-agent',
        kind: 'legacy-residue-backup',
        version: 1,
        at: new Date().toISOString(),
        characterName: scan.characterName,
        presetName: scan.presetName,
        note: 'textFixes.raw 是修改前字段原文；regex/scripts/worldEntries 等 raw 是被删除对象。',
        data: {},
    };
    for (const item of items) {
        const bucket = backup.data[item.category] || (backup.data[item.category] = []);
        bucket.push({ key: item.key, scope: item.scope, group: item.group, id: item.id, locator: item.locator, raw: item.raw });
    }
    return backup;
}

export function downloadBackup(backup) {
    try {
        const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        a.href = url;
        a.download = `st-agent-residue-backup-${stamp}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        return true;
    } catch {
        return false;
    }
}

function filterTrees(nodes, removeIds) {
    const walk = list => (Array.isArray(list) ? list : []).flatMap(node => {
        if (!node || typeof node !== 'object') return [];
        if (Array.isArray(node.scripts)) {
            return [{ ...node, scripts: filterTrees(node.scripts, removeIds) }];
        }
        if (removeIds.has(String(node.id))) return [];
        return [node];
    });
    return walk(nodes);
}

async function cleanTextFixes(th, items, result) {
    if (!items.length) return;
    if (!th?.updateCharacterWith) throw new Error('缺少 TavernHelper.updateCharacterWith，无法安全写回角色卡');
    const byField = new Map();
    for (const item of items) {
        const loc = item.locator;
        if (!loc?.field) continue;
        if (!byField.has(loc.field)) byField.set(loc.field, []);
        byField.get(loc.field).push(loc);
    }
    await th.updateCharacterWith('current', char => {
        for (const [field, locs] of byField) {
            if (field === 'first_messages') {
                const arr = Array.isArray(char.first_messages) ? [...char.first_messages] : [];
                for (const loc of locs) if (Number.isInteger(loc.index)) arr[loc.index] = loc.replacement;
                char.first_messages = arr;
            } else {
                const loc = locs[0];
                if (loc) char[field] = loc.replacement;
            }
        }
        return char;
    }, { render: 'debounced' });
    result.textFixes = items.length;
}

async function cleanChatMessages(c, items, result) {
    if (!items.length) return;
    if (!Array.isArray(c?.chat)) throw new Error('当前没有可修改的聊天消息');
    for (const item of items) {
        const index = Number(item.locator?.index);
        if (Number.isInteger(index) && c.chat[index]) {
            c.chat[index].mes = item.locator.replacement;
        }
    }
    if (typeof c.saveChat === 'function') {
        await c.saveChat();
    } else {
        throw new Error('缺少 SillyTavern saveChat 接口，消息仅在内存中修改，未写入聊天文件');
    }
    result.chatMessages = items.length;
}

async function cleanInjects(c, items, result) {
    if (!items.length) return;
    for (const item of items) {
        if (c.extensionPrompts && Object.prototype.hasOwnProperty.call(c.extensionPrompts, item.id)) {
            delete c.extensionPrompts[item.id];
        }
    }
    c.saveSettingsDebounced?.();
    result.injects = items.length;
}

async function cleanTriggers(c, items, result) {
    if (!items.length || !c?.extensionSettings?.['st-agent-triggers']) return;
    c.extensionSettings['st-agent-triggers'] = [];
    c.saveSettingsDebounced?.();
    result.triggers = items.length;
}

async function cleanPresetPrompts(th, items, result) {
    if (!items.length) return;
    if (!th?.updatePresetWith) throw new Error('缺少 TavernHelper.updatePresetWith，无法清理预设提示词');
    const ids = new Set(items.map(i => String(i.id)));
    await th.updatePresetWith('in_use', preset => {
        preset.prompts = (preset.prompts || []).filter(p => !ids.has(String(p.id)));
        preset.prompts_unused = (preset.prompts_unused || []).filter(p => !ids.has(String(p.id)));
        return preset;
    }, { render: 'debounced' });
    result.presetPrompts = items.length;
}

async function cleanRegexes(c, th, items, result) {
    if (!items.length) return;
    const groups = { global: [], character: [], preset: [] };
    for (const item of items) groups[item.scope]?.push(item);

    if (groups.global.length) {
        const ids = new Set(groups.global.map(i => i.id));
        c.extensionSettings.regex = (c.extensionSettings.regex || []).filter(r => !ids.has(String(r.id)));
        c.saveSettingsDebounced?.();
        result.regexesGlobal = groups.global.length;
    }
    if (groups.character.length) {
        if (!th?.updateCharacterWith) throw new Error('缺少 TavernHelper.updateCharacterWith，无法清理角色正则');
        const ids = new Set(groups.character.map(i => i.id));
        await th.updateCharacterWith('current', char => {
            const ext = char.extensions || (char.extensions = {});
            ext.regex_scripts = (ext.regex_scripts || []).filter(r => !ids.has(String(r.id)));
            return char;
        }, { render: 'debounced' });
        result.regexesCharacter = groups.character.length;
    }
    if (groups.preset.length) {
        if (!th?.updatePresetWith) throw new Error('缺少 TavernHelper.updatePresetWith，无法清理预设正则');
        const ids = new Set(groups.preset.map(i => i.id));
        await th.updatePresetWith('in_use', preset => {
            preset.extensions = preset.extensions || {};
            preset.extensions.regex_scripts = (preset.extensions.regex_scripts || []).filter(r => !ids.has(String(r.id)));
            return preset;
        }, { render: 'debounced' });
        result.regexesPreset = groups.preset.length;
    }
}

async function cleanScripts(th, items, result) {
    if (!items.length) return;
    if (!th?.updateScriptTreesWith) throw new Error('缺少 TavernHelper.updateScriptTreesWith，无法清理 JSR 脚本');
    const byScope = new Map();
    for (const item of items) {
        if (!byScope.has(item.scope)) byScope.set(item.scope, new Set());
        byScope.get(item.scope).add(item.id);
    }
    for (const [scope, ids] of byScope) {
        await th.updateScriptTreesWith(trees => filterTrees(trees, ids), { type: scope });
    }
    result.scripts = items.length;
}

async function cleanWorldEntries(th, items, result) {
    if (!items.length) return;
    if (!th?.updateWorldbookWith) throw new Error('缺少 TavernHelper.updateWorldbookWith，无法清理世界书条目');
    const byBook = new Map();
    for (const item of items) {
        if (!byBook.has(item.group)) byBook.set(item.group, new Set());
        byBook.get(item.group).add(Number(item.id));
    }
    let count = 0;
    for (const [book, uids] of byBook) {
        await th.updateWorldbookWith(book, entries => entries.filter(e => !uids.has(Number(e.uid))), { render: 'debounced' });
        count += uids.size;
    }
    result.worldEntries = count;
}

/** 清理选中的扫描项；调用前必须先让用户确认并完成备份下载。 */
export async function cleanResidue(scan, keys) {
    const c = ctx();
    const th = thApi();
    const items = selectedItems(scan, keys);
    const result = { ok: true, selected: items.length };
    if (!items.length) return result;

    const byCategory = category => items.filter(i => i.category === category);
    const errors = [];
    const steps = [
        ['textFixes', () => cleanTextFixes(th, byCategory('textFixes'), result)],
        ['chatMessages', () => cleanChatMessages(c, byCategory('chatMessages'), result)],
        ['injects', () => cleanInjects(c, byCategory('injects'), result)],
        ['triggers', () => cleanTriggers(c, byCategory('triggers'), result)],
        ['presetPrompts', () => cleanPresetPrompts(th, byCategory('presetPrompts'), result)],
        ['regexes', () => cleanRegexes(c, th, byCategory('regexes'), result)],
        ['scripts', () => cleanScripts(th, byCategory('scripts'), result)],
        ['worldEntries', () => cleanWorldEntries(th, byCategory('worldEntries'), result)],
    ];
    for (const [name, run] of steps) {
        try { await run(); } catch (error) { errors.push(`${name}: ${error?.message || error}`); }
    }
    if (errors.length) {
        result.ok = false;
        result.errors = errors;
    }
    return result;
}

const CATEGORY_LABELS = {
    textFixes: '角色卡文本残片',
    chatMessages: '当前聊天消息残片',
    injects: '全局注入槽',
    presetPrompts: '预设提示词',
    regexes: '正则脚本',
    scripts: 'JSR 脚本',
    worldEntries: '世界书条目',
    triggers: '旧触发器存储',
};

function allScanItems(scan) {
    return Object.keys(CATEGORY_LABELS).flatMap(category => scan?.[category] || []);
}

function renderResidueList(root, scan) {
    const list = root.querySelector('.sta-residue-list');
    const out = root.querySelector('.sta-residue-out');
    const cleanBtn = root.querySelector('.sta-residue-clean');
    if (!list || !out || !cleanBtn) return;

    list.innerHTML = '';
    const items = allScanItems(scan);
    const summary = scan.summary || {};
    if (!items.length) {
        list.hidden = true;
        cleanBtn.disabled = true;
        out.textContent = `扫描完成：未发现带旧版署名或 Agent 协议标记的残留。已扫描 ${scan.totals?.worldbooks || 0} 个世界书 / ${scan.totals?.worldEntries || 0} 个条目；未署名的原创脚本和正则不会被猜测删除。`;
        return;
    }

    const groups = new Map();
    for (const item of items) {
        if (!groups.has(item.category)) groups.set(item.category, []);
        groups.get(item.category).push(item);
    }

    for (const [category, groupItems] of groups) {
        const title = document.createElement('div');
        title.className = 'sta-residue-group-title';
        title.textContent = `${CATEGORY_LABELS[category] || category} · ${groupItems.length}`;
        list.appendChild(title);

        for (const item of groupItems) {
            const label = document.createElement('label');
            label.className = 'sta-residue-item';
            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.checked = item.auto !== false;
            checkbox.dataset.key = item.key;
            const body = document.createElement('span');
            body.className = 'sta-residue-item-body';
            const name = document.createElement('span');
            name.className = 'sta-residue-item-name';
            name.textContent = item.label;
            const detail = document.createElement('span');
            detail.className = 'sta-residue-item-detail';
            detail.textContent = item.detail;
            body.append(name, detail);
            label.append(checkbox, body);
            list.appendChild(label);
        }
    }

    list.hidden = false;
    cleanBtn.disabled = false;
    const autoCount = items.filter(i => i.auto !== false).length;
    out.textContent = `扫描完成：${scan.characterName ? `当前角色「${scan.characterName}」；` : ''}默认勾选 ${autoCount} 项，共列出 ${items.length} 项。请确认后备份清理。`;
}

function checkedKeys(root) {
    return [...root.querySelectorAll('.sta-residue-list input[type="checkbox"]:checked')]
        .map(input => input.dataset.key)
        .filter(Boolean);
}

/** 设置抽屉里的“扫描 → 备份 → 清理”小流程。 */
export function initResidueUI(root) {
    const scanBtn = root?.querySelector?.('.sta-residue-scan');
    const cleanBtn = root?.querySelector?.('.sta-residue-clean');
    const out = root?.querySelector?.('.sta-residue-out');
    if (!scanBtn || !cleanBtn || !out || scanBtn.dataset.bound) return;
    scanBtn.dataset.bound = '1';

    let lastScan = null;
    scanBtn.addEventListener('click', async () => {
        scanBtn.disabled = true;
        cleanBtn.disabled = true;
        out.textContent = '正在扫描当前角色、预设、正则、JSR 脚本和世界书…';
        try {
            lastScan = await scanResidue();
            renderResidueList(root, lastScan);
        } catch (error) {
            lastScan = null;
            out.textContent = `扫描失败：${error?.message || error}`;
        } finally {
            scanBtn.disabled = false;
        }
    });

    cleanBtn.addEventListener('click', async () => {
        if (!lastScan) return;
        const keys = checkedKeys(root);
        if (!keys.length) {
            out.textContent = '没有勾选任何项目。';
            return;
        }
        const ok = window.confirm(`将清理选中的 ${keys.length} 项。\n\n点击“确定”后会先下载一份 JSON 备份，再修改角色卡/预设/正则/脚本/世界书。建议清理后刷新酒馆页面。`);
        if (!ok) return;

        cleanBtn.disabled = true;
        scanBtn.disabled = true;
        out.textContent = '正在生成备份并清理…';
        try {
            const backup = buildBackup(lastScan, keys);
            const downloaded = downloadBackup(backup);
            const result = await cleanResidue(lastScan, keys);
            const done = Object.entries(result)
                .filter(([k, v]) => typeof v === 'number' && k !== 'selected')
                .map(([k, v]) => `${k}=${v}`)
                .join('，');
            const needReload = Number(result.chatMessages || 0) > 0;
            out.textContent = `${downloaded ? '备份已下载；' : '浏览器阻止了备份下载，请允许下载后重试；'}清理完成：${done || `selected=${result.selected}`}。${needReload ? '聊天文件已保存，请刷新酒馆页面以刷新当前楼层显示。' : ''}${result.errors?.length ? ` 部分失败：${result.errors.join(' | ')}` : ''}`;
            lastScan = await scanResidue();
            renderResidueList(root, lastScan);
        } catch (error) {
            out.textContent = `清理失败：${error?.message || error}`;
            cleanBtn.disabled = false;
        } finally {
            scanBtn.disabled = false;
        }
    });
}
