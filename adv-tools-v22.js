/**
 * MVU 变量系统 + EJS 多阶段人设：生成器与审计工具（v1.14）
 *
 * 设计来源：写卡器 v329.59 的 MVU 双引擎与 EJS 实战指南。
 * 核心思路是"模板下沉、AI 只创作内容"：
 *   · MVU 的 6 条固定模板（更新规则 / 输出格式 / 格式强调 / 变量列表 / 占位提醒 / InitVar 框架）
 *     不让模型手写，否则每次写法都不一样、字段名错、position 错，变量系统直接不生效；
 *   · EJS 控制器代码由工具按条件表编译，模型只负责"每档正文到底差在哪"；
 *   · 落盘前统一剥掉 <#escape-ejs> 外层（那只是交付时防执行用的）。
 */

import { setEntry, getEntries, createWorldbook, updateWorldbookWith, createWorldbookEntries } from './adv-lib-world.js';
import { c } from './adv-lib-core.js';

import { charBy, scopedScripts, migrateGlobalRegexesToScoped } from './adv-lib-regex.js';
import { upsertScriptInScope } from './adv-lib-scripts.js';
import { writeCardExtensions, createCharacterCard, rebindCharWorldbooks } from './adv-lib-card.js';





import { editText, editPreview } from './adv-lib-str-edit.js';






// v1.54.1：这两组改成惰性 import。index-sessions → index-boot → index-prompt → tools.js 是一条环，
// 静态 import 会让「先加载 adv-tools-v22」的入口撞上 TOOLS_V22 未初始化的 TDZ 崩（真实酒馆里
// 入口永远是 index.js 所以没炸，但任何测试/工具先摸 v22 就会炸）。惰性 import 把环剪断。
const sessionsApi = () => import('./index-sessions.js');
const goalApi = () => import('./index-goal.js');

