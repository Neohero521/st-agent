/**
 * 酒馆助手（JS-Slash-Runner 4.13.x）脚本树的纯函数层。
 *
 * 为什么单独一层：脚本树是「script / folder 两种节点互相嵌套」的递归结构，所有写操作
 * （upsert / move / duplicate / delete）都必须保持三件事，否则 JSR 的 iframe runtime 会断：
 *   1. **id 稳定**：每次保存都换 uuid → runtime 重挂、按钮绑定失效、脚本自带 data 丢失；
 *   2. **字段完整**：Script.parse 只认 type/enabled/name/id/content/info/button/data/export_with，
 *      少 button 会把按钮抹掉，少 export_with 会让导出行为异常；
 *   3. **文件夹 enabled**：folder.enabled=false 时，里面所有脚本都不会执行（JSR 的
 *      flattenEnabledScripts 先看 folder.enabled），新建文件夹必须默认 true。
 *
 * 这一层零 ST 依赖，node:test 直接测。
 */

export const SCRIPT_FIELDS = ['type', 'enabled', 'name', 'id', 'content', 'info', 'button', 'data', 'export_with'];
export const FOLDER_FIELDS = ['type', 'enabled', 'name', 'id', 'icon', 'color', 'scripts'];

export function newScriptId(seed) {
    const c = globalThis.crypto;
    if (c && typeof c.randomUUID === 'function') return c.randomUUID();
    const t = seed !== undefined ? String(seed) : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    return `st-agent-${t}`;
}

export function normButton(b) {
    return {
        name: String((b && b.name) || ''),
        visible: !!(b && b.visible),
    };
}

/** 归一成一个 Script.parse 不会丢字段的对象；保留调用方给的额外字段（例如 future 版本加的键） */
export function normScript(raw = {}) {
    const out = {
        type: 'script',
        enabled: raw.enabled !== undefined ? !!raw.enabled : false,
        name: String(raw.name ?? ''),
        id: String(raw.id || newScriptId()),
        content: String(raw.content ?? ''),
        info: String(raw.info ?? ''),
        button: {
            enabled: raw.button && raw.button.enabled !== undefined ? !!raw.button.enabled : true,
            buttons: Array.isArray(raw.button && raw.button.buttons) ? raw.button.buttons.map(normButton) : [],
        },
        data: raw.data && typeof raw.data === 'object' && !Array.isArray(raw.data) ? { ...raw.data } : {},
        export_with: {
            data: !(raw.export_with && raw.export_with.data === false),
            button: !(raw.export_with && raw.export_with.button === false),
        },
    };
    for (const [k, v] of Object.entries(raw)) {
        if (!(k in out) && k !== 'type' && v !== undefined) out[k] = v;
    }
    return out;
}

export function normFolder(raw = {}) {
    const out = {
        type: 'folder',
        enabled: raw.enabled !== undefined ? !!raw.enabled : true,
        name: String(raw.name ?? ''),
        id: String(raw.id || newScriptId()),
        icon: String(raw.icon || 'fa-solid fa-folder'),
        color: String(raw.color ?? ''),
        scripts: Array.isArray(raw.scripts) ? raw.scripts.map(normTree) : [],
    };
    for (const [k, v] of Object.entries(raw)) {
        if (!(k in out) && k !== 'type' && v !== undefined) out[k] = v;
    }
    return out;
}

export function normTree(node) {
    if (!node || typeof node !== 'object') return null;
    return node.type === 'folder' ? normFolder(node) : normScript(node);
}

export function normTrees(list) {
    return (Array.isArray(list) ? list : []).map(normTree).filter(Boolean);
}

export function isFolder(node) {
    return !!node && node.type === 'folder';
}

export function flattenScripts(trees, { includeDisabled = true } = {}) {
    const out = [];
    const walk = list => {
        for (const node of list || []) {
            if (isFolder(node)) walk(node.scripts);
            else if (node && (includeDisabled || node.enabled)) out.push(node);
        }
    };
    walk(trees);
    return out;
}

export function countTree(trees) {
    let scripts = 0;
    let folders = 0;
    const walk = list => {
        for (const node of list || []) {
            if (isFolder(node)) { folders += 1; walk(node.scripts); }
            else scripts += 1;
        }
    };
    walk(trees);
    return { scripts, folders, total: scripts + folders };
}

/** 路径可以是 'A/B/脚本名' 或 ['A','B','脚本名']；末段匹配脚本/文件夹，前面匹配文件夹链 */
export function parsePath(path) {
    if (Array.isArray(path)) return path.map(String).filter(Boolean);
    return String(path || '').split('/').map(s => s.trim()).filter(Boolean);
}

