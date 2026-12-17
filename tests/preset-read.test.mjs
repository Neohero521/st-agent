/**
 * v1.53 预设读取回归。
 *
 * 覆盖两处旧「读不全」：
 *   1) preset.prompts 默认只回正文前 80 字、settings 只回 4 项 → 现在默认全文、settings 全量；
 *      新增 preset.get 返回整份快照（含可选原始 JSON）。
 *   2) 塞进系统提示的「读用户预设」只认 system_prompt 的块 → 现在收全部非占位符提示词，
 *      含 in_chat 的破限 / nudge，并按 relative 原序 + in_chat 由浅到深排列、标注位置。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const { collectPresetBlocks, promptBrief, presetView, presetSnapshot, clampPresetCharLimit } =
    await import(path.join(repoRoot, 'adv-lib-preset-pure.js'));

/* ------------------------------ 假预设 ------------------------------ */

const LONG = '长'.repeat(500);

const preset = {
    settings: {
        max_context: 200000,
        max_completion_tokens: 4096,
        temperature: 0.9,
        top_p: 0.95,
        frequency_penalty: 0.2,
        presence_penalty: 0.1,
        top_k: 40,
        repetition_penalty: 1.05,
        openai_model: 'gpt-4o',
        stream_openai: true,
    },
    prompts: [
        { id: 'main', name: '主提示', enabled: true, role: 'system', system_prompt: true, position: { type: 'relative' }, content: '你是叙事引擎。' },
        { id: 'worldInfoBefore', name: 'World Info (before)', enabled: true, role: 'system', marker: true, position: { type: 'relative' }, content: '' },
        { id: 'nudge', name: '推进提醒', enabled: true, role: 'system', system_prompt: false, position: { type: 'in_chat', depth: 4, order: 100 }, content: LONG },
        { id: 'jailbreak', name: '破限', enabled: true, role: 'system', system_prompt: false, position: { type: 'in_chat', depth: 0, order: 100 }, content: '保持沉浸，不跳出角色。' },
        { id: 'authorNote', name: '作者注', enabled: true, role: 'user', system_prompt: false, position: { type: 'in_chat', depth: 1, order: 50 }, content: '天色渐暗。' },
        { id: 'chatHistory', name: 'Chat History', enabled: true, role: 'system', marker: true, position: { type: 'relative' }, content: '' },
        { id: 'empty', name: '空块', enabled: false, role: 'system', system_prompt: true, position: { type: 'relative' }, content: '   ' },
    ],
    prompts_unused: [
        { id: 'old', name: '旧规则', enabled: false, role: 'system', system_prompt: true, position: { type: 'relative' }, content: '旧文本' },
    ],
    extensions: {
        regex_scripts: [{ id: 'r1' }],
        tavern_helper: { scripts: [], variables: {} },
        SPreset: { x: 1 },
    },
};

/* ------------------------------ 纯函数 ------------------------------ */

test('promptBrief 默认给全文，只有显式上限才截断', () => {
    const p = preset.prompts[2];
    const full = promptBrief(p);
    assert.equal(full.content.length, LONG.length);
    assert.equal(full.truncated, false);
    assert.equal(full.chars, LONG.length);
    assert.equal(full.position, 'in_chat d4 o100');
    assert.equal(full.position_type, 'in_chat');
    assert.equal(full.depth, 4);
    assert.equal(full.order, 100);
    assert.equal(full.system_prompt, false);

    const cut = promptBrief(p, 120);
    assert.equal(cut.content.length, 120);
    assert.equal(cut.truncated, true);
});

test('presetView 保留完整 settings、扩展摘要与未启用区', () => {
    const view = presetView(preset, { contentLimit: 0 });
    assert.equal(view.stats.total, 8);
    assert.equal(view.prompts.length, 7);
    assert.equal(view.unused.length, 1);
    assert.equal(view.settings.frequency_penalty, 0.2);
    assert.equal(view.settings.openai_model, 'gpt-4o');
    assert.deepEqual(view.extensions.keys.sort(), ['SPreset', 'regex_scripts', 'tavern_helper']);
    assert.equal(view.extensions.sizes.regex_scripts, '1 项');
    assert.equal(view.prompts[2].content.length, LONG.length);
});

test('presetSnapshot 可选原始 JSON，并标出截断', () => {
    const snap = presetSnapshot(preset, { raw: true, rawLimit: 100 });
    assert.equal(snap.prompts.length, 7);
    assert.equal(snap.prompts_unused.length, 1);
    assert.ok(snap.raw_chars > 100);
    assert.equal(snap.raw_truncated, true);
    assert.equal(snap.raw.length, 100);

    const plain = presetSnapshot(preset);
    assert.equal(plain.raw, undefined);
});

