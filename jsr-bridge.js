import { getContext } from '../../../extensions.js';

function hostContext() {
    try { return getContext(); } catch { return null; }
}

/** 查找 JS-Slash-Runner 暴露的 TavernHelper，兼容 iframe/top 挂载。 */
export function thApi() {
    const candidates = [];
    try { if (globalThis.TavernHelper) candidates.push(globalThis.TavernHelper); } catch { /* ignore */ }
    try { if (window?.TavernHelper) candidates.push(window.TavernHelper); } catch { /* ignore */ }
    try { if (window.parent && window.parent !== window && window.parent.TavernHelper) candidates.push(window.parent.TavernHelper); } catch { /* ignore */ }
    try { if (window.top && window.top !== window && window.top.TavernHelper) candidates.push(window.top.TavernHelper); } catch { /* ignore */ }
    const found = candidates.find(api => api && typeof api === 'object');
    if (found) return found;
    try { return hostContext()?.TavernHelper || null; } catch { return null; }
}

export function thVersion() {
    const api = thApi();
    if (!api) return null;
    try { return api.getTavernHelperVersion?.() ?? api.getFrontendVersion?.() ?? null; } catch { return null; }
}

export function thFnList() {
    const api = thApi();
    if (!api) return [];
    return Object.keys(api).filter(key => typeof api[key] === 'function').sort();
}

export function jsrInfo() {
    const api = thApi();
    if (!api) return { installed: false, version: null, methods: 0 };
    return { installed: true, version: thVersion(), methods: thFnList().length };
}

export async function thCall(fn, args = [], { required = true } = {}) {
    const api = thApi();
    if (!api) {
        if (!required) return { ok: false, reason: 'JS-Slash-Runner 未安装或未初始化' };
        throw new Error('未检测到 JS-Slash-Runner / TavernHelper');
    }
    if (typeof api[fn] !== 'function') {
        throw new Error(`TavernHelper.${fn} 不是可用方法；可先调用 th.api 查询当前版本支持的方法`);
    }
    try {
        return { ok: true, value: await api[fn](...(Array.isArray(args) ? args : [args])) };
    } catch (error) {
        const e = error instanceof Error ? error : new Error(String(error));
        e.thFn = fn;
        throw e;
    }
}

/** 将宿主返回的 DOM/循环引用/大字符串裁剪成可 JSON 化的工具结果。 */
export function jsonSafe(value, depth = 0) {
    const maxDepth = 8;
    const maxString = 20000;
    if (value === null || value === undefined) return value ?? null;
    const type = typeof value;
    if (type === 'string') return value.length > maxString ? `${value.slice(0, maxString)}…(${value.length} chars)` : value;
    if (type === 'number' || type === 'boolean') return value;
    if (type === 'bigint') return String(value);
    if (type === 'function' || type === 'symbol') return undefined;
    if (depth >= maxDepth) return Array.isArray(value) ? `[array ${value.length}]` : '[object]';
    if (Array.isArray(value)) {
        return value.slice(0, 500).map(item => {
            const next = jsonSafe(item, depth + 1);
            return next === undefined ? null : next;
        });
    }
    if (type === 'object') {
        if (value instanceof Date) return value.toISOString();
        const out = {};
        let count = 0;
        for (const [key, item] of Object.entries(value)) {
            if (count++ > 500) { out.__truncated__ = true; break; }
            const next = jsonSafe(item, depth + 1);
            if (next !== undefined) out[key] = next;
        }
        return out;
    }
    return String(value);
}
