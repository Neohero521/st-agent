/**
 * 历史压缩的纯函数层（不依赖酒馆运行时）。
 *
 * 对齐 deepseek-harness compaction 的 tool-pairing 思路：硬裁剪不能把
 * 「一次 assistant 工具调用」和它后面的 tool_result 从中间切开，否则模型看到的是
 * 没有回执的调用或没有调用的回执，容易继续编造结果。本插件用文本协议而非原生
 * tool role，因此按 <tool_call>/<tool_result> 标记识别配对。
 */

export function sumChars(list) {
    return (Array.isArray(list) ? list : []).reduce(
        (n, m) => n + (typeof m?.content === 'string' ? m.content.length : 0),
        0,
    );
}

export function isToolResultMessage(m) {
    return m?.role === 'user' && /^\s*<tool_result\b/i.test(String(m.content || ''));
}

export function messageHasToolCall(m) {
    return m?.role === 'assistant' && /<[A-Za-z_]{0,12}call\b/i.test(String(m.content || ''));
}

function hasToolMarkup(m) {
    const s = String(m?.content || '');
    return /<tool_result\b/i.test(s) || /<[A-Za-z_]{0,12}call\b/i.test(s);
}

/**
 * 压缩历史。
 * @param {Array} list 消息数组（第一条通常是 system）
 * @param {number} cap 总字符预算
 * @param {object} [opts]
 * @param {number} [opts.bodyMinChars=8000] 对话部分保底预算
 */
export function compactHistory(list, cap = 24000, opts = {}) {
    const arr = Array.isArray(list) ? list : [];
    const bodyMinChars = Number(opts.bodyMinChars) || 8000;
    if (sumChars(arr) <= cap) return arr;

    // ① 先压短早期普通长消息；最近 3 条不动，工具协议消息不做半截截断
    //    （它们在入栈时已经过 pruneResultText/spill 处理，再按字符砍会破坏 JSON 配对）。
    const compacted = arr.map((m, i) => {
        if (i <= 1) return m;
        if (i >= arr.length - 3) return m;
        if (typeof m.content !== 'string') return m;
        if (m.content.length <= 600 || hasToolMarkup(m)) return m;
        return { ...m, content: m.content.slice(0, 400) + `\n…（早期结果已压缩，原 ${m.content.length} 字符）` };
    });
    if (sumChars(compacted) <= cap) return compacted;

    // ② 仍超预算：system 必留，其余从最新向前装到预算。
    const head = compacted[0] && compacted[0].role === 'system' ? [compacted[0]] : [];
    const body = compacted.slice(head.length);
    const bodyCap = Math.max(bodyMinChars, cap - sumChars(head));

    const lengths = body.map(m => (typeof m.content === 'string' ? m.content.length : 0));
    let used = 0;
    let start = body.length;
    for (let i = body.length - 1; i >= 0; i--) {
        // 至少保留最新 2 条，避免只剩一条工具结果或半句 assistant。
        if (body.length - start >= 2 && used + lengths[i] > bodyCap) break;
        used += lengths[i];
        start = i;
    }

    // ③ 配对回补：裁剪起点若落在一串 tool_result 上，向前把这串结果对应的
    //    assistant 调用消息一起保留（宁可略超预算，也不制造孤儿回执）。
    let paired = false;
    if (start < body.length && isToolResultMessage(body[start])) {
        while (start > 0 && isToolResultMessage(body[start - 1])) start--;
        if (start > 0 && messageHasToolCall(body[start - 1])) {
            start--;
            paired = true;
        }
    }

    const kept = body.slice(start);
    const omitted = start;
    if (omitted > 0) {
        const note = paired
            ? `（更早的 ${omitted} 条上下文已省略；为保持工具调用与回执配对，额外保留了边界处的调用消息）`
            : `（更早的 ${omitted} 条上下文已省略，只为控住窗口）`;
        kept.unshift({ role: 'user', content: note });
    }
    return [...head, ...kept];
}
