/**
 * Agent 主循环的纯策略函数：未知工具纠错、临时错误判定、空轮重试、末步收尾。
 * 不依赖酒馆运行时，方便 node:test 直接覆盖。
 */

/** 编辑距离（Levenshtein），用于工具名拼写纠错。 */
export function levenshtein(a, b) {
    const s = String(a ?? '');
    const t = String(b ?? '');
    if (s === t) return 0;
    if (!s.length) return t.length;
    if (!t.length) return s.length;
    let prev = Array.from({ length: t.length + 1 }, (_, j) => j);
    for (let i = 1; i <= s.length; i++) {
        const cur = [i];
        for (let j = 1; j <= t.length; j++) {
            const cost = s[i - 1] === t[j - 1] ? 0 : 1;
            cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
        }
        prev = cur;
    }
    return prev[t.length];
}

/** 工具名的域前缀（第一个点之前）；没有点时整体作为域。 */
export function toolDomain(name) {
    const s = String(name || '');
    const i = s.indexOf('.');
    return i > 0 ? s.slice(0, i) : s;
}

/**
 * 从全部工具名里找最接近的候选。
 * 排序信号：同域优先 > 编辑距离 > 前缀包含；最多返回 limit 个。
 */
export function suggestTools(name, allNames, limit = 5) {
    const target = String(name || '').trim().toLowerCase();
    if (!target || !Array.isArray(allNames)) return [];
    const domain = toolDomain(target);
    const scored = [];
    for (const raw of allNames) {
        const cand = String(raw || '');
        if (!cand) continue;
        const low = cand.toLowerCase();
        const sameDomain = toolDomain(low) === domain;
        const dist = levenshtein(target, low);
        // 距离按名字长度归一，短名字容忍度更低
        const norm = dist / Math.max(target.length, low.length, 1);
        const prefixBoost = low.startsWith(domain + '.') || target.startsWith(toolDomain(low) + '.') ? -0.15 : 0;
        const containBoost = (low.includes(target) || target.includes(low)) ? -0.1 : 0;
        const score = norm + prefixBoost + containBoost + (sameDomain ? -0.25 : 0);
        // 明显离谱的不推荐：归一距离过大且没有包含关系
        if (norm > 0.55 && !low.includes(target) && !target.includes(low)) continue;
        scored.push({ name: cand, score, dist });
    }
    scored.sort((a, b) => a.score - b.score || a.dist - b.dist || a.name.localeCompare(b.name));
    const out = [];
    for (const item of scored) {
        if (!out.includes(item.name)) out.push(item.name);
        if (out.length >= limit) break;
    }
    return out;
}

/** 列出当前可用的工具域（按工具数量降序），用于「整个域都不存在」时指路。 */
export function toolDomains(allNames) {
    const counts = new Map();
    for (const n of allNames || []) {
        const d = toolDomain(n);
        if (!d) continue;
        counts.set(d, (counts.get(d) || 0) + 1);
    }
    return [...counts.entries()]
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([d, n]) => `${d}(${n})`);
}

/**
 * 旧版本专用工具域已在 v1.61 移除；这里只做迁移指路，避免模型按历史文档反复编造。
 */
const LEGACY_DOMAINS = new Set([
    'mvu', 'ejs', 'fe', 'wc', 'card', 'char', 'character', 'world', 'entry',
    'regex', 'script', 'preset', 'persona', 'var', 'msg', 'message', 'chat',
    'inject', 'gen', 'ops', 'book', 'lore',
]);

export function unknownToolHint(name, allNames) {
    const target = String(name || '').trim();
    const domain = toolDomain(target);
    const suggestions = suggestTools(target, allNames);
    const domains = toolDomains(allNames).slice(0, 24).join('、');
    const lines = [`未知工具：${target}。本次没有执行任何操作。`];
    if (LEGACY_DOMAINS.has(domain.toLowerCase())) {
        lines.push(`「${domain}.*」专用工具已移除；当前版本只保留 Agent 运行时与通用宿主通道。需要操作酒馆或酒馆助手时，先 th.api 查方法，再用 th.call；STscript 用 st.command，一次性页面逻辑用 js.eval。`);
    }
    if (suggestions.length) {
        lines.push(`名称最接近的可用工具：${suggestions.join('、')}。若参数不确定，先用只读工具或 th.api 查能力，不要猜工具名。`);
    } else {
        lines.push(`当前可用工具域：${domains}。`);
        lines.push('需要未封装的酒馆助手能力时用 th.call（先 th.api 查函数名与参数），需要原生斜杠命令时用 st.command。');
    }
    lines.push('请改用真实存在的工具重新输出这一条调用；若任务已无法用现有工具完成，直接用 <final> 说明缺什么。');
    return lines.join('\n');
}

/**
 * 生成请求的临时错误（可退避重试）：限流、网关/服务端 5xx、网络抖动、流锁。
 * 注意：中止、上下文超限、输出上限参数错误不属于这一类（上层有专门恢复分支）。
 */
export function isTransientGenerateError(error) {
    if (!error) return false;
    if (error?.name === 'AbortError' || error?.code === 'ABORT_ERR') return false;
    const msg = String(error?.message || error || '');
    if (/aborted|已中止|用户停止/i.test(msg)) return false;
    // 上下文 / token 类有独立的压缩与降档恢复，不能当普通抖动重试
    if (/maximum context|context[ _-]?(length|window)|prompt is too long|input is too long|reduce the length|超出.{0,10}(上下文|窗口)/i.test(msg)) return false;
    if (/max_tokens|max_completion_tokens|invalid.{0,12}max.?tokens?/i.test(msg)) return false;

    const status = Number(error?.status || error?.statusCode || error?.response?.status || 0);
    if (status === 408 || status === 409 || status === 425 || status === 429 || status >= 500) return true;
    if (/rate limit|too many requests|429|timeout|timed out|ETIMEDOUT|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|network|socket|fetch failed|bad gateway|gateway timeout|service unavailable|overloaded|capacity|pipeThrough|locked stream|ReadableStream/i.test(msg)) return true;
    return false;
}

