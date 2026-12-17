/**
 * v1.51 写卡双模式工具（移植自「Au-角色创作台 5.9」的预设读取开关）
 *
 *   gen.mode   —— 读/切换默认生成模式：preset（借预设文风，屏蔽卡与人设）| isolated（纯净隔离）
 *   gen.author —— 按模式生成一段正文：不进聊天、不碰角色卡；preset 走酒馆助手 generate，
 *                 isolated 走 generateRaw（无酒馆助手时退回酒馆原生 generateRaw）
 */
import { settings } from './index-state.js';
import { c } from './adv-lib-compat.js';
import { authorGenerate, presetName, GEN_MODES, composeGuard } from './adv-lib-genmode.js';
import { genRaw } from './adv-lib-aux.js';

function pickMode(v) {
    const s = String(v ?? '').trim().toLowerCase();
    if (!s) return '';
    if (s === 'preset' || s === 'on' || s === 'read' || s === '读取预设' || s === '开') return 'preset';
    if (s === 'isolated' || s === 'off' || s === 'raw' || s === '关闭预设' || s === '纯净' || s === '关') return 'isolated';
    throw new Error(`未知模式：${v}（只接受 preset / isolated）`);
}

function saveMode(mode) {
    settings.genPresetMode = mode;
    try {
        const ctx = c();
        ctx.extensionSettings['st-agent'] = settings;
        ctx.saveSettingsDebounced?.();
    } catch { /* 存盘失败不影响本轮生效 */ }
}

function modeState() {
    const mode = GEN_MODES.includes(settings.genPresetMode) ? settings.genPresetMode : 'isolated';
    return {
        mode,
        label: mode === 'preset' ? '读取预设（屏蔽角色卡/人设/世界书/聊天记录）' : '纯净隔离（预设完全不参与）',
        preset: presetName(),
    };
}

async function genMode(a = {}) {
    const want = pickMode(a.mode);
    if (!want) return { ok: true, ...modeState(), changed: false };
    saveMode(want);
    return { ok: true, ...modeState(), changed: true };
}

async function genAuthor(a = {}) {
    const input = String(a.input ?? a.prompt ?? '').trim();
    if (!input) throw new Error('需要 input（要生成的那段输入）');
    const system = String(a.system ?? '');
    const mode = pickMode(a.mode) || (GEN_MODES.includes(settings.genPresetMode) ? settings.genPresetMode : 'isolated');
    const guard = composeGuard(a.guard);
    const maxTokens = Math.max(0, Number(a.maxTokens ?? a.max_tokens ?? a.length) || 0);
    const timeoutSec = Math.min(600, Math.max(20, Number(a.timeout ?? a.timeoutSec) || 120));
    try {
        const r = await authorGenerate({ mode, system, input, guard, maxTokens, timeoutSec });
        return {
            ok: true,
            mode: r.mode,
            preset: r.preset,
            via: r.via,
            chars: r.chars,
            reasoning_chars: r.reasoningChars,
            streamed: r.streamed,
            text: r.text,
            ...(r.truncated ? { truncated: true, truncation_hint: r.truncationHint } : {}),
        };
    } catch (err) {
        // isolated 不依赖酒馆助手：退回酒馆自己的 generateRaw（仍是纯净隔离，只是少了 overrides 细粒度控制）
        if (mode === 'isolated') {
            const fb = await genRaw({ prompt: input, system: `${guard}${system ? `\n\n${system}` : ''}`, length: maxTokens || undefined });
            const text = String(fb.text || '').trim();
            if (!text) throw new Error('退回酒馆原生 generateRaw 也没拿到正文：检查 API 连接与酒馆「最大回复长度」（建议 8192+）。');
            return {
                ok: true,
                mode: 'isolated',
                preset: null,
                via: 'st.generateRaw',
                chars: text.length,
                text,
                fallbackReason: err?.message || String(err),
            };
        }
        throw err;
    }
}

export const TOOLS = [
    {
        name: 'gen.mode', kind: 'write',
        desc: '写卡生成的双模式开关。preset=借酒馆当前预设的破限/文风/采样，但把角色卡、人设、世界书、聊天记录全部屏蔽；isolated=只发显式提示词，预设完全不参与（默认）。不带 mode 时只读当前状态与预设名。',
        params: { mode: 'preset | isolated（可省略，省略即只读）' },
        run: a => genMode(a),
    },
    {
        name: 'gen.author', kind: 'write',
        desc: '按写卡模式生成一段正文：不进聊天、不写角色卡。preset 走酒馆助手 generate（预设给文风与破限，卡/人设/世界书/聊天记录被 overrides 清空）；isolated 走 generateRaw（无酒馆助手时退回酒馆原生 generateRaw）。默认带「写卡模式说明」护栏（只出正文、不寒暄、不复述要求），并用流式事件兜底空返回；空正文给出可操作诊断，结尾被切半句会标 truncated。',
        params: {
            input: '要生成的输入（必填）',
            system: '系统提示（可选）',
            mode: 'preset | isolated（可选）',
            guard: '额外护栏（可选，追加在默认护栏之后）',
            maxTokens: '输出 token 上限（可选，走 custom_api.max_tokens；被截断时用它放量）',
            timeout: '无响应超时秒数，默认 120（可选）',
        },
        run: a => genAuthor(a),
    },
];