export function matchNode(node, ref = {}) {
    if (!node) return false;
    if (ref.id && String(node.id) === String(ref.id)) return true;
    if (!ref.id && ref.name && String(node.name) === String(ref.name)) return true;
    return false;
}

/**
 * 定位脚本。
 * @returns {{script:object, path:string[], index:number, parent:object[]|null}|null}
 */
export function findScript(trees, ref = {}) {
    const segs = parsePath(ref.path);
    const leaf = ref.id || ref.name || segs[segs.length - 1];
    const folderPath = segs.length ? segs.slice(0, -1) : [];
    const walk = (list, parents, path) => {
        for (let i = 0; i < (list || []).length; i++) {
            const node = list[i];
            if (!node) continue;
            if (isFolder(node)) {
                if (folderPath.length && node.name !== folderPath[parents.length]) continue;
                const hit = walk(node.scripts, [...parents, node], [...path, node.name]);
                if (hit) return hit;
                continue;
            }
            if (ref.id) {
                if (String(node.id) === String(ref.id)) return { script: node, path: [...path, node.name], index: i, parent: list, parents };
                continue;
            }
            if (node.name !== leaf) continue;
            if (folderPath.length) {
                const names = parents.map(p => p.name);
                if (names.length !== folderPath.length || names.some((n, k) => n !== folderPath[k])) continue;
            }
            return { script: node, path: [...path, node.name], index: i, parent: list, parents };
        }
        return null;
    };
    return walk(trees, [], []);
}

export function findFolder(trees, ref = {}) {
    const segs = parsePath(ref.path || ref.name);
    if (ref.id) {
        let hit = null;
        const walk = list => (list || []).forEach(n => {
            if (hit) return;
            if (isFolder(n)) {
                if (String(n.id) === String(ref.id)) { hit = n; return; }
                walk(n.scripts);
            }
        });
        walk(trees);
        return hit;
    }
    let cursor = trees;
    let node = null;
    for (const seg of segs) {
        node = (cursor || []).find(n => isFolder(n) && n.name === seg) || null;
        if (!node) return null;
        cursor = node.scripts;
    }
    return node;
}

/** 确保路径上的文件夹都存在（默认 enabled=true），返回 [trees, folder] */
export function ensureFolderPath(trees, path, { icon, color } = {}) {
    const segs = parsePath(path);
    let cursor = trees;
    let node = null;
    for (const seg of segs) {
        node = (cursor || []).find(n => isFolder(n) && n.name === seg) || null;
        if (!node) {
            node = normFolder({ name: seg, icon, color, enabled: true });
            cursor.push(node);
        }
        cursor = node.scripts;
    }
    return node;
}

/**
 * 新建或更新脚本。只覆盖 patch 里显式给出的字段（不再用默认值覆盖已有 button/data/info）。
 * @returns {{trees:object[], script:object, created:boolean, path:string[]}}
 */
export function upsertScript(trees, patch = {}, opts = {}) {
    const ref = { id: opts.id || patch.id, name: opts.name || patch.name, path: opts.path || patch.path };
    const found = ref.id || ref.name || ref.path ? findScript(trees, ref) : null;
    if (found) {
        const next = { ...found.script };
        for (const [k, v] of Object.entries(patch)) {
            if (v === undefined || k === 'type' || k === 'path' || k === 'folder') continue;
            if (k === 'button' && v && typeof v === 'object') {
                next.button = {
                    enabled: v.enabled !== undefined ? !!v.enabled : (next.button && next.button.enabled !== false),
                    buttons: Array.isArray(v.buttons) ? v.buttons.map(normButton) : (next.button && next.button.buttons) || [],
                };
            } else if (k === 'export_with' && v && typeof v === 'object') {
                next.export_with = {
                    data: v.data !== undefined ? !!v.data : (next.export_with && next.export_with.data !== false),
                    button: v.button !== undefined ? !!v.button : (next.export_with && next.export_with.button !== false),
                };
            } else {
                next[k] = v;
            }
        }
        next.id = found.script.id || next.id;
        found.parent[found.index] = normScript(next);
        return { trees, script: found.parent[found.index], created: false, path: found.path };
    }
    const fields = { ...patch, id: patch.id || newScriptId() };
    delete fields.folder;
    delete fields.path;
    const script = normScript(fields);
    if (opts.folder || patch.folder) {
        const folder = ensureFolderPath(trees, opts.folder || patch.folder);
        folder.scripts.push(script);
        return { trees, script, created: true, path: [...parsePath(opts.folder || patch.folder), script.name] };
    }
    trees.push(script);
    return { trees, script, created: true, path: [script.name] };
}

