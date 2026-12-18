import { getContext } from '../../../extensions.js';
import { thApi, thCall, thFnList, thVersion, jsrInfo, jsonSafe } from './jsr-bridge.js';

const RESULT_LIMIT = 12000;

function clip(value) {
    const safe = jsonSafe(value, { maxDepth: 10, maxString: RESULT_LIMIT });
    const text = typeof safe === 'string' ? safe : JSON.stringify(safe);
    return text.length > RESULT_LIMIT
        ? `${text.slice(0, RESULT_LIMIT)}\n…（结果已截断，共 ${text.length} 字符）`
        : safe;
}

function ctx() {
    try { return getContext(); } catch { return null; }
}

async function stVersion() {
    try {
        const res = await fetch('/version', { method: 'GET' });
        return res.ok ? await res.json() : null;
    } catch {
        return null;
    }
}

export function helperInfo() {
    const info = jsrInfo();
    if (!info.installed) return { online: false, version: null, methods: 0 };
    return { online: true, version: info.version, methods: info.methods };
}

export const CONTROL_TOOLS = [
    {
        name: 'runtime.info',
        kind: 'read',
        desc: '只读探测当前 Agent 运行环境：SillyTavern 版本、JS-Slash-Runner/酒馆助手版本与方法数量、可选文件桥接状态、当前聊天 ID 与消息数。',
        params: {},
        run: async () => {
            const c = ctx();
            const version = await stVersion();
            return {
                ok: true,
                sillytavern: version ? { version: version.pkgVersion || version.version, revision: version.gitRevision || null } : null,
                js_slash_runner: helperInfo(),
                bridge: !!window.__staBridgeOnline,
                chat: c ? {
                    chatId: c.chatId || null,
                    messageCount: Array.isArray(c.chat) ? c.chat.length : 0,
                    mainApi: c.mainApi || null,
                } : null,
            };
        },
    },
    {
        name: 'th.api',
        kind: 'read',
        desc: '列出 JS-Slash-Runner 暴露的 TavernHelper 方法名；可传 query 按名称过滤。需要调用具体方法时用 th.call。',
        params: { query: 'string 可选过滤词，例如 generate / variable / event / slash' },
        run: async a => {
            const api = thApi();
            if (!api) return { ok: false, installed: false, methods: [], hint: '未检测到 JS-Slash-Runner / TavernHelper。' };
            let methods = thFnList();
            const q = String(a?.query || '').trim().toLowerCase();
            if (q) methods = methods.filter(n => n.toLowerCase().includes(q));
            return { ok: true, installed: true, version: thVersion(), count: methods.length, methods: methods.slice(0, 1000) };
        },
    },
    {
        name: 'th.call',
        kind: 'exec',
        desc: '通用调用 JS-Slash-Runner 的 TavernHelper 任意方法。args 必须是位置参数数组；不确定方法名或参数时先 th.api 查询。该工具可执行页面内操作，属于高危调用，必须经用户批准。',
        params: {
            fn: 'string TavernHelper 方法名',
            args: 'array 可选位置参数数组，例如 ["当前角色"] 或 [{type:"global"}]',
        },
        run: async a => {
            const fn = String(a?.fn || '').trim();
            if (!fn) throw new Error('th.call 需要 fn');
            const args = Array.isArray(a?.args) ? a.args : [];
            const r = await thCall(fn, args);
            return { ok: true, fn, result: clip(r.value) };
        },
    },
    {
        name: 'st.command',
        kind: 'exec',
        desc: '执行一条 SillyTavern STscript 斜杠命令（例如 /echo、/trigger、/sendas 等当前酒馆已注册命令）。属于高危操作，必须经用户批准。',
        params: { command: 'string 以 / 开头的完整 STscript' },
        run: async a => {
            const command = String(a?.command || '').trim();
            if (!command.startsWith('/')) throw new Error('st.command 需要以 / 开头的命令');
            const c = ctx();
            if (typeof c?.executeSlashCommandsWithOptions === 'function') {
                const result = await c.executeSlashCommandsWithOptions(command, { showOutput: false });
                return { ok: true, via: 'SillyTavern.executeSlashCommandsWithOptions', result: clip(result) };
            }
            // 旧版/裁剪版 context 没透出 ST 原生执行器时，JSR 的 triggerSlash 是等价回退。
            const th = thApi();
            if (typeof th?.triggerSlash === 'function') {
                const result = await th.triggerSlash(command);
                return { ok: true, via: 'TavernHelper.triggerSlash', result: clip(result) };
            }
            throw new Error('当前环境既没有 executeSlashCommandsWithOptions，也没有 TavernHelper.triggerSlash');
        },
    },
    {
        name: 'js.eval',
        kind: 'exec',
        desc: '在酒馆页面全局作用域执行一段异步 JavaScript。可通过 ctx 获取 getContext()，通过 th 获取 TavernHelper；用于没有专用工具的一次性操控。任意页面脚本均为高危操作，必须经用户批准，不要执行来源不明的代码。',
        params: { code: 'string 异步函数体，可使用 return；例如 return ctx.chatId' },
        run: async a => {
            const code = String(a?.code || '');
            if (!code.trim()) throw new Error('js.eval 需要 code');
            let fn;
            try {
                fn = new AsyncFunction('ctx', 'th', `"use strict";\n${code}`);
            } catch (e) {
                throw new Error(`JavaScript 语法错误：${e.message}`);
            }
            const value = await fn(ctx(), thApi());
            return { ok: true, result: clip(value) };
        },
    },
    {
        name: 'ui.reload',
        kind: 'write',
        desc: '在短暂延迟后刷新酒馆页面。仅在通过 th.call/st.command 改动了需要前端重载的状态后使用。',
        params: {},
        run: async () => {
            setTimeout(() => location.reload(), 800);
            return { ok: true, note: '页面将在约 1 秒后刷新' };
        },
    },
];

// AsyncFunction 构造器显式命名，避免某些打包器把全局 Function 静态化。
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
