/**
 * 写卡生成的双模式（v1.51）——从「Au-角色创作台 5.9」的预设读取开关移植。
 *
 * 问题：酒馆一次普通生成会把**当前角色卡 + 人设 + 世界书 + 聊天记录**全灌进提示词。
 * 写卡/写正文时这些恰恰是要屏蔽的（会用别的角色的口吻、被当前剧情带跑），
 * 但用户预设里的破限、文风、采样参数又是想要的东西。
 *
 * 两条路：
 *   preset   —— 走酒馆助手 generate()，由**当前启用的预设**接管 ordered_prompts / 破限 /
 *               温度，同时 overrides 把角色卡字段、人设、世界书前后段、聊天记录全部置空。
 *               效果：拿到预设的文风与自由度，但不认识任何角色。
 *   isolated —— 走 generateRaw()，只发显式系统提示 + 用户输入，预设完全不参与。
 *
 * 与 Au 版的差异：不注入 UI，不写全局变量（状态存在扩展设置里由调用方决定），
 * 并且把所有请求构造做成纯函数，方便单测。
 */

import { thApi } from './adv-lib-compat.js';

export const GEN_MODES = ['preset', 'isolated'];

/** 把「角色卡/人设/世界书/聊天记录」清空的 overrides。两条路都用它，preset 模式只是把 ordered_prompts 交给预设。 */
export const EMPTY_OVERRIDES = Object.freeze({
    world_info_before: '',
    world_info_after: '',
    persona_description: '',
    char_description: '',
    char_personality: '',
    scenario: '',
    dialogue_examples: '',
});

/** 提示词结构白名单：只允许显式 system/user 对象与 'user_input' 占位，别的一律拒绝。 */
export function assertPrompts(prompts) {
    if (!Array.isArray(prompts) || !prompts.length) throw new Error('ordered_prompts 必须是非空数组');
    for (const p of prompts) {
        if (typeof p === 'string') {
            if (p !== 'user_input') throw new Error(`ordered_prompts 里只允许 'user_input' 这个字符串项，收到：${p}`);
            continue;
        }
        if (!p || typeof p !== 'object') throw new Error('ordered_prompts 的每一项必须是 {role, content} 或 \'user_input\'');
        if (!p.role || typeof p.content !== 'string') throw new Error('ordered_prompts 的每一项需要 role 与字符串 content');
    }
    return prompts;
}

/** 归一化输入：system 可以给字符串或 [{role, content}]，最终都变成 ordered_prompts。 */
export function buildPrompts({ system, input, prompts } = {}) {
    if (Array.isArray(prompts)) return assertPrompts(prompts);
    const list = [];
    if (typeof system === 'string' && system.trim()) list.push({ role: 'system', content: system });
    list.push('user_input');
    assertPrompts(list);
    if (!String(input ?? '').trim()) throw new Error('缺少 input（要生成的那段输入）');
    return list;
}

/**
 * preset 模式：交给酒馆当前预设决定 ordered_prompts / 破限 / 采样，
 * 但角色卡、人设、世界书、聊天记录一律清空。
 */
export function buildPresetConfig({ system, input, prompts, guard, stream = false } = {}) {
    const rolePrompts = buildPrompts({ system, input, prompts }).filter(p => p && typeof p === 'object');
    const config = {
        user_input: String(input ?? ''),
        should_silence: true,
        should_stream: !!stream,
        should_return_reasoning: true,
        injects: guard
            ? [{ role: 'system', content: String(guard), position: 'in_chat', depth: 0, should_scan: false }]
            : [],
        overrides: {
            ...EMPTY_OVERRIDES,
            // 预设接管 prompt 编排后，只把显式写下的 system/user 段落当作"聊天记录"喂进去
            chat_history: { prompts: rolePrompts, with_depth_entries: false, author_note: '' },
        },
    };
    // 关键：不删这三项，预设就不会真正接管 ordered_prompts
    return config;
}

/** isolated 模式：generateRaw，只有显式提示词，没有任何预设/卡/世界书。 */
export function buildIsolatedConfig({ system, input, prompts, stream = false } = {}) {
    return {
        user_input: String(input ?? ''),
        ordered_prompts: buildPrompts({ system, input, prompts }),
        should_silence: true,
        should_stream: !!stream,
        should_return_reasoning: true,
        max_chat_history: 0,
        injects: [],
        overrides: {
            ...EMPTY_OVERRIDES,
            chat_history: { prompts: [], with_depth_entries: false, author_note: '' },
        },
    };
}

/** 当前加载的预设名（拿不到就退回 ctx 里的字段）。 */
export function presetName() {
    const api = thApi();
    try {
        if (api && typeof api.getLoadedPresetName === 'function') {
            const n = api.getLoadedPresetName();
            if (n) return String(n);
        }
    } catch { /* 交给下面的兜底 */ }
    try {
        const ctx = api?.getContext?.() || {};
        return String(ctx.preset_name || ctx.presetName || ctx.chatCompletionSettings?.preset_settings_openai || '') || '未知';
    } catch {
        return '未知';
    }
}

/** 结果归一：TH 的 generate/generateRaw 可能返回字符串，也可能返回 {text} / {content}。 */
export function normalizeGenResult(value) {
    if (typeof value === 'string') return value;
    if (value && typeof value === 'object') {
        for (const key of ['text', 'content', 'message', 'result']) {
            if (typeof value[key] === 'string') return value[key];
        }
    }
    return value == null ? '' : String(value);
}

/**
 * 真正发请求。mode=preset 需要酒馆助手 generate()；mode=isolated 需要 generateRaw()。
 * 返回 { text, mode, preset, via }，via 说明实际用了哪个函数，便于诊断。
 */
export async function authorGenerate({ mode = 'isolated', system, input, prompts, guard, stream = false } = {}) {
    const m = GEN_MODES.includes(mode) ? mode : 'isolated';
    const api = thApi();
    if (!api) throw new Error(`需要酒馆助手（JS-Slash-Runner）4.x：${m} 模式依赖它的 generate/generateRaw`);
    const fnName = m === 'preset' ? 'generate' : 'generateRaw';
    if (typeof api[fnName] !== 'function') {
        throw new Error(`酒馆助手 v${api.getTavernHelperVersion?.() || '?'} 没有 ${fnName}，请升级 JSR 4.x`);
    }
    const config = m === 'preset'
        ? buildPresetConfig({ system, input, prompts, guard, stream })
        : buildIsolatedConfig({ system, input, prompts, stream });
    // preset 模式删掉这三项，ordered_prompts 才由预设接管
    if (m === 'preset') {
        delete config.ordered_prompts;
        delete config.max_chat_history;
        delete config.preset_name;
    }
    const raw = await api[fnName](config);
    return {
        text: normalizeGenResult(raw),
        mode: m,
        preset: m === 'preset' ? presetName() : null,
        via: fnName,
    };
}