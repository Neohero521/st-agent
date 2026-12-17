import { getContext } from '../../../extensions.js';
import { c, participants, indexOfId, roleOf, msgVars, parseValue, stringifyValue, persistChat, refreshMessage, varStore, readVar, writeVar, deleteVar, describeMessage, getMessages, setMessage, createMessage, deleteMessages, swipeMessage } from './adv-lib-core.js';
import { entryFields, loadBook, getEntries, setEntry, deleteEntry, bindChatBook, POSITIONS, ROLES, setInject, clearInject, listInject } from './adv-lib-world.js';
import { branchChatAt, renameChatTo, attachedTriggers, triggerList, detachTrigger, attachTrigger, addTrigger, removeTrigger, listTriggers, personaAvatar, listPersonas, setPersonaDesc, switchPersona, listGroups, activateGroup, countTokens, expandMacros, genInfo, stopGen, setGlobalBook, qrApi, persistQuickReplies, qrSets, qrList, qrCreateSet, qrAdd, qrDelete, qrRun, searchAllChats, genRaw, SAMPLER_KEYS, samplerStore, samplerGet, samplerSet } from './adv-lib-aux.js';
import { thApi, thSoft, jsrInfo } from './adv-lib-compat.js';
import { normalizeRegexScript, testRegexReplace } from './adv-lib-regex-pure.js';
import { listScripts as listScriptsLib, upsertScriptInScope } from './adv-lib-scripts.js';

/**
 * 三个作用域的正则一次看全：global / character（当前卡）/ preset（当前预设）。
 * 每条都过 normalizeRegexScript，字段名统一成 ST 的 camelCase（旧实现读 find_regex，
 * ST 根本不存这个键，于是 regex.test 永远匹配空字符串）。
 */
export function allRegexes() {
    const ctx = c();
    const out = [];
    const global = Array.isArray(ctx.extensionSettings?.regex) ? ctx.extensionSettings.regex : [];
    for (const r of global) out.push({ scope: 'global', source: 'global', ...normalizeRegexScript(r) });
    const ch = ctx.character || ctx.characters?.[ctx.characterId];
    const scoped = ch?.data?.extensions?.regex_scripts;
    if (Array.isArray(scoped)) {
        for (const r of scoped) out.push({ scope: 'character', source: 'character', character: ch.avatar, ...normalizeRegexScript(r) });
    }
    const preset = ctx.chatCompletionSettings?.extensions?.regex_scripts;
    if (Array.isArray(preset)) {
        for (const r of preset) out.push({ scope: 'preset', source: 'preset', ...normalizeRegexScript(r) });
    }
    return out;
}

export function buildRegExp(pattern) {
    const s = String(pattern ?? '');
    const m = /^\/([\s\S]*)\/([gimsuy]*)$/.exec(s.trim());
    if (m) {
        try { return new RegExp(m[1], m[2].includes('g') ? m[2] : m[2] + 'g'); } catch { return null; }
    }
    try { return new RegExp(s, 'g'); } catch { return null; }
}

/**
 * 真实引擎试跑：有酒馆助手就用 formatAsTavernRegexedString（宏替换 + placement + trimStrings 全走
 * ST 自己的引擎），没有就退到纯函数近似（只做正则替换，不展开宏）。
 */
export async function testRegex({ id, text = '', placement = 'ai_output', destination = 'display' } = {}) {
    const target = allRegexes().find(r => String(r.id) === String(id) || r.scriptName === id);
    if (!target) throw new Error(`没有 id=${id} 的正则`);
    const useTh = !!(thApi() && typeof thApi().formatAsTavernRegexedString === 'function');
    if (useTh) {
        try {
            const out = await thSoft('formatAsTavernRegexedString', [String(text), placement, destination, { depth: 0 }]);
            if (typeof out === 'string') {
                return {
                    id: target.id, name: target.scriptName || target.id, scope: target.scope,
                    engine: 'tavern_helper', placement, destination,
                    changed: out !== String(text), chars_before: String(text).length, chars_after: out.length,
                    output: out.slice(0, 4000),
                };
            }
        } catch { /* 退到纯函数 */ }
    }
    const r = testRegexReplace({ findRegex: target.findRegex, replaceString: target.replaceString, trimStrings: target.trimStrings, text });
    if (!r.ok) throw new Error(r.error);
    return {
        id: target.id, name: target.scriptName || target.id, scope: target.scope, engine: 'local',
        placement: target.placement, disabled: target.disabled,
        changed: r.changed, chars_before: r.chars_before, chars_after: r.chars_after,
        output: String(r.output).slice(0, 4000),
    };
}

