/**
 * 旧版写卡数据残留识别与文本清洗（纯函数层）。
 *
 * 这里只认两类证据：
 * 1. 旧 ST Agent 自己使用的 id / 名称 / 正文标记；
 * 2. 被错误写进角色卡正文的 Agent 协议残片（tool_call / tool_result / final / upsert 块）。
 *
 * 不根据“开场白 / 世界书 / MVU”等业务词猜测用户自创内容，避免把用户自己的预设、
 * 脚本或世界书误判成插件残留。无法证明归属的条目只计数展示，由用户在酒馆 UI 中处理。
 */

export const OWN_KEY_RE = /^(?:st[-_]?agent|stagent)(?=$|[-_:.])/i;
export const OWN_ID_RE = /^(?:stagent|st[-_]agent)(?:[-_.:]|$)/i;
export const OWN_NAME_RE = /^\s*[[【(（]?\s*ST[ _-]?Agent(?:\s|[-_:：\]】)）]|$)/i;
export const OWN_CONTENT_MARK = '[st-agent]';

const PROTOCOL_PATTERNS = [
    { code: 'tool_call', re: /<\/?\s*(?:tool_call|invoke|function_calls|calls)\b/i },
    { code: 'tool_result', re: /<\/?\s*tool_result\b/i },
    { code: 'final_tag', re: /<\/?\s*final\b/i },
    { code: 'plan_tag', re: /<\/?\s*plan\b/i },
    { code: 'upsert_block', re: /:::\s*upsert\s+(?:script|regex)\b/i },
    { code: 'bad_call_name', re: /<[A-Za-z_]{0,12}call_call\b/i },
];

export function isOwnInjectKey(key) {
    return OWN_KEY_RE.test(String(key ?? '').trim());
}

export function isOwnId(id) {
    return OWN_ID_RE.test(String(id ?? '').trim());
}

export function isOwnName(name) {
    return OWN_NAME_RE.test(String(name ?? '').trim());
}

/** 识别一条宿主数据是否由旧版 ST Agent 明确写入。 */
export function classifyOwnership(item = {}) {
    const id = String(item.id ?? item.uid ?? item.key ?? '');
    const name = String(item.name ?? item.scriptName ?? item.comment ?? item.title ?? item.key ?? '');
    const content = String(item.content ?? item.value ?? item.findRegex ?? item.replaceString ?? '');
    const reasons = [];
    if (id && (OWN_ID_RE.test(id) || OWN_KEY_RE.test(id))) reasons.push('id');
    if (name && OWN_NAME_RE.test(name)) reasons.push('name');
    if (content.slice(0, 400).includes(OWN_CONTENT_MARK)) reasons.push('content-mark');
    return { owned: reasons.length > 0, reasons };
}

/** 返回文本中命中的 Agent 协议残片类型。 */
export function protocolMarkers(text) {
    const s = String(text ?? '');
    if (!s) return [];
    return PROTOCOL_PATTERNS.filter(p => p.re.test(s)).map(p => p.code);
}

function unwrapOuterFence(text) {
    const s = String(text || '').trim();
    const fence = /^```[^\r\n]*\r?\n([\s\S]*?)\r?\n```\s*$/.exec(s);
    return fence ? fence[1].trim() : s;
}

function decodeEscapedNewlines(text) {
    let s = String(text || '');
    // 角色卡字段里若被二次 JSON 转义，会出现整段没有真实换行、却有大量字面 \n。
    // 只在这种明显场景还原，避免改动本来就该包含反斜杠 n 的正则/代码。
    if (!/[\r\n]/.test(s) && (s.match(/\\n/g) || []).length >= 2) {
        s = s.replace(/\\r\\n/g, '\n').replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\"/g, '"');
    }
    return s;
}

/**
 * 清洗被误写入角色卡文本字段的 Agent 协议。
 * 优先保留 <final> 结论；没有 final 时删除工具调用/结果/计划块和 upsert 输出块。
 */
