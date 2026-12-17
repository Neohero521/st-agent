/**
 * 酒馆助手脚本文件夹整理工具（script.folder）。
 */
import { getContext } from '../../../extensions.js';
import { reg } from './v20-catalog-a.js';

import { readScripts, writeScripts } from './adv-lib-scripts.js';

const c = () => getContext();

function cardOf(nameOrAvatar) {
    const list = c()?.characters ?? [];
    if (!nameOrAvatar) return list[c()?.characterId] || null;
    return list.find(x => x && (x.name === nameOrAvatar || x.avatar === nameOrAvatar)) || null;
}

function flatten(node, out = []) {
    for (const item of node || []) {
        if (!item) continue;
        if (item.type === 'folder') flatten(item.scripts, out);
        else out.push(item);
    }
    return out;
}

export const TOOLS = [
    {
        name: 'script.folder',
        kind: 'write',
        desc: '酒馆助手脚本树的文件夹（folder）操作：建文件夹、把脚本移进/移出文件夹、删空文件夹、列整棵树的层级。此前只能读脚本列表、没法建 folder，写整套卡时脚本只能平铺。',
        params: {
            action: "list|create|move|remove 默认 list",
            name: 'string 文件夹名',
            id: 'string 文件夹 id（与 name 二选一）',
            scriptName: 'string move 时要移动的脚本名',
            scriptId: 'string move 时要移动的脚本 id',
            icon: 'string 图标，默认 fa-solid fa-folder',
            color: 'string 颜色',
            card: 'string 角色名或头像（可空=当前角色）',
        },
        run: async a => {
            const card = cardOf(a.card);
            if (!card) throw new Error('拿不到角色卡：先打开一张卡');
            // 读：走 adv-lib-scripts（当前卡会从 JSR 的 script store 读，避免读到过期的 extension 字段）
            const tree = JSON.parse(JSON.stringify(await readScripts({ scope: 'character', character: card.avatar })));
            const action = String(a.action || 'list');

            const walk = (nodes, parent) => {
                for (const n of nodes || []) {
                    if (n?.type === 'folder') walk(n.scripts, n);
                }
            };

            const layout = () => {
                const lines = [];
                const dump = (nodes, depth) => {
                    for (const n of nodes || []) {
                        if (n?.type === 'folder') {
                            lines.push(`${'  '.repeat(depth)}📁 ${n.name}（${(n.scripts || []).length} 项）`);
                            dump(n.scripts, depth + 1);
                        } else {
                            lines.push(`${'  '.repeat(depth)}📄 ${n.name}${n.enabled === false ? '（停用）' : ''}`);
                        }
                    }
                };
                dump(tree, 0);
                return lines;
            };

            const findFolder = nodes => {
                for (const n of nodes || []) {
                    if (n?.type === 'folder' && ((a.id && n.id === a.id) || (a.name && n.name === String(a.name)))) return n;
                    if (n?.type === 'folder') {
                        const deep = findFolder(n.scripts);
                        if (deep) return deep;
                    }
                }
                return null;
            };

            const takeScript = root => {
                let found = null;
                const scan = nodes => {
                    for (let i = 0; i < nodes.length; i++) {
                        const n = nodes[i];
                        if (!n) continue;
                        if (n.type === 'folder') { scan(n.scripts); continue; }
                        if ((a.scriptId && n.id === a.scriptId) || (a.scriptName && n.name === String(a.scriptName))) {
                            found = n; nodes.splice(i, 1); return;
                        }
                    }
                };
                scan(root);
                return found;
            };

            if (action === 'list') {
                return { ok: true, folders: [], tree: layout(), scripts: flatten(tree).length, note: '📁 是 folder，📄 是脚本' };
            }

            if (action === 'create') {
                if (!a.name && !a.id) throw new Error('create 需要 name');
                if (findFolder(tree)) return { ok: true, existed: true, tree: layout() };
                tree.push({
                    type: 'folder',
                    enabled: true,
                    name: String(a.name),
                    id: a.id || `folder-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
                    icon: a.icon || 'fa-solid fa-folder',
                    color: a.color,
                    scripts: [],
                });
            } else if (action === 'move') {
                const folder = findFolder(tree);
                if (!folder) throw new Error(`没找到文件夹：${a.name || a.id}`);
                const script = takeScript(tree);
                if (!script) throw new Error(`没找到脚本：${a.scriptName || a.scriptId}`);
                folder.scripts = folder.scripts || [];
                folder.scripts.push(script);
            } else if (action === 'remove') {
                const idxOf = nodes => nodes.findIndex(n => n?.type === 'folder' && ((a.id && n.id === a.id) || (a.name && n.name === String(a.name))));
                const strip = nodes => {
                    const i = idxOf(nodes);
                    if (i >= 0) {
                        const folder = nodes[i];
                        if ((folder.scripts || []).length) throw new Error(`文件夹非空（${folder.scripts.length} 项），先 move 出来再删`);
                        nodes.splice(i, 1);
                        return true;
                    }
                    for (const n of nodes) if (n?.type === 'folder' && strip(n.scripts)) return true;
                    return false;
                };
                if (!strip(tree)) throw new Error(`没找到文件夹：${a.name || a.id}`);
            } else {
                throw new Error(`action 只能是 list / create / move / remove，收到 ${action}`);
            }

            // v1.50：与 script.upsert 同一条通道（当前卡走 JSR replaceScriptTrees，其余卡走写卡通道）
            const w = await writeScripts({ scope: 'character', character: card.avatar }, tree);
            return { ok: true, action, tree: layout(), scripts: flatten(tree).length, channel: w.channel };
        },
    },
];
