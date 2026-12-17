/**
 * adv-lib-spec-pure.js —— 零 ST 运行时依赖的「写卡器规范纯函数」（v1.45）
 *
 * 照抄 Neohero521/sillytavern-card-writer@3.1.63（ce50c97）：
 *   - src/st.js                 parseResponseText / postJson / getJson
 *   - src/compat/tavern-helper.js  _wbPosNum / _wbRoleNum / _wbToStEntry
 *   - src/v329/cardwriter.js    normalizeRegexScripts / _toStRegexScript / 自动剥壳
 *
 * 本文件不 import getContext / adv-lib-core，可在 node:test 下直接 import 跑断言。
 * 运行时模块（adv-lib-world / adv-lib-regex / adv-lib-net）从这里 re-export，保持旧 import 路径兼容。
 */

/* ============================ HTTP 响应容错（st.js） ============================ */

/**
 * 酒馆有些 POST 接口成功时只回纯文本 OK，不能直接 JSON.parse。
 * 优先按 JSON 解析，失败时把纯文本包成 { ok:true, text }，避免把成功误判成失败。
 */
export function parseResponseText(text, url) {
    const raw = String(text == null ? '' : text).trim();
    if (!raw) return null;
    try {
        return JSON.parse(raw);
    } catch (_) {
        if (/^(ok|success|true)$/i.test(raw)) return { ok: true, text: raw };
        console.debug('[st-agent] 接口返回非 JSON 文本', url || '', raw.slice(0, 120));
        return { ok: true, text: raw };
    }
}

function _fetchWithTimeout(url, options = {}, timeoutMs = 25000) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
        return fetch(url, Object.assign({}, options, { signal: ctrl.signal }));
    } finally {
        clearTimeout(timer);
    }
}

/** 统一 POST JSON：headers 由调用方注入（ST 的 getRequestHeaders() 带 CSRF）；成功纯文本也容错。 */
export async function postJson(url, body, opts = {}) {
    const headers = Object.assign({ 'Content-Type': 'application/json' }, opts.headers || {});
    const res = await _fetchWithTimeout(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body || {}),
    }, opts.timeoutMs || 25000);
    const text = await res.text();
    if (!res.ok) throw new Error(url + ' ' + res.status + ' ' + String(text || '').slice(0, 160));
    return parseResponseText(text, url);
}

export async function getJson(url, opts = {}) {
    const headers = Object.assign({}, opts.headers || {});
    const res = await _fetchWithTimeout(url, { method: 'GET', headers }, opts.timeoutMs || 25000);
    const text = await res.text();
    if (!res.ok) throw new Error(url + ' ' + res.status + ' ' + String(text || '').slice(0, 160));
    return parseResponseText(text, url);
}

/* ============================ 世界书条目字段双向映射（compat） ============================ */

/** 助手/字符串 position → ST 数字 position（0 角色定义前 … 6 示例后；默认 4）。 */
export function wbPosNum(raw) {
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
    const t = String((raw && raw.type) || raw || '').toLowerCase();
    if (t === 'before_character_definition' || t === 'before_char' || t === '角色定义前') return 0;
    if (t === 'after_character_definition' || t === 'after_char' || t === '角色定义后') return 1;
    if (t === 'before_author_note' || t === 'before_an' || t === '作者注释前') return 2;
    if (t === 'after_author_note' || t === 'after_an' || t === '作者注释后') return 3;
    if (t === 'before_example_messages' || t === 'before_example' || t === '示例前') return 5;
    if (t === 'after_example_messages' || t === 'after_example' || t === '示例后') return 6;
    return 4;
}

/** role 字符串 → ST 数字（system=0 / user=1 / assistant=2）。 */
export function wbRoleNum(raw) {
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
    return String(raw || 'system').toLowerCase() === 'user' ? 1
        : String(raw || '').toLowerCase() === 'assistant' ? 2 : 0;
}

/**
 * 把 TavernHelper 风格 / 混合风格的世界书条目归一为 ST 磁盘条目（camelCase + disable）。
 * 照抄 compat _wbToStEntry：ST 磁盘字段是 disable（true=禁用），助手格式是 enabled，必须显式转换。
 */
