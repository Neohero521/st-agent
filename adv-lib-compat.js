/**
 * 双端运行时探针：酒馆（SillyTavern 1.19.x）+ 酒馆助手（JS-Slash-Runner 4.13.x）。
 *
 * 目标不是「猜版本」，而是每次动手前都知道四件事：
 *   1. 酒馆服务端到底几版（/version 的 pkgVersion / gitRevision）；
 *   2. 酒馆助手装没装、几版、暴露了哪些函数（逐函数 feature detect，不看版本号猜）；
 *   3. 当前上下文有哪些原生能力（variables.local、constants.unset、getPresetManager…）；
 *   4. 每个域该走哪条通道（TH → 原生 API → REST → DOM），以及降级原因。
 *
 * 所有探针都做了超时与兜底，任何一个失败都不阻断其它探针。
 */
import { getContext } from '../../../extensions.js';
import { fetchWithTimeout } from './adv-lib-net.js';
import { capReport, planChannels, versionVerdict, jsonSafe, cmpVersion, thRisk, parseVersion } from './adv-lib-compat-pure.js';

export const c = () => getContext();

let stVersionCache = null;
let stVersionAt = 0;

/** 找 TavernHelper 宿主：本窗 → parent（扩展被塞进 iframe 的极端情况）→ top */
export function thApi() {
    const cands = [];
    try { if (globalThis.TavernHelper) cands.push(globalThis.TavernHelper); } catch { /* ignore */ }
    try { if (window && window.TavernHelper) cands.push(window.TavernHelper); } catch { /* ignore */ }
    try { if (window.parent && window.parent !== window && window.parent.TavernHelper) cands.push(window.parent.TavernHelper); } catch { /* ignore */ }
    try { if (window.top && window.top !== window && window.top.TavernHelper) cands.push(window.top.TavernHelper); } catch { /* ignore */ }
    const api = cands.find(h => h && typeof h === 'object') || null;
    if (api) return api;
    // 退路：JSR 把实现挂在 window.parent 的 TavernHelper 上，个别版本是 getter
    try {
        const ctx = c();
        if (ctx && ctx.TavernHelper) return ctx.TavernHelper;
    } catch { /* ignore */ }
    return null;
}

export function hasTH(fn) {
    const api = thApi();
    return !!(api && typeof api[fn] === 'function');
}

export function thVersion() {
    const api = thApi();
    if (!api) return null;
    try { return api.getTavernHelperVersion?.() ?? api.getFrontendVersion?.() ?? null; } catch { return null; }
}

/** 酒馆助手可能比 st-agent 晚初始化：等它就绪（轮询 + 事件双保险），超时不抛错 */
export async function waitTavernHelper({ timeout = 4000, interval = 120 } = {}) {
    if (thApi()) return thApi();
    const start = Date.now();
    const events = (() => {
        try { return c().eventTypes || {}; } catch { return {}; }
    })();
    const readyEvents = [events.APP_READY, 'app_ready'].filter(Boolean);
    await new Promise(resolve => {
        let done = false;
        const finish = () => {
            if (done) return;
            done = true;
            cleanup();
            resolve();
        };
        const timer = setInterval(() => {
            if (thApi()) finish();
            else if (Date.now() - start >= timeout) finish();
        }, interval);
        const src = (() => { try { return c().eventSource; } catch { return null; } })();
        const handlers = readyEvents.map(ev => {
            const handler = () => { if (thApi()) finish(); };
            try { src?.on?.(ev, handler); } catch { /* ignore */ }
            return [ev, handler];
        });
        function cleanup() {
            clearInterval(timer);
            for (const [ev, handler] of handlers) {
                try { src?.removeListener?.(ev, handler); } catch { /* ignore */ }
            }
        }
    });
    return thApi();
}

/** 酒馆服务端版本（/version）。30 秒缓存；失败不抛，返回 {unknown:true} */
export async function stVersionInfo({ fresh = false, ttl = 30000 } = {}) {
    if (!fresh && stVersionCache && Date.now() - stVersionAt < ttl) return stVersionCache;
    try {
        const res = await fetchWithTimeout('/version', { method: 'GET' }, 8000);
        const data = await res.json();
        stVersionCache = {
            pkgVersion: data?.pkgVersion || data?.version || null,
            gitRevision: data?.gitRevision || null,
            gitBranch: data?.gitBranch || null,
            commitDate: data?.commitDate || null,
            agent: data?.agent || null,
            unknown: false,
        };
    } catch (err) {
        stVersionCache = { pkgVersion: null, unknown: true, error: (err && err.message) || String(err) };
    }
    stVersionAt = Date.now();
    return stVersionCache;
}