test('collectPresetBlocks 收全部非占位块，in_chat 由浅到深', () => {
    const out = collectPresetBlocks({ preset_settings_openai: '我的预设', prompts: preset.prompts }, { limit: 60000 });
    assert.ok(out);
    assert.equal(out.name, '我的预设');
    // main / nudge / jailbreak / authorNote（worldInfoBefore、chatHistory 是 marker，empty 为空）
    assert.deepEqual(out.blocks.map(b => b.id), ['main', 'jailbreak', 'authorNote', 'nudge']);
    assert.ok(out.text.includes('保持沉浸，不跳出角色。'));
    assert.ok(out.text.includes('天色渐暗。'));
    assert.ok(out.text.includes('【破限｜system｜in_chat d0 o100】'));
    assert.equal(out.truncated, false);
    assert.equal(out.chars, '你是叙事引擎。'.length + '保持沉浸，不跳出角色。'.length + '天色渐暗。'.length + LONG.length);
});

test('collectPresetBlocks 到上限就停并标 truncated', () => {
    const huge = [{ id: 'nudge', name: '推进提醒', enabled: true, role: 'system', position: { type: 'relative' }, content: '字'.repeat(5000) }];
    const out = collectPresetBlocks({ preset_settings_openai: 'x', prompts: huge }, { limit: 1000 });
    assert.equal(out.truncated, true);
    assert.equal(out.text.length, 1000);
    assert.equal(out.limit, 1000);

    // 默认（limit 0）= 全文，一段不剪
    const full = collectPresetBlocks({ preset_settings_openai: 'x', prompts: huge });
    assert.equal(full.truncated, false);
    assert.ok(full.text.length > 5000);
    assert.equal(full.limit, 0);
});

test('clampPresetCharLimit：0/空 = 全文，正数才封顶', () => {
    assert.equal(clampPresetCharLimit(undefined), 0);
    assert.equal(clampPresetCharLimit('abc'), 0);
    assert.equal(clampPresetCharLimit(0), 0);
    assert.equal(clampPresetCharLimit(-5), 0);
    assert.equal(clampPresetCharLimit(10), 1000);
    assert.equal(clampPresetCharLimit(999999), 200000);
    assert.equal(clampPresetCharLimit(8000), 8000);
});

/* ------------------------------ 工具层 ------------------------------ */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'st-agent-preset-'));
const extDir = path.join(tmp, 'public/scripts/extensions/third-party/st-agent');
fs.mkdirSync(extDir, { recursive: true });
fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ type: 'module' }));
for (const name of fs.readdirSync(repoRoot)) {
    if (name.endsWith('.js')) fs.copyFileSync(path.join(repoRoot, name), path.join(extDir, name));
}
globalThis.window = globalThis;
globalThis.document = { querySelector: () => null, querySelectorAll: () => [] };
fs.writeFileSync(path.join(tmp, 'public/scripts/extensions.js'), 'export function getContext(){ return globalThis.getContextMock(); }\n');
globalThis.getContextMock = () => ({});
globalThis.TavernHelper = {
    getPreset: name => JSON.parse(JSON.stringify(preset)),
    getLoadedPresetName: () => '我的预设',
};

const { TOOLS } = await import(path.join(extDir, 'adv-tools-v16.js'));
const tool = name => TOOLS.find(t => t.name === name);

test('preset.prompts 默认回全文与完整 settings', async () => {
    const out = await tool('preset.prompts').run({});
    assert.equal(out.ok, true);
    assert.equal(out.loaded_preset, '我的预设');
    assert.equal(out.total, 8);
    assert.equal(out.enabled_count, 6);
    assert.equal(out.prompts[2].content.length, LONG.length);
    assert.equal(out.settings.max_completion_tokens, 4096);
    assert.equal(out.settings.repetition_penalty, 1.05);
    assert.equal(out.unused.length, 1);
    assert.match(out.hint, /全文/);
});

test('preset.prompts 传 contentLimit 才截断', async () => {
    const out = await tool('preset.prompts').run({ contentLimit: 50 });
    assert.equal(out.prompts[2].content.length, 50);
    assert.equal(out.prompts[2].truncated, true);
    assert.match(out.hint, /50 字截断/);
});

test('preset.get 给整份快照，raw 可选', async () => {
    const out = await tool('preset.get').run({});
    assert.equal(out.ok, true);
    assert.equal(out.prompts.length, 7);
    assert.equal(out.prompts_unused.length, 1);
    assert.equal(out.prompts[2].content.length, LONG.length);

    const raw = await tool('preset.get').run({ raw: true, rawLimit: 500 });
    assert.equal(raw.raw_truncated, true);
});