export function wbToStEntry(e, index) {
    const src = (e && typeof e === 'object') ? e : {};
    const strat = (src.strategy && typeof src.strategy === 'object') ? src.strategy : {};
    const pos = (src.position && typeof src.position === 'object') ? src.position : {};
    const rec = (src.recursion && typeof src.recursion === 'object') ? src.recursion : {};
    const keys = Array.isArray(src.keys) ? src.keys
        : (Array.isArray(strat.keys) ? strat.keys
            : (Array.isArray(src.key) ? src.key : []));
    const secKeys = Array.isArray(src.secondary_keys) ? src.secondary_keys
        : (Array.isArray(src.keysecondary) ? src.keysecondary
            : (Array.isArray(strat.keys_secondary) ? strat.keys_secondary
                : (Array.isArray(strat.keys_secondary && strat.keys_secondary.keys) ? strat.keys_secondary.keys : [])));
    const posNum = wbPosNum(pos.type !== undefined ? pos.type : (src.position_num !== undefined ? src.position_num : src.position));
    const enabled = (src.enabled !== undefined ? !!src.enabled : !src.disable);
    return {
        uid: Number.isFinite(Number(src.uid)) ? Number(src.uid) : index,
        key: keys.filter((k) => typeof k === 'string' && k),
        keysecondary: secKeys.filter((k) => typeof k === 'string' && k),
        comment: String(src.name || src.comment || src.title || ('条目' + (index + 1))),
        content: String(src.content || ''),
        constant: (strat.type ? strat.type === 'constant' : !!src.constant),
        selective: (src.selective !== undefined ? !!src.selective : true),
        order: Number(pos.order !== undefined ? pos.order : (src.order !== undefined ? src.order : (src.insertion_order !== undefined ? src.insertion_order : 100))) || 0,
        position: posNum,
        disable: !enabled,
        depth: Number(pos.depth !== undefined ? pos.depth : (src.depth !== undefined ? src.depth : 4)) || 0,
        role: wbRoleNum(pos.role !== undefined ? pos.role : src.role),
        probability: Number(src.probability !== undefined ? src.probability : 100) || 0,
        useProbability: (src.useProbability !== undefined ? !!src.useProbability : true),
        excludeRecursion: !!(rec.prevent_outgoing !== undefined ? rec.prevent_outgoing : src.excludeRecursion),
        preventRecursion: !!(rec.prevent_incoming !== undefined ? rec.prevent_incoming : src.preventRecursion),
        delayUntilRecursion: Number(rec.delay_until !== undefined ? rec.delay_until : (src.delayUntilRecursion || 0)) || 0,
        group: String(src.group || ''),
        groupOverride: !!src.groupOverride,
        groupWeight: Number(src.groupWeight !== undefined ? src.groupWeight : 100) || 100,
        scanDepth: (src.scanDepth !== undefined ? src.scanDepth : null),
        caseSensitive: (src.caseSensitive !== undefined ? src.caseSensitive : null),
        matchWholeWords: (src.matchWholeWords !== undefined ? src.matchWholeWords : null),
        vectorized: !!src.vectorized,
        extensions: (src.extensions && typeof src.extensions === 'object') ? src.extensions : {},
        extra: (src.extra && typeof src.extra === 'object') ? src.extra : {},
    };
}

/* ============================ 正则：剥壳 / 归一 / ST 导出（cardwriter） ============================ */

/**
 * 剥掉 AI 误加在正则外层的首尾成对 markdown 代码围栏（幂等无损）。
 * 关键：```html 围栏是 MVU 状态栏正则的有意渲染 fence（酒馆助手按 fence 建 iframe），必须保留；
 * 只剥 markdown/js/json/text 等非 html 语言壳，以及无语言标签的壳。
 */
export function stripRegexShell(input) {
    let s = String(input == null ? '' : input);
    const m = /^```([A-Za-z0-9_-]*)[ \t]*\r?\n([\s\S]*?)\r?\n```[ \t]*$/.exec(s.trim());
    if (!m) return s;
    const lang = String(m[1] || '').toLowerCase();
    if (lang === 'html' || lang === 'htm') return s; // 状态栏渲染围栏，保留
    return m[2];
}

