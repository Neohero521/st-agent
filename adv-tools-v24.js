/**
 * v1.51 写卡双模式工具（移植自「Au-角色创作台 5.9」的预设读取开关）
 *
 *   gen.mode   —— 读/切换默认生成模式：preset（借预设文风，屏蔽卡与人设）| isolated（纯净隔离）
 *   gen.author —— 按模式生成一段正文：不进聊天、不碰角色卡；preset 走酒馆助手 generate，
 *                 isolated 走 generateRaw（无酒馆助手时退回酒馆原生 generateRaw）
 */
import { settings } from './index-state.js';
import { c } from './adv-lib-compat.js';
import { authorGenerate, presetName, GEN_MODES } from './adv-lib-genmode.js';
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
    const guard = a.guard ? String(a.guard) : '';
    try {
        const r = await authorGenerate({ mode, system, input, guard });
        return {
            ok: true,
            mode: r.mode,
            preset: r.preset,
            via: r.via,
            chars: r.text.length,
            text: r.text.slice(0, 8000),
            ...(r.text.length > 8000 ? { truncated: true } : {}),
        };
    } catch (err) {
        // isolated 不依赖酒馆助手：退回酒馆自己的 generateRaw（仍是纯净隔离，只是少了 overrides 细粒度控制）
        if (mode === 'isolated') {
            const fb = await genRaw({ prompt: input, system, length: a.length });
            return {
                ok: true,
                mode: 'isolated',
                preset: null,
                via: 'st.generateRaw',
                chars: fb.chars,
                text: String(fb.text || '').slice(0, 8000),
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
        desc: '按写卡模式生成一段正文：不进聊天、不写角色卡。preset 走酒馆助手 generate（预设给文风与破限，卡/人设/世界书/聊天记录被 overrides 清空）；isolated 走 generateRaw（无酒馆助手时退回酒馆原生 generateRaw）。mode 省略则用 gen.mode 的当前设置；guard 会以 depth 0 注入到对话末尾当护栏。',
        params: {
            input: '要生成的输入（必填）',
            system: '系统提示（可选）',
            mode: 'preset | isolated（可选）',
            guard: '末尾护栏提示（可选，仅 preset 模式注入）',
            length: 'isolated 退回原生 generateRaw 时的输出上限',
        },
        run: a => genAuthor(a),
    },
];