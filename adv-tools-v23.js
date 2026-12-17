/**
 * v1.50 双端控制层工具：把「酒馆（SillyTavern 1.19.x）」与「酒馆助手（JS-Slash-Runner 4.13.x）」
 * 真正接成一条可诊断、可降级、可全量操作的通路。
 *
 * 新增的 12 个工具：
 *   st.probe        —— 一次看清两端版本 / 能力缺口 / 每个域走哪条通道 / 脚本总闸与绑定条目健康度
 *   th.api          —— 列出酒馆助手暴露的全部函数（按域分组、标风险、标缺失）
 *   th.call         —— 白名单内的通用调用口（覆盖 JSR 全部 API，危险函数必须 confirm）
 *   script.move / duplicate / export / import / enable / buttons —— 脚本树的完整生命周期
 *   chat.setMany    —— 一次改多条楼层（走 setChatMessages，只刷新受影响楼层）
 *   var.patch       —— 按路径合并变量（MVU 的 stat_data 深路径也能写）
 *   world.export / world.import —— 世界书 JSON 往返（保留绑定条目）
 */
import { probe, thApi, thCall, thSoft, thFnList, jsonSafe, thRisk, eventCatalog, waitTavernHelper } from './adv-lib-compat.js';
import { CAP_GROUPS } from './adv-lib-compat-pure.js';
import {
    scriptOverview, moveScriptInScope, duplicateScriptInScope, setScriptButtons,
    importScripts, exportScriptTree, setScopeEnabled, scopeEnabled, listScripts,
} from './adv-lib-scripts.js';
import { setMessages } from './adv-lib-core.js';
import { exportWorldbookEntity, importWorldbookEntity } from './adv-lib-world.js';

const bool = v => v === true || v === 'true' || v === 1 || v === '1';
const num = v => {
    const n = Number(v);
    return Number.isFinite(n) ? n : undefined;
};
const splitList = v => (Array.isArray(v) ? v : String(v || '').split(/[,，\s]+/)).map(s => String(s).trim()).filter(Boolean);

function parseObj(v, name) {
    if (v === undefined || v === null || v === '') return undefined;
    if (typeof v === 'object') return v;
    try { return JSON.parse(String(v)); } catch (e) { throw new Error(`${name} 不是合法 JSON：${e.message}`); }
}

function scopeArgs(a, prefix = '') {
    const p = k => a[prefix ? prefix + k[0].toUpperCase() + k.slice(1) : k];
    return {
        scope: p('scope') || 'global',
        character: p('character'),
        preset: p('preset'),
        worldbook: p('worldbook'),
    };
}

/** 把「scope 四件套」压成一行文案，给错误与提示用 */
function scopeLabel(s = {}) {
    if (s.scope === 'character') return `角色卡 ${s.character || '(当前)'}`;
    if (s.scope === 'preset') return `预设 ${s.preset || '(当前)'}`;
    if (s.scope === 'worldbook') return `世界书 ${s.worldbook || '(未指定)'}`;
    return '全局';
}