function _numOrNull(v) {
    if (v === undefined || v === null || v === '') return null;
    const n = Number(v);
    return Number.isNaN(n) ? null : n;
}

function _placementFromSource(source) {
    const arr = [];
    if (source && source.user_input) arr.push(1);
    if (source && source.ai_output) arr.push(2);
    if (source && source.slash_command) arr.push(3);
    if (source && source.world_info) arr.push(4);
    if (source && source.reasoning) arr.push(5);
    return arr.length ? arr : [2];
}

/**
 * 单条正则归一（照抄 normalizeRegexScripts）：兼容 snake_case / destination / source，
 * 输出 ST 内部 camelCase 字段。opts.stripShell=true 时先剥非 html 代码壳。
 */
export function normalizeRegexScript(script, opts = {}) {
    const s = script || {};
    let findRegex = s.findRegex || s.find_regex || s.find || '';
    let replaceString = s.replaceString || s.replace_string || s.replace || '';
    if (opts.stripShell) {
        findRegex = stripRegexShell(findRegex);
        replaceString = stripRegexShell(replaceString);
    }
    const rawPlacement = s.placement !== undefined ? s.placement
        : (s.source ? _placementFromSource(s.source) : 2);
    const placement = Array.isArray(rawPlacement) ? rawPlacement : [rawPlacement];
    const dest = s.destination || {};
    const markdownOnly = s.markdownOnly !== undefined ? s.markdownOnly
        : (s.markdown_only !== undefined ? s.markdown_only
            : (dest.display !== undefined ? !!dest.display : false));
    const promptOnly = s.promptOnly !== undefined ? s.promptOnly
        : (s.prompt_only !== undefined ? s.prompt_only
            : (dest.prompt !== undefined ? !!dest.prompt : false));
    return {
        id: s.id || ('regex_script_' + Date.now() + '_' + Math.floor(Math.random() * 1e6)),
        scriptName: s.scriptName || s.script_name || s.name || '正则脚本',
        findRegex: String(findRegex),
        replaceString: String(replaceString),
        trimStrings: Array.isArray(s.trimStrings) ? s.trimStrings.slice() : (s.trim_strings || []),
        placement,
        disabled: s.disabled !== undefined ? !!s.disabled : (s.enabled !== undefined ? !s.enabled : false),
        markdownOnly: !!markdownOnly,
        promptOnly: !!promptOnly,
        runOnEdit: s.runOnEdit !== undefined ? !!s.runOnEdit : (s.run_on_edit !== undefined ? !!s.run_on_edit : false),
        substituteRegex: s.substituteRegex !== undefined ? Number(s.substituteRegex) || 0 : (s.substitute_regex !== undefined ? Number(s.substitute_regex) || 0 : 0),
        minDepth: _numOrNull(s.minDepth !== undefined ? s.minDepth : s.min_depth),
        maxDepth: _numOrNull(s.maxDepth !== undefined ? s.maxDepth : s.max_depth),
    };
}

/**
 * 导出为 ST 原生 RegexScript（照抄 _toStRegexScript）：
 * 严格 13 个 camelCase 字段；无名正则返回 null（ST 会变成 scriptName=undefined 脏条目）。
 */
export function toStRegexScript(s) {
    if (!s || typeof s !== 'object') return null;
    const rawName = String(s.scriptName || s.script_name || s.name || '').trim();
    if (!rawName) return null;
    const n = normalizeRegexScript(s);
    return {
        id: n.id || ('regex_script_' + Date.now() + '_' + Math.floor(Math.random() * 1e6)),
        scriptName: rawName,
        findRegex: String(n.findRegex || ''),
        replaceString: String(n.replaceString || ''),
        trimStrings: Array.isArray(n.trimStrings) ? n.trimStrings.slice() : [],
        placement: Array.isArray(n.placement) && n.placement.length ? n.placement.slice() : [2],
        disabled: !!n.disabled,
        markdownOnly: !!n.markdownOnly,
        promptOnly: !!n.promptOnly,
        runOnEdit: !!n.runOnEdit,
        substituteRegex: Number(n.substituteRegex) || 0,
        minDepth: _numOrNull(n.minDepth),
        maxDepth: _numOrNull(n.maxDepth),
    };
}