/** 当前上下文里的原生能力（只探测函数/字段在不在，不调用） */
export function stFeatures() {
    let ctx = null;
    try { ctx = c(); } catch { /* ignore */ }
    const has = k => !!(ctx && typeof ctx[k] === 'function');
    return {
        getContext: !!ctx,
        eventSource: !!(ctx && ctx.eventSource),
        variablesLocal: !!(ctx && ctx.variables && ctx.variables.local),
        variablesGlobal: !!(ctx && ctx.variables && ctx.variables.global),
        constantsUnset: !!(ctx && ctx.constants && ctx.constants.unset !== undefined),
        deleteMessage: has('deleteMessage'),
        deleteLastMessage: has('deleteLastMessage'),
        addOneMessage: has('addOneMessage'),
        updateMessageBlock: has('updateMessageBlock'),
        printMessages: has('printMessages'),
        reloadCurrentChat: has('reloadCurrentChat'),
        saveChat: has('saveChat'),
        setExtensionPrompt: has('setExtensionPrompt'),
        writeExtensionField: has('writeExtensionField'),
        writeExtensionFieldBulk: has('writeExtensionFieldBulk'),
        getOneCharacter: has('getOneCharacter'),
        unshallowCharacter: has('unshallowCharacter'),
        getPresetManager: has('getPresetManager'),
        getCharacters: has('getCharacters'),
        loadWorldInfo: has('loadWorldInfo'),
        saveWorldInfo: has('saveWorldInfo'),
        reloadWorldInfoEditor: has('reloadWorldInfoEditor'),
        executeSlash: has('executeSlashCommandsWithOptions'),
        registerFunctionTool: has('registerFunctionTool'),
        generateRaw: has('generateRaw'),
        fetch: typeof fetch === 'function',
        extensionSettings: !!(ctx && ctx.extensionSettings),
    };
}

/** 酒馆助手能力报告（带版本） */
export function jsrInfo() {
    const api = thApi();
    if (!api) return { installed: false, version: null, caps: capReport(null), methods: 0 };
    let version = null;
    try { version = api.getTavernHelperVersion?.() ?? api.getFrontendVersion?.() ?? null; } catch { /* ignore */ }
    const caps = capReport(api);
    return { installed: true, version, caps, methods: caps.methods, risk: { read: Object.keys(api).length } };
}

/**
 * 全量探针：给 st.probe 与面板用。
 * @returns {Promise<object>}
 */
export async function probe({ fresh = false, wait = 0 } = {}) {
    if (wait > 0 && !thApi()) await waitTavernHelper({ timeout: wait });
    const st = await stVersionInfo({ fresh });
    const jsr = jsrInfo();
    const features = stFeatures();
    const channels = planChannels({ th: thApi(), stVersion: st.pkgVersion, features });
    const verdict = versionVerdict({ stVersion: st.pkgVersion, jsrVersion: jsr.version });
    return {
        ok: !!features.getContext,
        st,
        jsr,
        features,
        channels,
        verdict,
        notes: verdict.notes,
    };
}

/** 调一个 TavernHelper 函数：不存在就给出可执行建议，而不是 TypeError: not a function */
export async function thCall(fn, args = [], { required = true } = {}) {
    const api = thApi();
    if (!api) {
        if (!required) return { ok: false, reason: '酒馆助手未安装' };
        throw new Error('酒馆助手（JS-Slash-Runner）未安装或未初始化：这条通道不可用，改用原生通道或先装 JSR 4.x');
    }
    if (typeof api[fn] !== 'function') {
        const hint = `酒馆助手 v${thVersion() || '?'} 没有 ${fn}（该版本低于 4.x 或函数已更名）`;
        if (!required) return { ok: false, reason: hint };
        throw new Error(hint);
    }
    try {
        const value = await api[fn](...(Array.isArray(args) ? args : [args]));
        return { ok: true, value };
    } catch (err) {
        const e = err instanceof Error ? err : new Error(String(err));
        e.thFn = fn;
        throw e;
    }
}

/** 软调用：失败返回 null，供「有就用、没有就降级」的场景 */
export async function thSoft(fn, args = []) {
    try {
        const r = await thCall(fn, args, { required: false });
        return r.ok ? r.value : null;
    } catch {
        return null;
    }
}

/** 事件名表：优先用 JSR 的 tavern_events（与 ST 常量一一对应，含 reasonings 等新事件） */
export function eventCatalog() {
    const api = thApi();
    const tavern = api?.tavern_events || {};
    const iframe = api?.iframe_events || {};
    const ctxTypes = (() => { try { return c().eventTypes || {}; } catch { return {}; } })();
    const merge = (a, b) => {
        const out = {};
        for (const [k, v] of Object.entries(a || {})) out[k] = v;
        for (const [k, v] of Object.entries(b || {})) if (!(k in out)) out[k] = v;
        return out;
    };
    return {
        tavern: merge(ctxTypes, tavern),
        iframe,
        source: api?.tavern_events ? 'jsr' : 'st',
    };
}

/**
 * 通道执行器：按 planChannels 给定的顺序尝试，每一级失败都记录错误。
 * runners: { th: fn, 'st-api': fn, rest: fn }
 */
export async function runByChannels(domain, runners, { probeResult } = {}) {
    const p = probeResult || await probe();
    const plan = p.channels?.[domain]?.channels || ['th', 'st-api'];
    const tried = [];
    for (const ch of plan) {
        const fn = runners[ch];
        if (!fn) continue;
        try {
            const value = await fn();
            tried.push(`${ch}:ok`);
            return { ok: true, channel: ch, value, tried };
        } catch (err) {
            tried.push(`${ch}:${(err && err.message) || err}`);
        }
    }
    const err = new Error(`「${domain}」所有通道都失败：${tried.join(' | ')}`);
    err.tried = tried;
    throw err;
}

export function thFnList() {
    const api = thApi();
    if (!api) return [];
    return Object.keys(api).filter(k => typeof api[k] === 'function').sort();
}

export function apiSummary() {
    const api = thApi();
    if (!api) return null;
    return {
        version: thVersion(),
        taverVersion: (() => { try { return api.getTavernVersion?.() ?? null; } catch { return null; } })(),
        methods: thFnList().length,
    };
}

export { capReport, planChannels, versionVerdict, jsonSafe, cmpVersion, parseVersion, thRisk };