export function setRegexEnabled({ id, enabled = true, scope } = {}) {
    const target = allRegexes().find(r => (String(r.id) === String(id) || r.scriptName === id) && (!scope || r.scope === scope));
    if (!target) throw new Error(`没有 id=${id} 的正则`);
    const mark = list => list.map(r => (String(r.id) === String(target.id) ? { ...r, disabled: !enabled } : r));
    if (target.scope === 'global') {
        c().extensionSettings.regex = mark(c().extensionSettings.regex || []);
        c().saveSettingsDebounced?.();
    } else if (target.scope === 'preset') {
        c().chatCompletionSettings.extensions = c().chatCompletionSettings.extensions || {};
        c().chatCompletionSettings.extensions.regex_scripts = mark(c().chatCompletionSettings.extensions.regex_scripts || []);
        c().saveSettingsDebounced?.();
    } else {
        const ch = target.character ? (c().characters || []).find(x => x.avatar === target.character) : (c().character || c().characters?.[c().characterId]);
        if (!ch) throw new Error('未找到角色正则所在角色卡');
        ch.data.extensions.regex_scripts = mark(ch.data.extensions?.regex_scripts || []);
        c().writeExtensionField?.(c().characters.indexOf(ch), 'regex_scripts', ch.data.extensions.regex_scripts);
    }
    return { ok: true, id: target.id, name: target.scriptName || target.id, scope: target.scope, enabled: !!enabled };
}

/* ------------------------------ 预设 / 人格 ------------------------------ */

export async function loadPreset({ name, api = 'openai' } = {}) {
    if (!name) throw new Error('需要预设名字');
    const pm = c().getPresetManager?.(api);
    if (!pm) throw new Error(`没有 api=${api} 的预设管理器（可用 openai / textgeneration / instruct …）`);
    await pm.selectPreset(name);
    return { ok: true, api, preset: name };
}

export function listPresets({ api = 'openai' } = {}) {
    const pm = c().getPresetManager?.(api);
    if (!pm) throw new Error(`没有 api=${api} 的预设管理器`);
    const data = pm.getPresetList?.() || {};
    return { api, count: (data.preset_names || []).length, presets: data.preset_names || [] };
}

export function setPersona({ text } = {}) {
    const pu = c().powerUserSettings;
    if (!pu) throw new Error('当前版本没有 powerUserSettings');
    pu.persona_description = String(text ?? '');
    c().saveSettingsDebounced?.();
    return { ok: true, chars: pu.persona_description.length };
}

/* ------------------------------ 酒馆助手（可选） ------------------------------ */

export function helper() {
    return thApi();
}

export function helperInfo() {
    const info = jsrInfo();
    if (!info.installed) return { online: false, hint: '未检测到「酒馆助手」（JS-Slash-Runner）；脚本树 / 预设脚本 / 世界书脚本绑定都不可用' };
    return {
        online: true,
        version: info.version,
        methods: info.methods,
        core: info.caps.core,
        missing: info.caps.missing,
    };
}

/** 脚本树列表：四个作用域、带文件夹层级、带总闸状态（v1.50 起走 adv-lib-scripts） */
export async function listScripts({ scope = 'global', character, preset, worldbook, contentLimit = 0 } = {}) {
    return listScriptsLib({ scope, character, preset, worldbook, contentLimit });
}

/** 写入脚本（兼容旧签名：name + code + scope） */
export async function setScript({ name, code, enabled = true, scope = 'global', character, preset, worldbook, folder } = {}) {
    if (!name) throw new Error('需要脚本名');
    return upsertScriptInScope({ scope, character, preset, worldbook, folder, name, content: code, enabled });
}

/* ------------------------------ v1.2：分支 / 事件触发器 / 人格 / 群聊 / 宏 ------------------------------ */

export let scriptMod;

export async function getScriptModule() {
    if (scriptMod !== undefined) return scriptMod;
    for (const path of ['/script.js', '../../../../script.js', '../../../script.js']) {
        try {
            const mod = await import(path);
            if (mod) { scriptMod = mod; return scriptMod; }
        } catch { /* try next */ }
    }
    scriptMod = null;
    return scriptMod;
}