export const TOOLS = [
    {
        name: 'st.probe',
        kind: 'read',
        desc: '双端自检（装完/升级后先跑这个）：酒馆版本与 gitRevision、酒馆助手版本与**逐函数能力缺口**、当前上下文原生能力（variables.local / constants.unset / deleteMessage / getPresetManager…）、每个域实际走哪条通道（TH → 原生 → REST → DOM）、四个作用域的脚本总闸与 JSR 绑定条目健康度、世界书里是否有重复绑定条目。返回里的 warnings 是可直接照做的修复项。',
        params: {
            fresh: 'boolean 可选，强制重新拉 /version（默认 30 秒缓存）',
            wait: 'number 可选，等酒馆助手初始化的毫秒数，默认 2500',
            worldbooks: 'string 可选，逗号分隔的世界书名：额外检查这些书的 JSR 脚本绑定条目',
            scripts: 'boolean 可选，默认 true；false 则跳过脚本作用域扫描',
        },
        run: async a => {
            const wait = num(a.wait);
            const p = await probe({ fresh: bool(a.fresh), wait: wait === undefined ? 2500 : wait });
            const warnings = [...(p.notes || [])];
            let scripts = null;
            if (a.scripts !== false && a.scripts !== 'false') {
                try {
                    scripts = await scriptOverview({ worldbooks: splitList(a.worldbooks) });
                    if (scripts.warnings?.length) warnings.push(...scripts.warnings);
                } catch (err) {
                    warnings.push(`脚本扫描失败：${err.message}`);
                }
            }
            const cap = p.jsr.caps || {};
            const missing = (cap.missing || []).slice(0, 40);
            return {
                ok: p.ok,
                st: {
                    version: p.st.pkgVersion,
                    revision: p.st.gitRevision ? String(p.st.gitRevision).slice(0, 12) : null,
                    branch: p.st.gitBranch,
                    commit_date: p.st.commitDate,
                    baseline: p.verdict.st.baseline,
                },
                jsr: p.jsr.installed ? {
                    version: p.jsr.version,
                    methods: p.jsr.methods,
                    core: cap.core,
                    missing_count: (cap.missing || []).length,
                    missing,
                    domains_with_gaps: Object.entries(cap.groups || {}).filter(([, g]) => !g.ok).map(([k, g]) => `${k}(${g.present}/${g.total})`),
                } : { installed: false, hint: '脚本树 / 世界书脚本绑定 / 预设脚本 / 正则语义化都需要 JS-Slash-Runner 4.x' },
                channels: Object.fromEntries(Object.entries(p.channels || {}).map(([k, v]) => [k, { primary: v.primary, degraded: v.degraded, order: v.channels }])),
                features: p.features,
                events: (() => { const e = eventCatalog(); return { source: e.source, count: Object.keys(e.tavern).length }; })(),
                scripts,
                warnings: [...new Set(warnings)],
                hint: warnings.length ? '按 warnings 逐条修；修完再跑一次 st.probe 复核' : '两端通道齐备，可以开始操作',
            };
        },
    },
    {
        name: 'th.api',
        kind: 'read',
        desc: '列出「酒馆助手」TavernHelper 暴露的全部函数：按域分组（character / chat_message / variables / worldbook / preset / script / regex / inject / generate / import / extension / event / slash…），标出哪些函数这个版本没有（缺口），并给出风险等级（read / write / dangerous）。写脚本前用它确认能调什么，比猜 API 可靠。',
        params: {
            domain: 'string 可选，只看某个域（见返回的 domains）',
            risk: 'string 可选：read / write / dangerous，只看某一档',
            filter: 'string 可选，函数名包含该子串',
        },
        run: async a => {
            const api = thApi();
            if (!api) return { ok: false, installed: false, hint: '未检测到酒馆助手；先装 JS-Slash-Runner 4.x' };
            const domain = String(a.domain || '').trim();
            const filter = String(a.filter || '').trim().toLowerCase();
            const wantRisk = String(a.risk || '').trim();
            const rows = [];
            for (const [d, funcs] of Object.entries(CAP_GROUPS)) {
                if (domain && d !== domain) continue;
                for (const fn of funcs) {
                    if (filter && !fn.toLowerCase().includes(filter)) continue;
                    const risk = thRisk(fn);
                    if (wantRisk && risk !== wantRisk) continue;
                    rows.push({ domain: d, fn, present: typeof api[fn] === 'function', risk });
                }
            }
            const extra = thFnList().filter(fn => !Object.values(CAP_GROUPS).some(list => list.includes(fn)));
            return {
                ok: true,
                version: (() => { try { return api.getTavernHelperVersion?.() ?? null; } catch { return null; } })(),
                domains: Object.keys(CAP_GROUPS),
                count: rows.length,
                functions: rows.slice(0, 400),
                ungated_extras: extra.slice(0, 80),
                note: extra.length ? 'ungated_extras 是本版新增、注册表还没收录的函数（可以照样用 th.call 调）' : undefined,
            };
        },
    },
    {
        name: 'th.call',
        kind: 'write',
        desc: '通用调用口：直接调「酒馆助手」的任意 TavernHelper 函数，args 是参数数组 JSON（如 ["角色名"] 或 [{"type":"global"}]）。用于覆盖 st-agent 还没封装成工具的能力（injectPrompts / generateRaw / importRawCharacter / getChatHistoryDetail / playAudio…）。风险分级：read 直接跑；write 直接跑；dangerous（删角色 / 删预设 / 装扩展 / 停生成 / replaceWorldbook…）必须 confirm:true。返回结果做了 JSON 安全化与截断，不会把函数/循环引用塞爆上下文。',
        params: {
            fn: 'string 必填，TavernHelper 函数名（先用 th.api 查）',
            args: 'string 必填，JSON 数组，如 ["in_use"]；无参传 []',
            confirm: 'boolean 可选，dangerous 函数必须 true',
        },
        run: async a => {
            const fn = String(a.fn || '').trim();
            if (!fn) throw new Error('需要 fn');
            const args = parseObj(a.args, 'args') ?? [];
            if (!Array.isArray(args)) throw new Error('args 必须是 JSON 数组，例如 ["name"] 或 [{ "type": "global" }]');
            const risk = thRisk(fn);
            if (risk === 'dangerous' && !bool(a.confirm)) {
                return { ok: false, blocked: true, fn, risk, hint: '这是危险操作（会删除/覆盖/安装/停生成）。确认要执行时传 confirm:true' };
            }
            const value = await thCall(fn, args);
            const safe = jsonSafe(value);
            const text = typeof safe === 'string' ? safe : JSON.stringify(safe);
            return {
                ok: true, fn, risk,
                bytes: text.length,
                value: text.length > 20000 ? `${text.slice(0, 20000)}…(截断，共 ${text.length} 字符)` : safe,
            };
        },
    },
    /* ------------------------------ 脚本树生命周期 ------------------------------ */
    {
        name: 'script.move',
        kind: 'write',
        desc: '把脚本移动到别的文件夹或另一个作用域（global ⇄ character ⇄ preset ⇄ worldbook），id 不变、data/按钮跟着走。from / to 是「作用域四件套」：可以直接给平铺参数（fromScope / fromCharacter / fromWorldbook / toScope…），也可以给 from / to 的 JSON 对象。目标作用域不存在会自动建；目标总闸没开会自动打开。',
        params: {
            id: 'string 脚本 id（优先）',
            name: 'string 脚本名',
            path: 'string 可选，源路径（文件夹/脚本名）',
            folder: 'string 可选，目标文件夹路径（留空=根目录）',
            fromScope: 'global / preset / character / worldbook，默认 global',
            fromCharacter: 'string 可选', fromPreset: 'string 可选', fromWorldbook: 'string 可选',
            toScope: 'global / preset / character / worldbook，默认同 fromScope',
            toCharacter: 'string 可选', toPreset: 'string 可选', toWorldbook: 'string 可选',
            from: 'string 可选，JSON：{"scope":"character","character":"x.png"}',
            to: 'string 可选，JSON：{"scope":"worldbook","worldbook":"书"}',
        },
        run: async a => {
            const from = parseObj(a.from, 'from') || scopeArgs(a, 'from');
            const to = parseObj(a.to, 'to') || scopeArgs(a, 'to');
            return moveScriptInScope({ from, to, id: a.id, name: a.name, path: a.path, folder: a.folder });
        },
    },
    {
        name: 'script.duplicate',
        kind: 'write',
        desc: '复制一个脚本（新 id、可改名、可放进目标文件夹）。用于「主脚本 + 变体」或把全局脚本复制进某张卡。',
        params: {
            id: 'string 源脚本 id（优先）', name: 'string 源脚本名',
            newName: 'string 可选，副本名（默认「原名 副本」）',
            folder: 'string 可选，目标文件夹路径',
            scope: 'global / preset / character / worldbook，默认 global',
            character: 'string 可选', preset: 'string 可选', worldbook: 'string 可选',
        },
        run: a => duplicateScriptInScope({ ...scopeArgs(a), id: a.id, name: a.name, newName: a.newName, folder: a.folder }),
    },
    {
        name: 'script.export',
        kind: 'read',
        desc: '导出脚本树为 JSR 原生 JSON（可直接粘回酒馆助手的「导入脚本」）。可只导指定 ids；文件夹结构原样保留。',
        params: {
            ids: 'string 可选，逗号分隔的脚本 id / 名字；留空导全部',
            scope: 'global / preset / character / worldbook，默认 global',
            character: 'string 可选', preset: 'string 可选', worldbook: 'string 可选',
        },
        run: async a => {
            const r = await exportScriptTree({ ...scopeArgs(a), ids: splitList(a.ids) });
            const json = JSON.stringify(r.scripts, null, 2);
            return { ok: true, scope: r.scope, count: r.scripts.length, chars: json.length, json };
        },
    },
    {
        name: 'script.import',
        kind: 'write',
        desc: '导入 JSR 脚本 JSON（单个 Script / 数组 / {scripts:[...]} / 旧版 {type:"script",value:{...}} 都吃）。默认合并（同 id 覆盖，其余追加）；replace:true 先清空该作用域。会自动打开作用域总闸。',
        params: {
            json: 'string 必填，脚本 JSON 文本',
            scope: 'global / preset / character / worldbook，默认 global',
            character: 'string 可选', preset: 'string 可选', worldbook: 'string 可选',
            replace: 'boolean 可选，默认 false',
        },
        run: a => {
            if (a.json === undefined || a.json === '') throw new Error('需要 json');
            return importScripts({ ...scopeArgs(a), json: a.json, replace: bool(a.replace) });
        },
    },
    {
        name: 'script.enable',
        kind: 'write',
        desc: '开关某个作用域的「脚本总闸」：global（全局脚本）、character（某张卡的角色卡脚本）、preset（某份预设的脚本）、worldbook（某本书的脚本）。脚本写进去了却不执行，十有八九是这里没开。返回完整 enabled_map，便于核对。',
        params: {
            scope: 'global / preset / character / worldbook，默认 global',
            enabled: 'boolean 默认 true',
            character: 'string 可选，头像/角色名/索引',
            preset: 'string 可选，预设名',
            worldbook: 'string 必填（scope=worldbook）',
        },
        run: a => setScopeEnabled({ ...scopeArgs(a), enabled: a.enabled === undefined ? true : bool(a.enabled) }),
    },
    {
        name: 'script.buttons',
        kind: 'write',
        desc: '设置脚本按钮（酒馆助手脚本的 button 区）：buttons 是 [{ "name": "...", "visible": false }]，enabled 控制按钮区整体显示。不传 buttons 只切 enabled。用于让脚本在聊天里露出一排可点按钮。',
        params: {
            id: 'string 脚本 id（优先）', name: 'string 脚本名',
            buttons: 'string 可选，JSON 数组 [{name,visible}]',
            enabled: 'boolean 可选',
            scope: 'global / preset / character / worldbook，默认 global',
            character: 'string 可选', preset: 'string 可选', worldbook: 'string 可选',
        },
        run: a => setScriptButtons({
            ...scopeArgs(a), id: a.id, name: a.name,
            buttons: parseObj(a.buttons, 'buttons'),
            enabled: a.enabled === undefined ? undefined : bool(a.enabled),
        }),
    },
    /* ------------------------------ 楼层 / 变量 / 世界书 ------------------------------ */
    {
        name: 'chat.setMany',
        kind: 'write',
        desc: '批量改楼层：一次 setChatMessages 改多条（走酒馆助手时只刷新受影响的楼层，不会整屏重绘；没有 JSR 时退回原生）。items 是 JSON 数组，每项 { id | message_id, message?, name?, role?, is_hidden?, data?, extra? }。refresh 可选 none / affected / all。',
        params: {
            items: 'string 必填，JSON 数组：[{id:3, message:"新文本"}]',
            refresh: 'string 可选，none / affected / all，默认 affected',
        },
        run: a => {
            const items = parseObj(a.items, 'items');
            if (!Array.isArray(items) || !items.length) throw new Error('items 必须是非空 JSON 数组');
            return setMessages({ items, refresh: a.refresh || 'affected' });
        },
    },
    {
        name: 'var.patch',
        kind: 'write',
        desc: '按路径深合并变量（MVU / stat_data 友好）：scope=message 时写当前楼层的 swipe 变量，chat 写聊天级，global 写全局，character 写角色卡级。path 支持 a.b.0.c 这样的深路径；value 是 JSON（对象/数组/数字/布尔/字符串都行）。走酒馆助手的 insertOrAssignVariables / updateVariablesWith，事件与 MVU 都能感知。',
        params: {
            scope: 'message / chat / global / character，默认 message',
            path: 'string 可选，深路径，如 stat_data.好感度；留空=整表合并',
            value: 'string 必填，JSON 值',
            id: 'number 可选，message 作用域的楼层 id，默认最后一楼',
        },
        run: async a => {
            const value = parseObj(a.value, 'value') ?? a.value;
            const path = String(a.path || '').trim();
            const scope = String(a.scope || 'message');
            const type = scope === 'message' ? 'message' : scope;
            const id = num(a.id);
            const apply = old => {
                const base = old && typeof old === 'object' ? old : {};
                if (!path) {
                    if (value && typeof value === 'object' && !Array.isArray(value)) return { ...base, ...value };
                    return value;
                }
                const clone = JSON.parse(JSON.stringify(base));
                const parts = path.split('.').filter(Boolean);
                let cur = clone;
                for (let i = 0; i < parts.length - 1; i++) {
                    const k = parts[i];
                    if (!cur[k] || typeof cur[k] !== 'object') cur[k] = /^\d+$/.test(parts[i + 1]) ? [] : {};
                    cur = cur[k];
                }
                cur[parts[parts.length - 1]] = value;
                return clone;
            };
            const opt = type === 'message' ? { type, message_id: id ?? -1 } : { type };
            if (thApi()?.updateVariablesWith) {
                const ok = await thSoft('updateVariablesWith', [apply, opt]);
                if (ok !== null) return { ok: true, scope, path: path || '(root)', channel: 'tavern_helper', value: jsonSafe(apply({})) };
            }
            // 原生兜底：没有 JSR 时整表读 → 合并 → 逐顶层 key 写回（MVU 的 stat_data 就是顶层 key）
            const core = await import('./adv-lib-core.js');
            const current = core.readVar(type, '', id) || {};
            const next = apply(current);
            if (!next || typeof next !== 'object' || Array.isArray(next)) {
                core.writeVar(type, 'value', next, id);
            } else {
                for (const [k, v] of Object.entries(next)) core.writeVar(type, k, v, id);
            }
            return { ok: true, scope, path: path || '(root)', channel: 'st-chat', value: jsonSafe(next) };
        },
    },
    {
        name: 'world.export',
        kind: 'read',
        desc: '把一本世界书导出成 JSON（条目字段已归一到 ST 1.19.1 全字段，含语义化的 strategy/recursion/effect）。默认不含 JSR 绑定条目，但会在 binding 里报告它的存在与脚本数。可直接喂给 world.import。',
        params: { name: 'string 必填，世界书名' },
        run: async a => {
            const r = await exportWorldbookEntity(a.name);
            const json = JSON.stringify({ name: r.name, entries: r.entries }, null, 2);
            return { ok: true, name: r.name, count: r.entries.length, binding: r.binding, chars: json.length, json };
        },
    },
    {
        name: 'world.import',
        kind: 'write',
        desc: '从 JSON 导入世界书条目：默认 append（追加，uid 冲突自动换号），replace:true 先清空原有条目再写。JSR 绑定条目永远保留（不会被导入内容冲掉）。',
        params: {
            name: 'string 必填，世界书名（不存在会新建）',
            json: 'string 必填，条目数组或 {"entries":[...]}',
            mode: 'string 可选，append / replace，默认 append',
        },
        run: a => {
            if (!a.json) throw new Error('需要 json');
            return importWorldbookEntity({ name: a.name, json: a.json, mode: a.mode || 'append' });
        },
    },
];