/**
 * 隔离层（v1.55）：让「装了这个扩展」不等于「正常聊天被它带节奏」。
 *
 * 这个扩展要在酒馆里干活，就必然有几条能漏进**所有**聊天请求的通道（详见
 * adv-lib-isolation-pure.js 顶部注释）。v1.50.1 只解决了其中一条（ToolManager），
 * 剩下的扩展注入槽、预设提示词、事件触发器、全局正则仍然能让「别的输入框发出去的内容」
 * 被插件影响。这一层负责：
 *   ① 认领：只认带插件署名（id 前缀 / 名字署名 / [st-agent] 标记）的产物；
 *   ② 启动即静默：每次启动清掉工具注册与自己的注入槽，不等用户发现；
 *   ③ 可核对可回滚：st.isolate 一条命令扫全通道、按需清理；预设改动前留快照可还原。
 */

import { getContext } from '../../../extensions.js';
import { settings } from './index-state.js';
import { isOwnInjectKey, promptLooksOurs, regexLooksOurs, summarizeLeaks } from './adv-lib-isolation-pure.js';

const c = () => getContext();
const th = () => globalThis.TavernHelper;

function len(v) {
    if (v == null) return 0;
    if (typeof v === 'string') return v.length;
    if (typeof v === 'object') return String(v.value ?? v.content ?? '').length;
    return String(v).length;
}

/** ToolManager 里现在挂着哪些工具（兼容数组和对象两种存法） */
function toolManagerNames() {
    try {
        const list = c()?.ToolManager?.tools;
        if (Array.isArray(list)) return list.map(t => t?.name).filter(Boolean);
        if (list && typeof list === 'object') return Object.keys(list);
        return [];
    } catch {
        return [];
    }
}

/** 本插件注册进 ToolManager 的工具名（总入口 stagent + 旧版 stagent_* 批量） */
export function ownToolNames(names = toolManagerNames()) {
    return names.filter(n => n === 'stagent' || String(n).startsWith('stagent_'));
}

function injectList() {
    const raw = c()?.extensionPrompts || {};
    return Object.entries(raw).map(([key, v]) => ({
        key,
        chars: len(v),
        position: typeof v === 'object' ? v.position : undefined,
        depth: typeof v === 'object' ? v.depth : undefined,
        value: typeof v === 'object' ? String(v.value ?? '') : String(v ?? ''),
    }));
}

function presetPrompts() {
    const api = th();
    if (!api?.getPreset) return { preset: null, prompts: [], source: 'no-tavern-helper' };
    try {
        const name = api.getLoadedPresetName?.() || 'in_use';
        const preset = api.getPreset('in_use');
        const prompts = [...(preset?.prompts || []), ...(preset?.prompts_unused || [])];
        return { preset: name, prompts, source: 'tavern-helper' };
    } catch (error) {
        return { preset: null, prompts: [], source: `error: ${error?.message || error}` };
    }
}

function triggerList() {
    try {
        const list = c()?.extensionSettings?.['st-agent-triggers'];
        return Array.isArray(list) ? list : [];
    } catch {
        return [];
    }
}

function globalRegexes() {
    try {
        const list = c()?.extensionSettings?.regex;
        return Array.isArray(list) ? list : [];
    } catch {
        return [];
    }
}

/** 只读盘点：现在到底有哪些通道会让正常聊天被影响 */
export function scanIsolation() {
    const preset = presetPrompts();
    const summary = summarizeLeaks({
        tools: ownToolNames(),
        injects: injectList(),
        presetPrompts: preset.prompts,
        triggers: triggerList(),
        regexes: globalRegexes(),
    });
    return {
        ok: true,
        quiet_mode: settings.quietMode !== false,
        chat_tools_toggle: !!settings.registerChatTools,
        preset: preset.preset,
        preset_source: preset.source,
        ...summary,
    };
}

/** 静默执行：清掉工具注册 + 自己的注入槽。只在「应该静默」时动手，绝不动用户自己的东西。
 *  force=true 时无视开关直接清（面板里的「一键清理」与 st.quiet 用它）。 */
export function enforceQuiet({ force = false } = {}) {
    const ctx = c();
    const removedTools = [];
    const clearedKeys = [];
    if (!ctx) return { ok: false, removedTools, clearedKeys };

    // 用户明确关掉「完全隔离」并且勾了「聊天工具」时，总入口是**故意**挂着的，启动时不能顺手摘掉。
    const purgeTools = force || settings.quietMode !== false || settings.registerChatTools !== true;
    const names = purgeTools ? ownToolNames() : [];
    if (names.length && typeof ctx.unregisterFunctionTool === 'function') {
        for (const name of names) {
            try {
                ctx.unregisterFunctionTool(name);
                removedTools.push(name);
            } catch { /* 单个失败不影响其它 */ }
        }
    }

    const prompts = ctx.extensionPrompts;
    if (prompts) {
        for (const key of Object.keys(prompts)) {
            if (!isOwnInjectKey(key)) continue;
            delete prompts[key];
            clearedKeys.push(key);
        }
    }
    return { ok: true, removedTools, clearedKeys };
}

