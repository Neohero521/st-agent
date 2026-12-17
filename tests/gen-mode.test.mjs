/**
 * v1.51 写卡双模式回归：预设读取开关（preset / isolated）。
 *
 * 用假酒馆助手捕获 generate / generateRaw 实际收到的 config，
 * 钉死三件最容易回归的事：
 *   1. preset 模式必须删掉 ordered_prompts / max_chat_history / preset_name（否则预设接管不了）；
 *   2. 两种模式都要把角色卡字段、人设、世界书前后段、聊天记录清空；
 *   3. should_silence 必须为 true（否则生成会写进聊天）。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'st-agent-gen-'));
const extDir = path.join(tmp, 'public/scripts/extensions/third-party/st-agent');
fs.mkdirSync(extDir, { recursive: true });
fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ type: 'module' }));
fs.writeFileSync(path.join(tmp, 'public/scripts/extensions.js'), 'export function getContext() { return globalThis.__staCtx; }\n');
for (const name of fs.readdirSync(repoRoot)) {
    if (name.endsWith('.js')) fs.copyFileSync(path.join(repoRoot, name), path.join(extDir, name));
}

const ctx = {
    extensionSettings: {},
    saveSettingsDebounced() { },
    preset_name: '写卡预设',
    chatCompletionSettings: { preset_settings_openai: '写卡预设' },
};
globalThis.__staCtx = ctx;

const calls = { generate: [], generateRaw: [] };
globalThis.TavernHelper = {
    getTavernHelperVersion: () => '4.13.1',
    getLoadedPresetName: () => '写卡预设',
    getContext: () => ctx,
    async generate(config) { calls.generate.push(config); return { text: '  预设模式的正文  ' }; },
    async generateRaw(config) { calls.generateRaw.push(config); return '纯净正文'; },
};

const genmode = await import(path.join(extDir, 'adv-lib-genmode.js'));
const state = await import(path.join(extDir, 'index-state.js'));
const tools = await import(path.join(extDir, 'adv-tools-v24.js'));

const byName = n => tools.TOOLS.find(t => t.name === n);

test('提示词白名单：只允许显式段落与 user_input', () => {
    assert.throws(() => genmode.assertPrompts(['char_description']), /user_input/);
    assert.throws(() => genmode.assertPrompts([{ role: 'system' }]), /content/);
    assert.throws(() => genmode.buildPrompts({ system: 'x' }), /input/);
    assert.deepEqual(genmode.buildPrompts({ system: 'sys', input: 'hi' }), [{ role: 'system', content: 'sys' }, 'user_input']);
});

test('preset 配置：预设接管编排，卡与人设全部清空', () => {
    const cfg = genmode.buildPresetConfig({ system: 'S', input: '写一段开场', guard: '只写正文' });
    assert.equal('ordered_prompts' in cfg, false);
    assert.equal('max_chat_history' in cfg, false);
    assert.equal('preset_name' in cfg, false);
    assert.equal(cfg.should_silence, true);
    assert.equal(cfg.should_return_reasoning, true);
    assert.deepEqual(cfg.overrides.world_info_before, '');
    assert.deepEqual(cfg.overrides.world_info_after, '');
    assert.deepEqual(cfg.overrides.persona_description, '');
    assert.deepEqual(cfg.overrides.char_description, '');
    assert.deepEqual(cfg.overrides.chat_history, {
        prompts: [{ role: 'system', content: 'S' }], with_depth_entries: false, author_note: '',
    });
    assert.equal(cfg.injects.length, 1);
    assert.equal(cfg.injects[0].depth, 0);
    assert.equal(cfg.injects[0].position, 'in_chat');
});

test('isolated 配置：只有显式提示词，预设与历史都不参与', () => {
    const cfg = genmode.buildIsolatedConfig({ system: 'S', input: 'hi' });
    assert.deepEqual(cfg.ordered_prompts, [{ role: 'system', content: 'S' }, 'user_input']);
    assert.equal(cfg.max_chat_history, 0);
    assert.deepEqual(cfg.injects, []);
    assert.equal(cfg.should_silence, true);
    assert.deepEqual(cfg.overrides.chat_history.prompts, []);
});

test('normalizeGenResult 吃字符串与对象两种返回', () => {
    assert.equal(genmode.normalizeGenResult('a'), 'a');
    assert.equal(genmode.normalizeGenResult({ text: 'b' }), 'b');
    assert.equal(genmode.normalizeGenResult({ content: 'c' }), 'c');
    assert.equal(genmode.normalizeGenResult(null), '');
});

test('authorGenerate：preset 走 generate，isolated 走 generateRaw', async () => {
    const p = await genmode.authorGenerate({ mode: 'preset', system: 'S', input: '开头', guard: '护栏' });
    assert.equal(p.via, 'generate');
    assert.equal(p.mode, 'preset');
    assert.equal(p.preset, '写卡预设');
    assert.equal(p.text, '  预设模式的正文  ');
    const sent = calls.generate.at(-1);
    assert.equal('ordered_prompts' in sent, false);
    assert.equal(sent.overrides.char_description, '');
    assert.equal(sent.should_silence, true);

    const i = await genmode.authorGenerate({ mode: 'isolated', system: 'S', input: 'hi' });
    assert.equal(i.via, 'generateRaw');
    assert.equal(i.text, '纯净正文');
    const sentRaw = calls.generateRaw.at(-1);
    assert.equal(sentRaw.max_chat_history, 0);
    assert.deepEqual(sentRaw.ordered_prompts, [{ role: 'system', content: 'S' }, 'user_input']);
});

test('authorGenerate：没有酒馆助手时 preset 模式给出可读错误', async () => {
    const keep = globalThis.TavernHelper;
    delete globalThis.TavernHelper;
    await assert.rejects(() => genmode.authorGenerate({ mode: 'preset', system: 'S', input: 'x' }), /酒馆助手/);
    globalThis.TavernHelper = keep;
});

test('gen.mode：默认 isolated，可切 preset 并落进扩展设置', async () => {
    state.setSettings({ ...state.DEFAULT_SETTINGS });
    const read = await byName('gen.mode').run({});
    assert.equal(read.mode, 'isolated');
    assert.equal(read.changed, false);
    assert.equal(read.preset, '写卡预设');

    const set = await byName('gen.mode').run({ mode: 'preset' });
    assert.equal(set.mode, 'preset');
    assert.equal(set.changed, true);
    assert.equal(state.settings.genPresetMode, 'preset');
    assert.equal(ctx.extensionSettings['st-agent'].genPresetMode, 'preset');

    const off = await byName('gen.mode').run({ mode: '关闭预设' });
    assert.equal(off.mode, 'isolated');
    await assert.rejects(() => byName('gen.mode').run({ mode: 'nope' }), /未知模式/);
});

test('gen.author：省略 mode 时跟随 gen.mode 的设置', async () => {
    state.setSettings({ ...state.DEFAULT_SETTINGS, genPresetMode: 'preset' });
    const r = await byName('gen.author').run({ system: 'S', input: '写一段独白' });
    assert.equal(r.ok, true);
    assert.equal(r.mode, 'preset');
    assert.equal(r.via, 'generate');
    assert.equal(r.preset, '写卡预设');
    assert.match(r.text, /预设模式的正文/);

    state.setSettings({ ...state.DEFAULT_SETTINGS, genPresetMode: 'isolated' });
    const r2 = await byName('gen.author').run({ system: 'S', input: '写一段独白' });
    assert.equal(r2.mode, 'isolated');
    assert.equal(r2.via, 'generateRaw');
    await assert.rejects(() => byName('gen.author').run({ input: '   ' }), /input/);
});