/** 退避毫秒：1s、2s、4s… 上限 8s，带少量抖动避免齐刷重试。 */
export function backoffMs(attempt, base = 1000, cap = 8000) {
    const n = Math.max(0, Number(attempt) || 0);
    const exp = Math.min(cap, base * 2 ** n);
    return Math.min(Math.round(cap * 1.15), Math.round(exp * (0.85 + Math.random() * 0.3)));
}

function readHeader(headers, name) {
    if (!headers) return '';
    try {
        if (typeof headers.get === 'function') return headers.get(name) || '';
    } catch { /* 某些类 Headers 实现可能在异常输入时抛错，继续走普通对象读取 */ }
    const lower = name.toLowerCase();
    if (Object.prototype.hasOwnProperty.call(headers, name)) return String(headers[name] ?? '');
    if (Object.prototype.hasOwnProperty.call(headers, lower)) return String(headers[lower] ?? '');
    for (const key of Object.keys(headers)) {
        if (String(key).toLowerCase() === lower) return String(headers[key] ?? '');
    }
    return '';
}

/**
 * 解析服务端显式指定的重试等待（对齐 DSH llm-pi-ai）：
 * providerRetryAfterMs > retry-after-ms > retry-after（秒或 HTTP 日期）。
 * 返回 0 表示没有可用值。
 */
export function providerRetryAfterMs(error) {
    if (!error) return 0;
    const direct = Number(error.providerRetryAfterMs ?? error.retryAfterMs ?? error.retry_after_ms);
    if (Number.isFinite(direct) && direct > 0) return Math.round(direct);

    const headers = error.headers || error.response?.headers || error.cause?.headers;
    const msHeader = Number.parseFloat(readHeader(headers, 'retry-after-ms'));
    if (Number.isFinite(msHeader) && msHeader > 0) return Math.round(msHeader);

    const retryAfter = readHeader(headers, 'retry-after').trim();
    if (!retryAfter) return 0;
    if (/^\d+(?:\.\d+)?$/.test(retryAfter)) {
        const seconds = Number.parseFloat(retryAfter);
        return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds * 1000) : 0;
    }
    const dateMs = Date.parse(retryAfter);
    if (Number.isFinite(dateMs)) return Math.max(0, dateMs - Date.now());
    return 0;
}

/**
 * 临时错误的实际等待时间。服务端给了 Retry-After 时优先，但限制在 cap 内，
 * 避免一个超长限流窗口把前端 Agent 永久挂住；用户仍可随时停止。
 */
export function retryWaitMs(error, attempt, { cap = 10000 } = {}) {
    const serverMs = providerRetryAfterMs(error);
    if (serverMs > 0) return Math.min(serverMs, cap);
    return backoffMs(attempt);
}

/**
 * 用户中止生成时，从已经流出的文本里抢救可展示的正文前缀。
 * 截断在工具协议中间的 JSON 不展示；<final> 内的半句话保留。
 */
export function interruptedVisibleText(raw) {
    let s = String(raw ?? '');
    if (!s.trim()) return '';

    const finals = [...s.matchAll(/<final[^>]*>([\s\S]*?)<\/final\s*>/gi)]
        .map(m => m[1].trim())
        .filter(Boolean);
    if (finals.length) return finals[finals.length - 1];

    const openFinal = /<final[^>]*>([\s\S]*)$/i.exec(s);
    if (openFinal) {
        const tail = openFinal[1]
            .replace(/<\/?final[^>]*>/gi, '')
            .trim();
        if (tail) return tail;
    }

    // 正文后若已经开始工具调用，工具参数属于协议块，不能把半截 JSON 当回复展示。
    const toolStart = s.search(/<\/?(?:tool_call|tool|invoke|function_calls|calls)\b/i);
    if (toolStart >= 0) s = s.slice(0, toolStart);
    return s
        .replace(/<\/?final[^>]*>/gi, '')
        .replace(/<\/?(?:plan|reasoning|thinking)\b[^>]*>[\s\S]*?(?:<\/(?:plan|reasoning|thinking)\s*>)?/gi, '')
        .trim();
}

/**
 * 空轮（没有任何工具调用、也没有可展示结论）该怎么办。
 * @returns {'retry'|'stop'}
 */
export function emptyTurnAction({ shown = '', reasoningChars = 0, emptyRetries = 0, maxEmptyRetries = 2 } = {}) {
    if (String(shown || '').trim()) return 'stop';
    if (Number(emptyRetries) >= Number(maxEmptyRetries)) return 'stop';
    return 'retry';
}

export const EMPTY_RETRY_HINT = [
    '上一条回复没有可执行的工具调用，也没有最终结论（可能只输出了思考或被安全截断）。',
    '请直接继续：需要操作就输出完整的 <tool_call>（参数 JSON 完整闭合、不要写注释）；任务已完成就输出 <final> 中文结论。',
    '不要只输出思考过程，不要复述本提示。',
].join('\n');

/** 步数将尽时的收尾指令（在最后一个生成步之前注入一次）。 */
export function lastStepHint(steps, maxSteps) {
    if (Number(steps) !== Number(maxSteps)) return '';
    return `这是允许的最后一步（第 ${maxSteps} 步）。不要再发起新的工具调用；基于已有结果立即用 <final> 给出结论、已完成项和未完成项。`;
}