/**
 * 定点清理。
 * @param {{deep?:boolean, confirm?:boolean, triggers?:boolean, disablesPreset?:boolean}} opts
 *   deep     —— 连预设提示词与全局正则一起处理（默认只清工具注册与注入槽，零风险）
 *   confirm  —— deep 时必填 true
 *   triggers —— 停用本插件的事件触发器（默认 true）
 */
export function cleanIsolation({ deep = false, confirm = false, triggers = true } = {}) {
    const result = { ok: true, ...enforceQuiet({ force: true }), triggers_stopped: 0, preset_removed: [], preset_disabled: [], regex_disabled: [] };

    if (triggers) {
        const list = triggerList();
        for (const t of list) {
            if (t && t.enabled !== false) {
                t.enabled = false;
                result.triggers_stopped += 1;
            }
        }
        if (result.triggers_stopped) c()?.saveSettingsDebounced?.();
    }

    if (!deep) return result;
    if (!confirm) throw new Error('deep 清理会改预设/全局正则，必须传 confirm:true');

    const api = th();
    const preset = presetPrompts();
    if (api?.updatePresetWith && preset.prompts.length) {
        const ours = preset.prompts.filter(promptLooksOurs);
        if (ours.length) {
            try {
                const ids = new Set(ours.map(p => String(p.id ?? '')));
                const names = new Set(ours.map(p => String(p.name ?? '')));
                api.updatePresetWith('in_use', cur => {
                    const mine = p => ids.has(String(p.id ?? '')) || names.has(String(p.name ?? ''));
                    const kept = (cur.prompts || []).filter(p => {
                        if (!mine(p)) return true;
                        // 已启用的直接摘掉；未启用的留在未启用区，避免误删用户手工整理过的内容
                        result.preset_removed.push({ id: p.id ?? null, name: p.name ?? null });
                        return false;
                    });
                    const unused = (cur.prompts_unused || []).filter(p => !mine(p));
                    cur.prompts = kept;
                    cur.prompts_unused = unused;
                    return cur;
                }, { render: 'debounced' });
            } catch (error) {
                result.preset_error = String(error?.message || error);
            }
        }
    }

    const regexes = globalRegexes();
    for (const r of regexes) {
        if (!r || r.disabled) continue;
        if (!regexLooksOurs(r)) continue;
        r.disabled = true;
        result.regex_disabled.push({ id: r.id ?? null, name: r.scriptName ?? null });
    }
    if (result.regex_disabled.length) c()?.saveSettingsDebounced?.();

    return result;
}

/* ------------------------------ 预设改动快照 ------------------------------ */

const SNAPSHOT_LIMIT = 300000;

/** 改预设前留一份快照（只留最近一次；预设特别大就不留，避免把 settings 撑爆） */
export function snapshotPreset(name = 'in_use') {
    const api = th();
    if (!api?.getPreset) return { ok: false, reason: '没有酒馆助手' };
    try {
        const preset = api.getPreset(name);
        const snap = {
            preset: name === 'in_use' ? (api.getLoadedPresetName?.() || name) : name,
            at: Date.now(),
            prompts: JSON.parse(JSON.stringify(preset?.prompts || [])),
            prompts_unused: JSON.parse(JSON.stringify(preset?.prompts_unused || [])),
        };
        const size = JSON.stringify(snap).length;
        if (size > SNAPSHOT_LIMIT) return { ok: false, reason: `预设 ${size} 字符，快照超限（${SNAPSHOT_LIMIT}），未保存` };
        settings.presetBackup = snap;
        c()?.saveSettingsDebounced?.();
        return { ok: true, chars: size, at: snap.at };
    } catch (error) {
        return { ok: false, reason: String(error?.message || error) };
    }
}

/** 把最近一次快照写回预设（preset.promptAdd/Edit 之前会自动留快照） */
export function restorePresetSnapshot({ confirm = false } = {}) {
    if (!confirm) throw new Error('还原会覆盖当前预设提示词，必须传 confirm:true');
    const snap = settings.presetBackup;
    if (!snap || !Array.isArray(snap.prompts)) throw new Error('还没有快照：只有 preset.promptAdd / promptEdit 等改动前会自动留一份');
    const api = th();
    if (!api?.updatePresetWith) throw new Error('没有酒馆助手的 updatePresetWith');
    const target = snap.preset || 'in_use';
    let restored = 0;
    api.updatePresetWith(target, cur => {
        restored = snap.prompts.length;
        cur.prompts = JSON.parse(JSON.stringify(snap.prompts));
        cur.prompts_unused = JSON.parse(JSON.stringify(snap.prompts_unused || []));
        return cur;
    }, { render: 'debounced' });
    return { ok: true, preset: target, restored, at: snap.at };
}
