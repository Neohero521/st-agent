/**
 * 整卡体检（对照写卡器教科书卡：陈天爱那种「MVU / 状态栏 / 变量全对」的卡）
 *
 * 沈曼卿那类 Agent 卡的典型错法，逐条都能在这里查出来：
 *  1. InitVar 多套一层 stat_data 根 → 变量变成 stat_data.stat_data.X，schema 对不上
 *  2. 状态栏 HTML 同时塞进世界书条目和正则 → 条目那份 selective=true + keys 空，永远不触发，纯占提示词
 *  3. schema 与 InitVar 顶层键不一致 / 缺 z.coerce.number + prefault / 结尾缺分号
 *  4. 变量更新规则不是写卡器标准原文（缺 <UpdateVariable> 硬性要求）
 *  5. 骨架条目占位词没按题材改写（东方玄幻 · 慢热 · 日常向）
 *  6. 6 条固定正则不全 / placement 不是 [2] / markdownOnly 与 promptOnly 配错
 */

import { auditRegexScript } from './adv-lib-spec-audit.js';

const MVU_FIXED_REGEX = [
    { id: 'd668c8a6-fa6a-444d-a5d6-8f68b73a3c36', name: '仅格式思维链', want: { markdownOnly: false, promptOnly: true, runOnEdit: false } },
    { id: '5bb4b588-23ca-4564-8df5-882104eff764', name: '只发送最新2楼的变量更新', want: { markdownOnly: false, promptOnly: true, runOnEdit: false } },
    { id: '6fb572ae-a9ea-436d-9779-ad100f1ff7f5', name: '[美化]变量完成', want: { markdownOnly: true, promptOnly: false, runOnEdit: false } },
    { id: 'bf1b7441-5cf1-426d-bd6c-911332be9923', name: '[美化]变量更新中', want: { markdownOnly: true, promptOnly: false, runOnEdit: false } },
    { id: 'mvu-status-hide', name: '[不发送]隐藏状态栏标记', want: { markdownOnly: false, promptOnly: true, runOnEdit: false } },
    { id: 'mvu-status-bar', name: '[美化]MVU状态栏', want: { markdownOnly: true, promptOnly: false, runOnEdit: true } },
];