export function sanitizeGeneratedText(input) {
    let s = String(input ?? '');
    if (!s.trim()) return { text: '', changed: false, markers: [] };

    const markers = protocolMarkers(s);

    const closedFinal = [...s.matchAll(/<final[^>]*>([\s\S]*?)<\/final\s*>/gi)]
        .map(m => m[1].trim())
        .filter(Boolean);
    if (closedFinal.length) {
        s = closedFinal[closedFinal.length - 1];
    } else {
        // 成对协议块整体删除。
        const pairedTag = /<(tool_call|tool_result|invoke|function_calls|calls|plan)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;
        s = s.replace(pairedTag, '');

        // 被输出上限切断、没有闭合的工具块：从开标签一直截到末尾。
        const unclosedTool = /<(tool_call|tool_result|invoke|function_calls|calls)\b[\s\S]*$/i;
        s = s.replace(unclosedTool, '');

        // 未闭合 final 中已经生成的正文要保留。
        const openFinal = /<final[^>]*>([\s\S]*)$/i.exec(s);
        if (openFinal) s = openFinal[1];
        s = s.replace(/<\/?final[^>]*>/gi, '');

        // 旧写卡器的 upsert 输出块：先删闭合块，再删被截断的未闭合块。
        s = s.replace(/:::\s*upsert\s+(?:script|regex)\b[\s\S]*?\n:::\s*/gi, '');
        s = s.replace(/:::\s*upsert\s+(?:script|regex)\b[\s\S]*$/gi, '');
    }

    s = decodeEscapedNewlines(s);

    const beforeLabel = s;
    s = s.replace(/^\s*(?:开场白|首次消息|第一句话|first[_\s-]?message)\s*[:：]\s*/i, '');
    s = s.replace(
        /^\s*(?:好的[，,。!！]?\s*)?(?:以下是|这是)(?:为你|为您)?(?:生成的?)?(?:开场白|问候语|首次消息|第一句话|first[_\s-]?message)[^\n]{0,60}?[:：]\s*/i,
        '',
    );
    s = s.replace(/^\s*(?:开场白|问候语|首次消息|first[_\s-]?message)\s*(?:如下|如下所示)?\s*[:：]?\s*\r?\n+/i, '');
    if (s !== beforeLabel && !markers.includes('chatty_label')) markers.push('chatty_label');

    // 去掉说明前缀后，正文可能整体包在一层 Markdown 代码围栏里。
    s = unwrapOuterFence(s);

    // 删除清理后留下的 3 行以上连续空行。
    s = s.replace(/[ \t]+\r?\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

    const original = String(input ?? '');
    return { text: s, changed: s !== original.trim(), markers };
}

/** 递归展开 JSR 脚本树，保留 folder 路径用于展示。 */
export function flattenScriptTrees(trees, scope) {
    const out = [];
    const walk = (nodes, path = []) => {
        for (const node of Array.isArray(nodes) ? nodes : []) {
            if (!node || typeof node !== 'object') continue;
            const nodePath = [...path, String(node.name || node.id || '未命名')];
            if (Array.isArray(node.scripts)) {
                walk(node.scripts, nodePath);
                continue;
            }
            if (node.id || node.name || typeof node.content === 'string') {
                const ownership = classifyOwnership({ id: node.id, name: node.name, content: node.content });
                out.push({
                    category: 'scripts',
                    scope,
                    id: String(node.id ?? ''),
                    name: String(node.name ?? node.id ?? '未命名脚本'),
                    path: nodePath.join(' / '),
                    owned: ownership.owned,
                    reasons: ownership.reasons,
                    chars: String(node.content ?? '').length,
                    node,
                });
            }
        }
    };
    walk(trees);
    return out;
}

/** 汇总扫描结果；未知条目不自动勾选删除。 */
export function summarizeResidue(scan) {
    const groups = [
        ['textFixes', '角色卡文本残片'],
        ['chatMessages', '当前聊天消息残片'],
        ['injects', '全局注入槽'],
        ['presetPrompts', '预设提示词'],
        ['regexes', '正则脚本'],
        ['scripts', 'JSR 脚本'],
        ['worldEntries', '世界书条目'],
        ['triggers', '旧事件触发器'],
    ];
    const summary = {};
    let removable = 0;
    for (const [key] of groups) {
        const items = Array.isArray(scan?.[key]) ? scan[key] : [];
        const auto = items.filter(x => x.auto === true || (x.auto !== false && (x.owned || x.residue)));
        summary[key] = { total: items.length, auto: auto.length };
        removable += auto.length;
    }
    summary.removable = removable;
    return summary;
}