export function removeScript(trees, ref = {}) {
    const found = findScript(trees, ref);
    if (!found) return { trees, removed: null };
    const [removed] = found.parent.splice(found.index, 1);
    return { trees, removed };
}

/** 把脚本从原位置摘下，放进目标文件夹（不存在就建），保持同一对象（id 不变） */
export function moveScript(trees, ref = {}, destFolder) {
    const found = findScript(trees, ref);
    if (!found) throw new Error(`没有找到脚本：${ref.id || ref.name || ref.path || '(未指定)'}`);
    const [script] = found.parent.splice(found.index, 1);
    if (destFolder) {
        const folder = ensureFolderPath(trees, destFolder);
        folder.scripts.push(script);
        return { trees, script, path: [...parsePath(destFolder), script.name] };
    }
    trees.push(script);
    return { trees, script, path: [script.name] };
}

export function duplicateScript(trees, ref = {}, { name, folder } = {}) {
    const found = findScript(trees, ref);
    if (!found) throw new Error(`没有找到脚本：${ref.id || ref.name || ref.path || '(未指定)'}`);
    const copy = normScript({ ...found.script, id: newScriptId(), name: name || `${found.script.name} 副本` });
    if (folder) ensureFolderPath(trees, folder).scripts.push(copy);
    else found.parent.splice(found.index + 1, 0, copy);
    return { trees, script: copy };
}

/** 层级摘要（给 script.list / 面板） */
export function describeTree(trees, { contentLimit = 0 } = {}) {
    const rows = [];
    const walk = (list, depth, parentPath) => {
        for (const node of list || []) {
            if (isFolder(node)) {
                rows.push({ kind: 'folder', depth, name: node.name, id: node.id, enabled: !!node.enabled, count: countTree(node.scripts), path: [...parentPath, node.name] });
                walk(node.scripts, depth + 1, [...parentPath, node.name]);
            } else {
                rows.push({
                    kind: 'script',
                    depth,
                    name: node.name,
                    id: node.id,
                    enabled: !!node.enabled,
                    chars: String(node.content || '').length,
                    buttons: (node.button && node.button.buttons || []).map(b => b.name),
                    path: [...parentPath, node.name],
                    ...(contentLimit > 0 ? { preview: String(node.content || '').slice(0, contentLimit) } : {}),
                });
            }
        }
    };
    walk(trees, 0, []);
    return rows;
}

export function pathOfScript(trees, id) {
    let found = null;
    const walk = (list, path) => {
        for (const node of list || []) {
            if (isFolder(node)) walk(node.scripts, [...path, node.name]);
            else if (String(node.id) === String(id)) found = [...path, node.name];
        }
    };
    walk(trees, []);
    return found;
}

/**
 * 解析导入 JSON：兼容 JSR 原生导出（单对象 / 数组）、{scripts:[...]}、旧版 {type:'script', value:{...}}。
 * 返回 {trees, warnings}
 */
export function parseScriptImport(input) {
    let data = input;
    if (typeof input === 'string') {
        const text = input.trim();
        if (!text) throw new Error('导入内容为空');
        try { data = JSON.parse(text); } catch (e) { throw new Error(`不是合法 JSON：${e.message}`); }
    }
    const warnings = [];
    let raw = [];
    if (Array.isArray(data)) raw = data;
    else if (data && Array.isArray(data.scripts)) raw = data.scripts;
    else if (data && data.type === 'script' && data.value) raw = [{ ...data.value, type: 'script' }];
    else if (data && typeof data === 'object') raw = [data];
    else throw new Error('无法识别的脚本 JSON 结构（要 JSR 脚本数组或单个 Script 对象）');

    const trees = [];
    for (const item of raw) {
        if (!item || typeof item !== 'object') continue;
        if (item.type === 'folder' || (Array.isArray(item.scripts) && item.type !== 'script')) {
            trees.push(normFolder(item));
        } else if (item.type === 'folder' && item.value) {
            trees.push(normFolder({ ...item.value, type: 'folder' }));
        } else {
            const { type, value, ...rest } = item;
            if (value && typeof value === 'object' && !Array.isArray(value)) trees.push(normScript({ ...value, type: 'script' }));
            else trees.push(normScript({ ...rest, type: 'script' }));
        }
    }
    return { trees, warnings };
}

export function exportScripts(trees, { ids } = {}) {
    const set = Array.isArray(ids) && ids.length ? new Set(ids.map(String)) : null;
    const clone = node => {
        if (isFolder(node)) return { ...normFolder(node), scripts: (node.scripts || []).map(clone).filter(Boolean) };
        if (set && !set.has(String(node.id)) && !set.has(String(node.name))) return null;
        return normScript(node);
    };
    const out = (trees || []).map(clone).filter(Boolean);
    return out;
}