const ENTRY_ROLES = [
    { key: 'initvar', name: '[InitVar]初始变量', test: c => /InitVar|初始变量/.test(c) },
    { key: 'rule', name: '[mvu_update]变量更新规则', test: c => /变量更新规则/.test(c) },
    { key: 'format', name: '[mvu_update]变量输出格式', test: c => /变量输出格式/.test(c) && !/强调/.test(c) },
    { key: 'emph', name: '[mvu_update]变量输出格式强调', test: c => /变量输出格式强调|输出格式强调/.test(c) },
    { key: 'varlist', name: '变量列表', test: c => /^[\[【<]?(变量列表|变量当前状态)/.test(c) || c.trim() === '变量列表' },
    { key: 'placeholder', name: '<状态栏>占位符提醒', test: c => /占位符提醒|占位提醒/.test(c) },
    { key: 'statusbar', name: '状态栏', test: c => /^[\[【<]?状态栏[\]】>]?$/.test(c.trim()) },
];

const PLACEHOLDER_TEXT = [
    '<待填',
    '东方玄幻 · 慢热 · 日常向',
    '以一句定调（题材 + 节奏 + 情绪）',
    '这里写主题（如 白娅·人际关系）',
    '两到四条确定的事实，写具体',
    '这条现在为什么相关',
    '玩家提到哪些词时它应该被想起',
    '力量/科技/规则的上限写一句，防止越写越飘',
];

/** InitVar 顶层键（非缩进行 `键:`） */
export function initVarTopKeys(text) {
    const out = [];
    for (const line of String(text || '').split(/\r?\n/)) {
        if (!line || /^\s/.test(line) || /\s#/.test(line)) continue;
        // 顶层既可能是「名字:」（根对象），也可能是「名字: 0」（标量根，MVU 同样支持）
        const m = line.match(/^([^#\-\s][^:]*)\s*:\s*(.*)$/);
        if (m && !/^\s*#/.test(m[2])) out.push(m[1].trim().replace(/\.\s*$/, '').replace(/^['"]|['"]$/g, ''));
    }
    return out;
}

/** schema 顶层键（z.object({ 之下缩进 2 的 `键: z.`） */
export function schemaTopKeys(text) {
    const s = String(text || '');
    const i = s.search(/z\.object\s*\(\s*\{/);
    if (i < 0) return [];
    const rest = s.slice(s.indexOf('{', i) + 1);
    const out = [];
    for (const line of rest.split(/\r?\n/)) {
        if (/^\}\s*[),]/.test(line)) break;
        const m = line.match(/^ {2}((?:['"][^'"]*['"]|[^:\s]+))\s*:/);
        if (m) out.push(m[1].replace(/^['"]|['"]$/g, ''));
    }
    return out;
}

/** InitVar 体检 */
export function auditInitVar(text) {
    const body = String(text || '');
    const problems = [];
    const fixes = [];
    const notes = [];
    if (!body.trim()) return { ok: false, problems: ['[InitVar]初始变量 是空的'], fixes: ['用 mvu.build 或 wcInitVarYaml 生成'], notes, keys: [] };
    if (/^\s*stat_data\s*:/.test(body)) {
        problems.push('[InitVar] 多套了一层 stat_data 根：MVU 初始化后变量会变成 stat_data.stat_data.X，schema 与状态栏都读不到');
        fixes.push('删掉第一行 stat_data:，把它下面的键整体左移两个空格（顶层就是变量根，例如「陈天爱:」或「世界:」）');
    }
    if (/\{\{/.test(body)) problems.push('[InitVar] 含 {{...}} 酒馆宏：初始化时被替换成乱码');
    if (/^\s*</.test(body)) problems.push('[InitVar] 看起来是 HTML/XML，不是 YAML');
    const keys = initVarTopKeys(body);
    if (!keys.length) notes.push('没解析到顶层键：确认每个根对象写的是「名字:」且下一层缩进 2 空格');
    const concrete = (body.match(/: [ \t]*(?!null|0|false|~|\[\]|\{\})[^\n]{1,20}$/gm) || []).length;
    if (concrete > 3) notes.push(`${concrete} 个字段写成了具体剧情值（地址/衣着/时间等）：开局会被锁死在这段状态里，确认不是想让开场白决定`);
    const nulls = (body.match(/:\s*null\s*$/gm) || []).length;
    if (nulls) notes.push(`${nulls} 个字段初始值是 null：配合 z.string().nullable().prefault(null) 才合法，数值字段不要写 null`);
    return { ok: problems.length === 0, problems, fixes, notes, keys };
}

/** schema 体检（并对 InitVar 的顶层键） */
export function auditSchema(text, initKeys = [], opts = {}) {
    const s = String(text || '');
    const problems = [];
    const fixes = [];
    const notes = [];
    if (!s.trim()) return { ok: false, problems: ['没有 zod schema 脚本（变量结构）'], fixes: ['用 mvu.schema 写入，或照抄教科书卡的 schema 骨架'], notes, keys: [] };
    if (/import\s*\{[^}]*\bz\b[^}]*\}\s*from\s*['"]zod['"]/.test(s)) {
        problems.push("裸 import { z } from 'zod'：z 在 MVU 环境是全局，这行会直接崩");
        fixes.push('删掉这行 import');
    }
    if (!/registerMvuSchema\s*\(/.test(s)) {
        problems.push('没有 registerMvuSchema(Schema)：schema 写了但没注册，等于没有结构校验');
        fixes.push("结尾补 $(() => { registerMvuSchema(Schema); });");
    }
    if (/z\.number\s*\(\s*\)/.test(s)) {
        problems.push('用了 z.number()：模型常把数值写成字符串（"85"），会校验失败；教科书卡一律 z.coerce.number()');
        fixes.push('改成 z.coerce.number().transform(v => _.clamp(v, 0, 100)).prefault(0)');
    }
    // 写卡器口径（v1.44 起从 InitVar 反推）：null → z.string().nullable().prefault(null)
    // number → z.coerce.number()（必要时 .prefault(0)）；对象闭合 → .prefault({})
    const bareStr = (s.match(/z\.string\(\)(?!\s*\.nullable)/g) || []).length;
    const bareNum = (s.match(/z\.coerce\.number\(\)(?!\s*\.(transform|prefault|nullable|min|max|int|optional|describe))/g) || []).length;
    const bareObj = (s.split('\n').filter(l => /^\s*\}\)\s*,?\s*$/.test(l))).length;
    // 写卡器口径：只有 [InitVar] 里写了 null 的字段才必须 .nullable().prefault(...)；
    // InitVar 给了具体初值时字段本来就在，缺 prefault 不算错（写卡器的 schema 反推也是这么做的）。
    const nullCount = Number(opts.nullCount || 0);
    const needPrefault = nullCount > 0;
    if (bareStr) {
        const msg = `schema 有 ${bareStr} 处裸 z.string()（没跟 .nullable()）`;
        if (needPrefault) {
            problems.push(msg + `：InitVar 里有 ${nullCount} 个字段初始值是 null，开局就报「期望 string 实际 null」，整轮变量更新被丢弃`);
            fixes.push('写成 z.string().nullable().prefault(null)');
        } else notes.push(msg + '：InitVar 没给 null 初值，暂时不炸；但只要哪天用 remove 清空该字段就会校验失败，建议补上');
    }
    if (bareNum) {
        const msg = `schema 有 ${bareNum} 处 z.coerce.number() 后面没有 .prefault()`;
        if (needPrefault) {
            problems.push(msg + '：字段缺失时该对象校验失败，整个 stat_data 不更新');
            fixes.push('数值字段补 .prefault(0)；带业务范围就 .transform(v => _.clamp(v, 0, 100)).prefault(0)');
        } else notes.push(msg + '：建议补 .prefault(0)（配合 remove 重建时不会炸）');
    }
    if (bareObj) {
        const msg = `schema 有 ${bareObj} 处 z.object 闭合后没有 .prefault({})`;
        if (needPrefault) {
            problems.push(msg + '：JSON Patch remove 掉子键后重建会失败');
            fixes.push('嵌套对象一律写成 }).prefault({})');
        } else notes.push(msg + '：建议补 .prefault({})（remove 掉整棵子对象后能重建）');
    }
    if (!/\.prefault\s*\(/.test(s) && !bareStr && !bareNum && !bareObj) {
        notes.push('schema 里没有 .prefault()：字段被 remove 后重建会失败，可用 mvu.schema.gen 从 [InitVar] 反推补齐');
        fixes.push('用 mvu.schema.gen 从 [InitVar] 反推一遍');
    }
    const keys = schemaTopKeys(s);
    if (initKeys.length && keys.length) {
        const onlyInit = initKeys.filter(k => keys.indexOf(k) < 0);
        const onlySchema = keys.filter(k => initKeys.indexOf(k) < 0);
        if (onlyInit.length || onlySchema.length) {
            problems.push(`schema 顶层键与 InitVar 不一致：InitVar 多 [${onlyInit.join('、') || '无'}]，schema 多 [${onlySchema.join('、') || '无'}]`);
            fixes.push('两边顶层键必须一一对应（InitVar 的根对象 = schema 的 z.object 键）；先修 InitVar 的 stat_data 层，再对齐 schema');
        }
    }
    if (/export const Schema\s*=/.test(s) && !/\}\s*\)\s*;/.test(s)) notes.push('Schema 结尾可能缺分号（}) → });）');
    if (!/z\.object\s*\(/.test(s)) notes.push('没看到 z.object：确认 Schema 是 zod 对象');
    return { ok: problems.length === 0, problems, fixes, notes, keys };
}

/** 条目集合体检（MVU 七条 + 白写 + HTML 进条目 + 占位残留） */
export function auditEntries(entries, opts = {}) {
    const list = Array.isArray(entries) ? entries : [];
    const problems = [];
    const fixes = [];
    const notes = [];
    const hasStatusBarRegex = opts.hasStatusBarRegex === true;
    const roles = {};
    for (const e of list) {
        const c = String(e.comment || e.name || '');
        const body = String(e.content || '');
        const selective = e.selective === true;
        const constant = e.constant === true;
        const keys = Array.isArray(e.key) ? e.key : (Array.isArray(e.keys) ? e.keys : []);
        const enabled = e.disable === true ? false : (e.enabled === false ? false : true);

        for (const r of ENTRY_ROLES) if (!roles[r.key] && r.test(c)) roles[r.key] = e;

        // 白写：触发式但没 keys（selective 与「是否常驻」无关，不能拿它当条件）
        const isNoKeyOk = /状态栏|状态变量输出|自定义条目/.test(c) || /变量更新规则/.test(c); // 状态栏靠正则；更新规则由下面专项判据报
        if (!constant && keys.length === 0 && e.disable !== true && !isNoKeyOk) {
            problems.push(`「${c}」是触发式但没有 keys：永远进不了提示词，等于白写`);
            fixes.push(`给「${c}」补 keys（专名/地点/动作词 3~5 个），或改 constant=true 常驻`);
        }
        // 状态栏 HTML 进条目
        const looksHtml = /<(div|style|table|section)\b/i.test(body) && body.length > 400;
        if (looksHtml && /状态栏/.test(c)) {
            problems.push(`「${c}」把 ${body.length} 字符状态栏 HTML 塞进了世界书条目：HTML 属于正则 replaceString，条目这份既不生效又白占提示词预算`);
            fixes.push(hasStatusBarRegex
                ? '这条状态栏正则已经存在：直接清掉该条目（或改成「只输出 <StatusPlaceHolderImpl/>」的说明）'
                : '先用 mvu.statusbar 把 HTML 写进卡内正则 + 占位提醒，再清掉这个条目');
        } else if (looksHtml) {
            notes.push(`「${c}」正文含 HTML 标签（${body.length} 字符）：如果是要渲染的面板，应该走正则`);
        }
        // 模板占位残留
        for (const p of PLACEHOLDER_TEXT) {
            if (body.indexOf(p) >= 0) {
                problems.push(`「${c}」还是模板占位原文（「${p.slice(0, 18)}」）：没按题材改写，模型会照着「东方玄幻」写`);
                fixes.push('把占位换成这张卡自己的题材/人物/规则，别整段照抄骨架');
                break;
            }
        }
        // 变量更新规则：必须真的教模型怎么输出更新块（而不是罗列字段结构）
        if (/变量更新规则/.test(c)) {
            const hasCmd = body.indexOf('<UpdateVariable') >= 0 || body.indexOf('JSONPatch') >= 0;
            const hasPath = /绝对路径|以\s*\//.test(body) || /\/\S+\/\S+/.test(body);
            const looksSchema = /type\s*:\s*(number|string|boolean|array|object)/.test(body) || /range\s*:\s*\d/.test(body);
            if (!hasCmd && looksSchema) {
                problems.push(`「${c}」写成了变量结构定义（type/range/check）：这是 zod schema 的活，模型读完仍不知道要输出 <UpdateVariable> 块，变量永远不动`);
                fixes.push('拆开：字段类型/范围写进 zod schema；这条只写「每轮末尾必须输出 <UpdateVariable> + 绝对路径 / 增减幅度 / 何时才变」');
            } else if (!hasCmd && !hasPath) {
                problems.push(`「${c}」既没提 <UpdateVariable>/JSONPatch，也没有绝对路径要求：模型不会真的输出变量块，或写出无根的 /好感度 路径`);
                fixes.push('补一段「每次回复末尾必须输出 <UpdateVariable></UpdateVariable>」并给出绝对路径示例');
            }
        }
        // 变量列表
        if (/变量列表|变量当前状态/.test(c) && body.indexOf('format_message_variable::stat_data') < 0) {
            problems.push(`「${c}」缺 {{format_message_variable::stat_data}}：变量值不会显示给模型`);
            fixes.push('用 mvu.build 重建变量列表条目（含 --- 与 status_current_variable 包裹）');
        }
        // 占位提醒
        if (/占位符提醒|占位提醒/.test(c) && body.indexOf('StatusPlaceHolderImpl') < 0) {
            problems.push(`「${c}」缺 <StatusPlaceHolderImpl/>：模型不知道该输出占位符`);
            fixes.push('用 mvu.build 重建该条，或直接从教科书卡复制');
        }
        if (!enabled) notes.push(`「${c}」是禁用状态：写卡器模板里 InitVar / 输出格式强调 本来就是 enabled=false（InitVar 由 MVU 直接读，不进提示词），不用当成问题`);
    }
    // 七条齐全性
    const missing = ENTRY_ROLES.filter(r => !roles[r.key] && !(r.key === 'statusbar' && hasStatusBarRegex)).map(r => r.name);
    if (missing.length) {
        problems.push(`MVU 必备条目缺失：${missing.join('、')}`);
        fixes.push('用 mvu.build 一次性补齐（它会强制 position/depth/order/constant），不要一条条手写');
    }
    if (roles.statusbar && hasStatusBarRegex) {
        notes.push('「状态栏」条目和状态栏正则同时存在：条目那份应当清空或删除，只留占位提醒');
    }
    return { ok: problems.length === 0, problems, fixes, notes, roles: Object.keys(roles) };
}

/** 正则集合体检（6 条固定正则 + 引擎通用口径 + 卡正则总闸） */
export function auditRegexes(regexes, opts = {}) {
    const list = Array.isArray(regexes) ? regexes : [];
    const problems = [];
    const fixes = [];
    const notes = [];
    const found = {};
    for (const r of list) {
        const id = String(r.id || '');
        const named = MVU_FIXED_REGEX.find(x => x.id === id || String(r.scriptName || '').indexOf(x.name) >= 0);
        if (named) found[named.id] = r;
    }
    const missing = MVU_FIXED_REGEX.filter(x => !found[x.id]).map(x => x.name);
    if (missing.length) {
        problems.push(`MVU 固定正则缺 ${missing.length} 条：${missing.join('、')}`);
        fixes.push('用 mvu.statusbar 一次性补齐 6 条（缺一条就有一段流程不生效）');
    }
    for (const spec of MVU_FIXED_REGEX) {
        const r = found[spec.id];
        if (!r) continue;
        const diff = [];
        const placement = Array.isArray(r.placement) ? r.placement : [];
        if (placement.length !== 1 || Number(placement[0]) !== 2) diff.push(`placement ${JSON.stringify(placement)}→[2]`);
        if (r.markdownOnly !== spec.want.markdownOnly) diff.push(`markdownOnly ${r.markdownOnly}→${spec.want.markdownOnly}`);
        if (!!r.promptOnly !== spec.want.promptOnly) diff.push(`promptOnly ${!!r.promptOnly}→${spec.want.promptOnly}`);
        if (!!r.runOnEdit !== spec.want.runOnEdit) diff.push(`runOnEdit ${!!r.runOnEdit}→${spec.want.runOnEdit}`);
        if (diff.length) {
            problems.push(`正则「${spec.name}」配置不合规范：${diff.join('，')}`);
            fixes.push(`用 mvu.statusbar 重写这条，会强制成 ${JSON.stringify(spec.want)}`);
        }
        if (spec.id === 'mvu-status-bar') {
            const repl = String(r.replaceString || '');
            if (!/```html/.test(repl)) {
                problems.push('状态栏正则的 replaceString 没有 ```html 围栏：酒馆助手按 fence 建 iframe，裸 HTML 不渲染');
                fixes.push('replaceString 用 ```html 开头 + ``` 结尾（wrapHtml 会自动加）');
            }
            if (repl.length < 600) notes.push(`状态栏正则 replaceString 只有 ${repl.length} 字符：确认 HTML 完整（教科书卡约 8000）`);
        }
    }
    // v1.41：6 条之外/之内都按引擎口径再体检一遍（findRegex 必须带 g、placement 数字数组、EJS 不执行…）
    for (const r of list) {
        const g = auditRegexScript(r);
        for (const p of g.problems) if (problems.indexOf(p) < 0) { problems.push(p); }
        for (const f of g.fixes) if (fixes.indexOf(f) < 0) fixes.push(f);
    }
    if (opts.scopedAllowed === false) {
        problems.push('这张卡的正则总闸没开（character_allowed_regex 里没有它的 avatar）：卡内正则一条都不会执行，界面里看着在也没用');
        fixes.push('打开该卡的正则开关（引擎 getScriptsByType(SCOPED,{allowedOnly:true}) 会直接返回空数组）');
    }
    return { ok: problems.length === 0, problems, fixes, notes, found: Object.keys(found) };
}


/** InitVar 的变量树路径（用于和状态栏 getvar 的路径比对） */
export function yamlPaths(text) {
    const paths = new Set();
    const stack = [];
    for (const line of String(text || '').split(/\r?\n/)) {
        if (!line.trim() || /^\s*#/.test(line)) continue;
        const m = line.match(/^(\s*)([^:#\s][^:]*):\s*(.*)$/);
        if (!m) continue;
        const indent = m[1].length;
        const key = m[2].trim();
        while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
        const parent = stack.length ? stack[stack.length - 1].key : '';
        const full = parent ? parent + '.' + key : key;
        paths.add(full);
        stack.push({ indent, key: full });
    }
    return paths;
}

/**
 * 状态栏 HTML 体检（对比教科书卡：真 JS 渲染 + getAllVariables + 事件驱动 + 路径存在）
 * 最狠的一条：正则 replaceString 不执行 EJS，写 <% getvar() %> 会原样显示成源码。
 */
export function auditStatusBar(repl, initText) {
    const s = String(repl || '');
    const problems = [];
    const fixes = [];
    const notes = [];
    if (!s.trim()) return { ok: false, problems: ['状态栏正则 replaceString 是空的'], fixes: [], notes, hits: 0, total: 0 };

    if (/<%[\s\S]*?%>/.test(s)) {
        problems.push('状态栏 replaceString 里用了 EJS 模板语法 <% %>：**正则替换不执行 EJS**，玩家看到的是 <%- getvar(…) %> 源码。状态栏必须是自执行 JS（$(...) 里 getAllVariables 后逐字段填 DOM）');
        fixes.push('删掉所有 <% %>，改成 <!DOCTYPE html> + <script> 里 $(async () => { await waitGlobalInitialized("Mvu"); ... getAllVariables().stat_data ... }) + eventOn(VARIABLE_UPDATE_ENDED, render)');
    }
    if (/StatusPlaceHolderImpl/.test(s)) {
        problems.push('状态栏 replaceString 里又出现 <StatusPlaceHolderImpl/>：这是被替换的那个占位符本身，替换结果里再留一个会二次触发/露出文字');
        fixes.push('删掉 replaceString 内部的占位符，只留渲染后的 HTML');
    }
    // 回调参数用错：VARIABLE_UPDATE_ENDED 的第一个参数就是 MvuData，写 data?.new_variables 永远 undefined
    if (/[\w$]\s*\??\.\s*new_variables\s*\)/.test(s)) {
        problems.push('状态栏把事件回调参数写成 data?.new_variables：VARIABLE_UPDATE_ENDED 的第一个参数已经是变量对象，取 .new_variables 恒为 undefined → 状态栏永远读不到变量');
        fixes.push('改成 populateCharacterData(v) / render(v)（直接用回调第一个参数），或用 mvu.statusbar 默认 shim 自动修正');
    }
    if (/waitUntil\s*\(/.test(s) && s.indexOf('window.waitUntil') < 0) {
        notes.push('状态栏用了 waitUntil 但没注入兜底：srcdoc iframe 里没有这个全局，会 ReferenceError 崩 init（写卡器会自动注入 _shimStatusBarHtml）');
    }
    if (!/\$\s*\(/.test(s) && !/<script/i.test(s)) {
        notes.push('状态栏没有 $( / <script>：不是可执行的渲染页，只会是一段静态 DOM');
    }
    if (!/VARIABLE_UPDATE_ENDED|eventOn|Mvu\.events/.test(s)) {
        notes.push('状态栏没有监听 VARIABLE_UPDATE_ENDED：变量更新后不会刷新，要等下一次整楼重渲染');
    }
    if (!/getAllVariables|getVariables/.test(s)) {
        notes.push('状态栏没有走 getAllVariables：只能硬读固定键，改字段名就整块空白');
    }
    // 写卡器 3.1.63：try/catch 包裹的 getVariables({type:'message'}) 作楼层快照 + getAllVariables 回退是合法写法；
    // 只有「裸用且无 catch / 无 getAllVariables 回退」才判 problem。
    const msgRead = /getVariables\s*\(\s*\{\s*type\s*:\s*['"]message['"]\s*\}\s*\)/.test(s);
    if (msgRead) {
        const safeSnapshot = /catch\s*\(/.test(s) && /getAllVariables\s*\(/.test(s);
        if (safeSnapshot) {
            notes.push('用了 getVariables({type:\'message\'}) 楼层快照：已被 try/catch 包裹且有 getAllVariables 回退，符合写卡器 3.1.63 写法（历史楼层保留快照、仅最新楼层监听更新）');
        } else {
            problems.push('状态栏裸用 getVariables({type:\'message\'}) 且没有 try/catch + getAllVariables 回退：酒馆助手 iframe 里这个全局不保证存在，取值失败会落到兜底、面板显示默认值');
            fixes.push('照抄写卡器 3.1.63：try { _floorVars = getVariables({type:"message"}); } catch(e){ _floorVars=null; } 渲染时 _floorVars 有键才用，否则 getAllVariables()');
        }
    }
    // 楼层守卫：监听了 VARIABLE_UPDATE_ENDED 但没有「仅最新楼层」守卫时，一次更新会刷新全部历史楼层（写卡器 3.1.40/42 修复）
    if (/VARIABLE_UPDATE_ENDED/.test(s) && !/_cwIsLatestStatusMessage|getMessageId\s*\(/.test(s)) {
        notes.push('监听了 VARIABLE_UPDATE_ENDED 但没有楼层守卫：一次变量更新会刷新全部历史楼层状态栏；建议加 _cwIsLatestStatusMessage()，仅最新 assistant 楼层监听，历史楼层只渲染本楼快照');
    }
    if (!/^(\s*)```html/.test(s) && !/<!DOCTYPE/i.test(s)) {
        notes.push('状态栏 replaceString 既没有 ```html 围栏也没有 <!DOCTYPE html>：酒馆助手可能不建 iframe');
    }

    // 路径存在性：状态栏读的 stat_data.X 必须真的在 InitVar 树里
    const tree = yamlPaths(initText);
    const roots = [...new Set([...tree].map(p => p.split('.')[0]))];
    const reqs = [];
    for (const m of s.matchAll(/stat_data\.([A-Za-z0-9_\u4e00-\u9fa5.]+)/g)) reqs.push(m[1]);
    const uniq = [...new Set(reqs)];
    const bad = [];
    for (const r of uniq) {
        const ok = roots.some(root => r === root || r.indexOf(root + '.') === 0) && (tree.has(r) || [...tree].some(p => p.indexOf(r + '.') === 0));
        if (!ok) bad.push(r);
    }
    if (uniq.length && bad.length === uniq.length) {
        problems.push(`状态栏读的 ${uniq.length} 个路径在 InitVar 里一个都不存在（例如 ${bad.slice(0, 3).join('、')}）：整块状态栏会是空的/默认值`);
        fixes.push('让两边同名同层：InitVar 顶层根 = 状态栏 stat_data.<根> 的第一段（如「陈天爱」「世界」），不要一边平铺一边多套人物层');
    } else if (bad.length) {
        problems.push(`状态栏有 ${bad.length}/${uniq.length} 个路径在 InitVar 里不存在：${bad.slice(0, 5).join('、')}`);
        fixes.push('按 InitVar 的实际键名改状态栏里的 getvar 路径');
    }
    return { ok: problems.length === 0, problems, fixes, notes, hits: uniq.length - bad.length, total: uniq.length, bad: bad.slice(0, 8) };
}

/** 整卡体检：条目 + 正则 + 脚本 + InitVar/schema 联动 */
/**
 * 规则正文里的 /根键/ 必须真的存在于变量树。
 * 写卡器的 generateVarUpdateRule 把「好感度/心情/衣着/物品 + 世界时间地点天气 + 主角物品栏」写死在模板里，
 * Agent 套到世界卡/系统卡上，规则指向的键 schema 里没有，模型每轮 patch 全打在无效路径、被 MVU 静默丢弃。
 */
export function auditRuleRoots(ruleText, initKeys = []) {
    const text = String(ruleText || '');
    const problems = [];
    const fixes = [];
    const notes = [];
    if (!text.trim()) return { ok: false, problems: ['变量更新规则条目是空的'], fixes: ['用 mvu.build 生成（默认按 [InitVar] 变量树派生）'], notes };
    if (!initKeys.length) {
        notes.push('没有 InitVar 顶层键可比对，跳过「规则根节点」校验');
        return { ok: true, problems, fixes, notes };
    }
    // ① 覆盖度：每个真实变量根都必须在规则里出现（根名 + ":" 或 /根/），否则模型根本不知道该更新什么
    const uncovered = initKeys.filter(k => {
        const esc = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return !(new RegExp('/' + esc + '/').test(text) || new RegExp('(^|\\s)' + esc + '\\s*:').test(text));
    });
    if (uncovered.length) {
        problems.push(`变量根 [${uncovered.join('、')}] 在规则里完全没有更新指引：模型只会在它们之外乱编路径`);
        fixes.push('用 mvu.build 重生成规则（v1.44 起默认从 [InitVar] 变量树逐字段派生 check，不再套写死的角色卡字段）');
    }

    // ② 多段路径 /A/B：A 必须是真实根。只认「/A/B」这种两段以上写法，避免把“上装/下装/贴身内衣”这类并列列表误当路径
    const segPath = Array.from(text.matchAll(/(?:^|[\s（(「『"“”、，。；:：])\/([\u4e00-\u9fa5A-Za-z_$][\u4e00-\u9fa5A-Za-z0-9_$]{0,23})\/([\u4e00-\u9fa5A-Za-z0-9_$.*]+)/g)).map(m => m[1]);
    const badRoots = Array.from(new Set(segPath)).filter(r => r !== 'stat_data' && initKeys.indexOf(r) < 0);
    if (badRoots.length) {
        problems.push(`规则里的路径 /${badRoots.join('/、/')}/… 指向不存在的根（真实根：${initKeys.join('、')}）：这些 patch 每轮都会打在无效路径上、被 MVU 静默丢弃，变量永远不动`);
        fixes.push('把规则改成本卡的变量树：根名只能是 ' + initKeys.join('/') + '；用 mvu.build 重生成最稳');
    }

    if (badRoots.indexOf('主角') >= 0 || (initKeys.indexOf('好感度') < 0 && /\/好感度\//.test(text))) {
        notes.push('规则里出现了角色卡模板字段（好感度/心情/衣着 或 主角/物品栏）：这是 generateVarUpdateRule 的写死模板，说明规则不是按本卡变量树生成的');
    }
    return { ok: problems.length === 0, problems, fixes, notes, roots: Array.from(new Set(segPath)) };
}

export function auditCardPack(pack, opts = {}) {
    const data = (pack && pack.data) || pack || {};
    const ext = data.extensions || {};
    const th = ext.tavern_helper || {};
    const scripts = Array.isArray(th.scripts) ? th.scripts : [];
    const regexes = Array.isArray(ext.regex_scripts) ? ext.regex_scripts : [];
    const book = data.character_book || {};
    const entries = Array.isArray(book.entries) ? book.entries : [];

    const initEntry = entries.find(e => /InitVar|初始变量/.test(String(e.comment || '')));
    const schemaScript = scripts.find(s => String(s.id || '') === 'mvu-schema' || /变量结构/.test(String(s.name || '')));
    const runtimeScript = scripts.find(s => String(s.id || '') === '961f366d-e403-45c2-8155-3d14ec86de53' || String(s.name || '') === 'MVU');

    const init = auditInitVar(initEntry ? initEntry.content : '');
    const initNullCount = (String(initEntry ? initEntry.content : '').match(/[:：]\s*null\b/g) || []).length;
    const schema = auditSchema(schemaScript ? schemaScript.content : '', init.keys, { nullCount: initNullCount });
    const hasStatusBarRegex = regexes.some(r => String(r.id || '') === 'mvu-status-bar');
    const ents = auditEntries(entries, { hasStatusBarRegex });
    const ruleEntry = entries.find(e => /变量更新规则/.test(String(e.comment || '')));
    const rule = auditRuleRoots(ruleEntry ? ruleEntry.content : '', init.keys);
    const regs = auditRegexes(regexes, { scopedAllowed: opts.scopedAllowed });
    const sbRegex = regexes.find(r => String(r.id || '') === 'mvu-status-bar');
    const sb = sbRegex ? auditStatusBar(sbRegex.replaceString, initEntry ? initEntry.content : '') : { ok: true, problems: [], fixes: [], notes: [], hits: 0, total: 0 };

    const levels = { init, schema, rule, statusbar: sb, entries: ents, regexes: regs };
    const problems = [];
    const fixes = [];
    const notes = [];
    for (const [k, r] of Object.entries(levels)) {
        for (const p of r.problems || []) problems.push(`[${k}] ${p}`);
        for (const f of r.fixes || []) if (fixes.indexOf(f) < 0) fixes.push(f);
        for (const n of r.notes || []) notes.push(`[${k}] ${n}`);
    }
    if (!runtimeScript) {
        problems.push('[scripts] 缺 MVU 本体脚本（id 961f366d…）：只写 schema 不挂本体，变量永远不动');
        fixes.push('用 mvu.runtime 写本体（content 只有一行 import，带 6 个隐藏按钮）');
    }
    if (!schemaScript) {
        problems.push('[scripts] 缺「变量结构」脚本：没有结构可校验，开局就报错');
        fixes.push('用 mvu.schema 写入 zod schema');
    }

    // ── v1.40：提示词侧 + 运行侧硬判据（这几项错了，卡"装得上"但玩起来不输出变量 / 状态栏不亮）──
    // 开场白占位符：写卡器 3.1.40/42 起仅 warn 不阻断，且不依赖 InitVar 条目存在（无 InitVar 的卡也要提醒）
    const fm = String(data.first_mes || '');
    if (!/<StatusPlaceHolderImpl\s*\/>/.test(fm)) {
        notes.push('[card] 开场白里没有 <StatusPlaceHolderImpl/>：首轮回复前状态栏可能空白（写卡器保存卡时会自动补在末尾；仅提醒，不阻断）');
        fixes.push('建议在 data.first_mes 末尾追加 <StatusPlaceHolderImpl/>，每个 alternate_greetings 也建议追加（不强制）');
    }
    if (initEntry) {
        const ruleEntry = entries.find(e => /变量更新规则/.test(String(e.comment || '')));
        if (ruleEntry) {
            const keys = Array.isArray(ruleEntry.keys) ? ruleEntry.keys : [];
            if (!ruleEntry.constant && !keys.length) {
                problems.push('[entries] 「变量更新规则」constant=false 且 keys 为空：这条永远不会被激活，模型看不到 type/range/check，也就不会算变量');
                fixes.push('把「变量更新规则」改成 constant=true、selective=false（写卡器模板 meta 就是这样）');
            }
        }
    }
    // 状态栏运行侧判据不依赖 InitVar 条目存在（无 InitVar 的卡也要查 setInterval/自激重绘/外部字体）；
    // message 楼层快照与楼层守卫判据已下沉到 auditStatusBar()（sb 结果聚合进 levels.statusbar）。
    if (sbRegex) {
        const html = String(sbRegex.replaceString || '');
        if (/setInterval\s*\(/.test(html)) {
            problems.push('[statusbar] 状态栏脚本里有 setInterval 定时重绘：每 1.5 秒重算一次，游玩越久越卡（写卡器模板只靠事件驱动）');
            fixes.push('删掉 setInterval，改成只监听 VARIABLE_UPDATE_ENDED / MESSAGE_UPDATED 后 render 一次');
        }
        if (/MutationObserver/.test(html)) {
            problems.push('[statusbar] 状态栏挂了 MutationObserver 观察 document.body：render 改 DOM 又会触发观察，150ms 一次自激重绘，这是典型的「玩着玩着就卡」');
            fixes.push('删掉 MutationObserver，只保留事件驱动 + 初始化时渲染一次');
        }
        if (/fonts\.googleapis\.com/.test(html)) {
            notes.push('[statusbar] 状态栏里引了 Google Fonts：国内常年超时，会拖慢首屏（建议换系统字体栈）');
        }
    }
    const stats = {
        entries: entries.length,
        regexes: regexes.length,
        scripts: scripts.length,
        initVarKeys: init.keys.length,
        schemaKeys: schema.keys.length,
        statusBarEntryHtml: entries.some(e => /状态栏/.test(String(e.comment || '')) && /<(div|style)/i.test(String(e.content || ''))),
        hasStatusBarRegex,
        statusBarPathHits: `${sb.hits}/${sb.total}`,
    };
    return {
        ok: problems.length === 0,
        problems,
        fixes,
        notes,
        stats,
        detail: { init, schema, entries: ents, regexes: regs },
    };
}