export const TOOLS = [
    {
        name: 'script.edit',
        kind: 'write',
        desc: '行级编辑卡内脚本（照 DSH edit：old_string 字面唯一匹配，不整体重写）。给一段真实存在的原文 + 替换文，命中唯一才改；命中多时报 AMBIGUOUS 并列出每处行号，找不到时给最近似的 3 行——照这个提示缩窄再来一次，别整段重输。改完走统一写入通道落盘并回读。',
        params: {
            card: 'string 可选，头像文件名（默认当前角色）',
            id: 'string 可选，脚本 id（优先）',
            name: 'string 可选，脚本名（不含 id 时按名称包含匹配）',
            old_string: 'string 必填，要替换的原文（必须与卡里完全一致，含缩进）',
            new_string: 'string 必填，替换文；空串=删除这段',
            replace_all: 'boolean 可选，默认 false（要求唯一匹配）',
            dry_run: 'boolean 可选，只算不写',
        },
        run: async a => {
            const ctx = c();
            const ch = charBy(a.card || ctx.characterId);
            if (!ch) throw new Error('script.edit 需要一张角色卡（当前没有开卡）');
            const scripts = ((ch.data.extensions || {}).tavern_helper || {}).scripts || [];
            let idx = -1;
            if (a.id) idx = scripts.findIndex(x => x && x.id === a.id);
            if (idx < 0 && a.name) idx = scripts.findIndex(x => x && String(x.name || '').indexOf(a.name) >= 0);
            if (idx < 0) throw new Error(`卡里找不到脚本（id=${a.id || '-'} name=${a.name || '-'}）；现有：${scripts.map(x => (x && x.id) + ':' + (x && x.name)).join(', ')}`);
            const target = scripts[idx];
            const res = editText(target.content, a.old_string, a.new_string, !!a.replace_all, `脚本「${target.name}」`);
            if (!res.ok) return Object.assign({ scope: 'script', card: ch.avatar, script_id: target.id, script_name: target.name }, res);
            const preview = editPreview(target.content, res.content, a.old_string, a.new_string);
            if (a.dry_run) return { ok: true, dry_run: true, scope: 'script', script_name: target.name, replacements: res.replacements, preview };
            scripts[idx] = Object.assign({}, target, { content: res.content });
            const w = await writeCardExtensions(ch.avatar, ext => {
                ext.tavern_helper = ext.tavern_helper || {};
                ext.tavern_helper.scripts = scripts;
                return ext;
            });
            return { ok: true, scope: 'script', card: ch.avatar, script_id: target.id, script_name: target.name, replacements: res.replacements, bytes: res.content.length, channel: w.channel, preview };
        },
    },
    {
        name: 'regex.edit',
        kind: 'write',
        desc: '行级编辑某条正则（findRegex 或 replaceString），同样照 DSH edit 的唯一匹配语义。默认自动判断 old_string 落在哪个字段（两边都命中时报 AMBIGUOUS，请传 field 指定）；scope=card 写卡内正则表，scope=global 写全局正则表。',
        params: {
            card: 'string 可选，头像文件名（scope=card 时用，默认当前角色）',
            id: 'string 可选，正则 id（优先）',
            scriptName: 'string 可选，正则名（不含 id 时匹配）',
            field: 'string 可选，findRegex / replaceString（不传自动判断）',
            scope: 'string 可选，card 默认 / global',
            old_string: 'string 必填',
            new_string: 'string 必填',
            replace_all: 'boolean 可选，默认 false',
            dry_run: 'boolean 可选，只算不写',
        },
        run: async a => {
            const ctx = c();
            const scope = String(a.scope || 'card').toLowerCase();
            const list = scope === 'global'
                ? (Array.isArray(ctx.extensionSettings.regex) ? ctx.extensionSettings.regex.slice() : [])
                : scopedScripts(charBy(a.card || ctx.characterId)).slice();
            let idx = -1;
            if (a.id) idx = list.findIndex(x => x && x.id === a.id);
            if (idx < 0 && a.scriptName) idx = list.findIndex(x => x && String(x.scriptName || '').indexOf(a.scriptName) >= 0);
            if (idx < 0) throw new Error(`找不到正则（id=${a.id || '-'} name=${a.scriptName || '-'} scope=${scope}）`);
            const rx = list[idx];
            const fields = a.field ? [a.field] : ['findRegex', 'replaceString'];
            const tried = fields.map(f => ({ field: f, res: editText(String(rx[f] === undefined ? '' : rx[f]), a.old_string, a.new_string, !!a.replace_all, `正则「${rx.scriptName || rx.id}」的 ${f}`) }));
            const hit = tried.filter(t => t.res.ok || t.res.code === 'AMBIGUOUS');
            if (!hit.length) {
                return { ok: false, code: 'NOT_FOUND', scope, field_attempts: tried.map(t => ({ field: t.field, code: t.res.code })), nearest: tried[0].res.nearest, message: `${a.field ? a.field : 'findRegex/replaceString'} 里都找不到 old_string` };
            }
            if (hit.length > 1 && !a.field) {
                return { ok: false, code: 'AMBIGUOUS_FIELD', scope, message: 'old_string 同时能匹配 findRegex 与 replaceString，请传 field 指定改哪个', fields: hit.map(t => t.field) };
            }
            const t = hit[0];
            if (!t.res.ok) return Object.assign({ scope, field: t.field }, t.res);
            const preview = editPreview(String(rx[t.field]), t.res.content, a.old_string, a.new_string);
            if (a.dry_run) return { ok: true, dry_run: true, scope, field: t.field, replacements: t.res.replacements, preview };
            rx[t.field] = t.res.content;
            if (scope === 'global') {
                ctx.extensionSettings.regex = list;
                await ctx.saveSettingsDebounced?.();
            } else {
                const ch = charBy(a.card || ctx.characterId);
                ch.data.extensions = ch.data.extensions || {};
                ch.data.extensions.regex_scripts = list;
                await writeCardExtensions(ch.avatar, ext => { ext.regex_scripts = list; return ext; });
            }
            return { ok: true, scope, field: t.field, script: rx.scriptName || rx.id, replacements: t.res.replacements, preview };
        },
    },
    {
        name: 'entry.edit',
        kind: 'write',
        desc: '行级编辑世界书条目正文（DSH edit 语义）。按 comment 或 uid 定位条目，old_string 唯一匹配才改；命中多处 / 找不到时返回行号与最近似行。比整条重写好：改一行不会把 AI 写好的长条目重输一遍。',
        params: {
            book: 'string 必填，世界书名',
            comment: 'string 可选，条目名（与 uid 二选一）',
            uid: 'number 可选，条目 uid',
            old_string: 'string 必填',
            new_string: 'string 必填',
            replace_all: 'boolean 可选，默认 false',
            dry_run: 'boolean 可选，只算不写',
        },
        run: async a => {
            if (!a.book) throw new Error('entry.edit 需要 book');
            const got = await getEntries({ name: a.book, limit: 500 });
            const list = got.entries || [];
            let hit = null;
            if (a.uid !== undefined && a.uid !== null && a.uid !== '') hit = list.find(e => Number(e.uid) === Number(a.uid));
            if (!hit && a.comment) hit = list.find(e => String(e.comment || '') === String(a.comment)) || list.find(e => String(e.comment || '').indexOf(a.comment) >= 0);
            if (!hit) throw new Error(`世界书「${a.book}」里找不到条目（uid=${a.uid || '-'} comment=${a.comment || '-'}）`);
            const res = editText(hit.content, a.old_string, a.new_string, !!a.replace_all, `条目「${hit.comment}」`);
            if (!res.ok) return Object.assign({ book: a.book, uid: hit.uid, comment: hit.comment }, res);
            const preview = editPreview(hit.content, res.content, a.old_string, a.new_string);
            if (a.dry_run) return { ok: true, dry_run: true, book: a.book, uid: hit.uid, comment: hit.comment, replacements: res.replacements, preview };
            const out = await setEntry({ name: a.book, uid: hit.uid, comment: hit.comment, content: res.content });
            return { ok: true, book: a.book, uid: out.uid, comment: hit.comment, replacements: res.replacements, bytes: res.content.length, preview };
        },
    },
    {
        name: 'world.bindChar',
        kind: 'write',
        desc: '把世界书绑定到角色卡（写 data.extensions.world 主书 + data.extensions.worlds 副书，走统一 extensions 通道并同步 json_data）。区别于 lb.bindChat（只绑当前聊天）。',
        params: {
            card: 'string 可选，头像/角色名（默认当前角色）',
            primary: 'string 主世界书名',
            additional: 'array 可选，副世界书名数组',
        },
        run: async a => {
            const ch = charBy(a.card || c().characterId);
            if (!ch) throw new Error('没有目标角色卡：world.bindChar 需要 card 或先打开一张卡');
            return rebindCharWorldbooks(ch.avatar, { primary: a.primary, additional: a.additional });
        },
    },
    {
        name: 'world.createBook',
        kind: 'write',
        desc: '新建世界书并可一次写入条目（已存在且有条目时不覆盖，返回 ok:false 而非误删）。条目字段兼容 TavernHelper 风格（strategy/recursion/enabled/position 字符串）与 ST 风格。',
        params: {
            name: 'string 世界书名',
            entries: 'array 可选，条目数组（comment/content/keys/position/constant/depth/order/enabled…）',
        },
        run: async a => createWorldbook(a.name, Array.isArray(a.entries) ? a.entries : []),
    },
    {
        name: 'world.batchEntries',
        kind: 'write',
        desc: '批量追加或整体替换世界书条目。mode=append（默认，uid 冲突自动换新、不覆盖已有）；mode=replace 时用 entries 整体替换该书条目（替换前建议先 world.get 备份）。',
        params: {
            name: 'string 世界书名',
            entries: 'array 条目数组',
            mode: 'string append|replace',
        },
        run: async a => {
            if (String(a.mode || 'append') === 'replace') {
                return updateWorldbookWith(a.name, () => (Array.isArray(a.entries) ? a.entries : []));
            }
            return createWorldbookEntries(a.name, Array.isArray(a.entries) ? a.entries : []);
        },
    },
    {
        name: 'regex.migrateGlobal',
        kind: 'write',
        desc: '把旧版写在全局正则里的同名/同 id 正则迁移进当前卡（卡内 regex_scripts + 自动开 character_allowed_regex 闸），并从全局删除，避免单卡正则污染所有卡。默认 dry_run=true 只预演；确认后传 dry_run:false。适用于把历史遗留的单卡正则从全局表迁回卡内。',
        params: {
            card: 'string 可选，目标卡（默认当前）',
            names: 'array 正则名 scriptName',
            ids: 'array 正则 id',
            dry_run: 'boolean 默认 true',
        },
        run: async a => {
            const ch = charBy(a.card || c().characterId);
            if (!ch) throw new Error('没有目标角色卡：regex.migrateGlobal 需要 card 或先打开一张卡');
            return migrateGlobalRegexesToScoped({ ch, names: a.names, ids: a.ids, dryRun: a.dry_run !== false });
        },
    },
    {
        name: 'char.createV2',
        kind: 'write',
        desc: '新建角色卡（V2 完整卡）：除基础字段外支持 extensions（regex_scripts / tavern_helper.scripts / world 等）随 chara_card_v2 的 json_data 一起落盘，导入导出不丢。默认头像。',
        params: {
            name: 'string 角色名',
            description: 'string',
            personality: 'string',
            scenario: 'string',
            first_mes: 'string 开场白',
            mes_example: 'string',
            creator_notes: 'string',
            system_prompt: 'string',
            post_history_instructions: 'string',
            tags: 'array',
            world: 'string 绑定主世界书',
            extensions: 'object 随卡落盘的扩展字段',
        },
        run: async a => createCharacterCard(a),
    },
    {
        name: 'script.upsert',
        kind: 'write',
        desc: '写/更新「酒馆助手」脚本：四个作用域（global / preset / character / worldbook）+ 文件夹。字段按 JS-Slash-Runner 4.13 规范（type/enabled/name/id/content/info/button/data/export_with）；按 id 优先、其次 path/name 判重，**更新时保留原 id 与未显式给出的字段**（按钮、data、info 不再被清空）。写完默认把作用域总闸打开（角色卡脚本要 script.enabled.characters 含这张卡才会执行）。用于挂 MVU 本体、事件监听、自定义界面逻辑。纯文本设定请用世界书条目。',
        params: {
            name: 'string 脚本名（显示在脚本列表）',
            content: 'string 脚本 JS 源码（完整正文；更新时可省略表示只改元信息）',
            id: 'string 可选，脚本 id；按 id 判重优先',
            path: 'string 可选，文件夹路径（如 界面/状态栏）；不存在会自动建',
            scope: 'global / preset / character / worldbook，默认 global',
            character: 'string 可选，头像或角色名（scope=character，默认当前卡）',
            preset: 'string 可选，预设名（scope=preset，默认当前）',
            worldbook: 'string 必填（scope=worldbook）',
            enabled: 'boolean 可选，默认 true',
            info: 'string 可选，脚本说明',
            buttons: 'array 可选，脚本按钮 [{ "name": "按钮名", "visible": false }]',
            data: 'object 可选，脚本自带数据（会与已有 data 合并语义：整体替换，不传则保留）',
            enableScope: 'boolean 可选，默认 true：写完自动打开该作用域的脚本总闸',
        },
        run: async a => {
            if (!a.name && !a.id) throw new Error('script.upsert 需要 name 或 id');
            if (!a.content && !a.id && !a.path) throw new Error('新建脚本需要 content');
            const patch = {
                name: a.name ? String(a.name) : undefined,
                content: a.content !== undefined ? String(a.content) : undefined,
                enabled: a.enabled === undefined ? undefined : a.enabled !== false,
                info: a.info !== undefined ? String(a.info) : undefined,
                data: a.data && typeof a.data === 'object' ? a.data : undefined,
                button: Array.isArray(a.buttons) ? { enabled: true, buttons: a.buttons } : undefined,
            };
            return upsertScriptInScope({
                scope: a.scope || 'global',
                character: a.character,
                preset: a.preset,
                worldbook: a.worldbook,
                folder: a.path || a.folder,
                enableScope: a.enableScope !== false,
                ...patch,
                id: a.id,
            });
        },
    },
    {
        name: 'todo.write',
        kind: 'read',
        desc: '维护本会话的任务清单：把多步工作拆成具体任务、标记进行中、完成后逐项勾掉。每次调用整表替换（没有逐条编辑、没有回读），同一份列表跨轮次、跨重开会话都在。只改会话状态，不动卡片与世界书。条目是 { content, status }，status 取 pending / in_progress / completed；content 必须非空、不重复，单条不超过 200 字。长任务（写一整张卡、批量改世界书）应该先写清单再动手。',
        params: {
            todos: 'array 必填，每次都是完整列表：[{ content: "…", status: "pending" }]',
        },
        run: async a => {
            const counts = (await sessionsApi()).setTodos(a.todos, { allowParallelInProgress: true });
            return `Updated todo list: ${counts.pending} pending, ${counts.inProgress} in progress, ${counts.completed} completed.`;
        },
    },
    {
        name: 'goal.get',
        kind: 'read',
        desc: '读本会话当前目标：objective、phase（active / paused / blocked / complete）、revision、Round 进度与 blocker。只存状态、不调度工作。',
        params: {},
        run: async () => ({ goal: (await goalApi()).getGoal() }),
    },
    {
        name: 'goal.create',
        kind: 'read',
        desc: '为本会话创建长期完成目标（每会话只有一个；未完成的旧目标必须先 edit / pause / block / clear 掉）。只改会话状态。多步且要跨多轮的任务才需要目标，单轮任务不要建。',
        params: {
            objective: 'string 必填，要达成什么，一句话',
            maxGoalRounds: 'number 可选，Round 上限，默认 256',
        },
        run: async a => (await goalApi()).changeGoal('create', { objective: a.objective, maxGoalRounds: a.maxGoalRounds }),
    },
    {
        name: 'goal.update',
        kind: 'read',
        desc: '修改当前目标。action 取 edit / pause / resume / complete / block / clear；edit 改 objective 或上限，block 必须给 lower-kebab-case 的 blockerCode 与说明，clear 会移除目标但留下 tombstone。带 revision 时会被校验，拿旧视图改会被明确拒绝，这时先用 goal.get 重读。',
        params: {
            action: 'string 必填，edit / pause / resume / complete / block / clear',
            revision: 'number 可选，当前 revision（比较并设置，防止旧视图覆盖）',
            objective: 'string 可选，edit 时的新目标',
            maxGoalRounds: 'number 可选，edit 时的 Round 上限',
            blockerCode: 'string block 时必填，lower-kebab-case，例如 budget-exhausted / needs-user-input',
            blockerNote: 'string 可选，block 的人话说明',
        },
        run: async a => {
            const goal = (await goalApi()).changeGoal(a.action, {
                revision: a.revision,
                objective: a.objective,
                maxGoalRounds: a.maxGoalRounds,
                blockerCode: a.blockerCode,
                blockerNote: a.blockerNote,
            });
            return { goal, note: a.action === 'clear' ? '已清除当前目标，revision 留在 tombstone 里' : '' };
        },
    },
    {
        name: 'session.list',
        kind: 'read',
        desc: '列出本插件的会话（id / 标题 / 条数 / token / 是否已压缩 / 最后更新），当前会话标 active。跨会话接活时先用它找目标，再用 session.peek 取有界快照。',
        params: {},
        run: async () => ({ items: (await sessionsApi()).listSessionsBrief() }),
    },
    {
        name: 'session.peek',
        kind: 'read',
        desc: '读另一个会话的有界只读快照（任务与结论，上限 chars 字，默认 1200，最多 4000），用来接上「上次写到哪」而不是重放整段历史。省略 id 就是当前会话。',
        params: { id: 'string 可选，会话 id（session.list 里拿）', chars: 'number 可选，快照字符上限，默认 1200' },
        run: async a => {
            const snap = (await sessionsApi()).snapshotSession(a.id, a.chars);
            if (!snap) throw new Error('没有这个会话');
            return snap;
        },
    },
    {
        name: 'usage.get',
        kind: 'read',
        desc: '看当前会话的上下文占用：system / 对话各多少 token、检查点多少、压缩阈值多少、是否已压缩。口径是 CJK 一字≈1 token（DSH 的 4 字符/token 对中文会低估到压缩来不及）。',
        params: { id: 'string 可选，会话 id，默认当前' },
        run: async a => (await sessionsApi()).usageOf(a.id),
    },
    {
        name: 'spill.list',
        kind: 'read',
        desc: '列出本会话里因过大被 spill 的工具结果（id / 工具名 / 原长 / 预览）。上下文里只放了修剪版（头 4096 + 尾 1024）时，用它能确认完整原文还在、并拿到 id。',
        params: {},
        run: async () => ({ ok: true, items: (await sessionsApi()).listSpill() }),
    },
    {
        name: 'spill.read',
        kind: 'read',
        desc: '按 id 分段取回 spill 里保存的工具结果原文（默认每次 6000 字，带 offset 往后翻，单次上限 20000）。结果被修剪过时，需要中间细节就用它，不要去重复调用那个昂贵的原工具。',
        params: {
            id: 'string spill id（spill.list 里拿）',
            offset: 'number 可选，起点字符，默认 0',
            limit: 'number 可选，本次长度，默认 6000',
        },
        run: async a => {
            if (!a.id) throw new Error('spill.read 需要 id');
            const r = (await sessionsApi()).readSpill(null, String(a.id), a.offset, a.limit);
            if (!r) throw new Error(`没有 spill #${a.id}（可能已被更新的 spill 淘汰，或不属于当前会话）`);
            return r;
        },
    },
];

export default TOOLS;
