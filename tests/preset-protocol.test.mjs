/**
 * v1.56 预设协议隔离回归（以「小猫之神 Meowssiah 2.1.9 / SoliUmbra」为真实样本）。
 *
 * 该预设不是普通提示词，而是一整套「猫神」协议：
 *   - SPresetSettings：二十万字 JSON 配置；
 *   - <<<|catgodml|...>>> 宏、<run_tool_replacement>；
 *   - 先 <think_nya> 思考、再调 soliumbra_reply 工具、正文放进 game_content；
 *   - 正文必须包在 <game></game>，后面跟 <summary>/<options>。
 *
 * 旧版把这些原样塞进 Agent 的 system 提示 → 模型思考完去调一个插件不提供的工具 → 正文为空。
 * 这里钉死四件事：
 *   1. 配置块 / 工具协议 / 渲染标签协议一律不进 Agent 提示；
 *   2. 语义块保留，且 catgodml 宏被清掉；
 *   3. gen.author 的 preset 模式遇到工具型预设会把工具带进请求，并从 tool_calls 参数取正文；
 *   4. think_nya 与 <game> 壳会被剥掉，正文仍是正文。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/* ------------------------------ 纯函数层 ------------------------------ */

const pure = await import(path.join(repoRoot, 'adv-lib-preset-pure.js'));

test('配置块识别：二十万字 JSON 不当提示词', () => {
    const json = JSON.stringify({ ChatSquash: { enabled: false }, deep: 'x'.repeat(2000) });
    assert.equal(pure.looksLikeConfigBlob(json), true);
    assert.equal(pure.looksLikeConfigBlob('不是 JSON'), false);
    assert.deepEqual(pure.classifyPresetBlock({ id: 'SPresetSettings', content: json }).reason, 'config');
    assert.deepEqual(pure.classifyPresetBlock({ id: 'little', content: '{ok}' }).keep, true);
});

test('工具协议块被跳过：reply / soliumbra_reply / run_tool_replacement', () => {
    const cases = [
        '小猫之神会使用reply工具回复，在回复之前，小猫之神在<think_nya>中进行详细、深入的思考~<run_tool_replacement>',
        '本喵给他们的聊天偷偷加个`soliumbra_reply`工具，然后在content里面先用 `<think_nya>...</think_nya>` 好好想想怎么回复。',
        '<tool_calls>{"name":"soliumbra_reply"}</tool_calls>',
    ];
    for (const content of cases) {
        const v = pure.classifyPresetBlock({ id: 'x', content });
        assert.equal(v.keep, false, content.slice(0, 20));
        assert.equal(v.reason, 'tool-protocol');
    }
});

test('渲染标签协议块被跳过：正文必须包 <game> / <summary> / <options>', () => {
    for (const content of [
        '正文要用<game></game>标签包上，不包就不算输出。',
        '正文结束之后，必须在<summary></summary>里写场记卡。',
        '在剧情结束后给出3个行动选项，用<options>包起来。',
    ]) {
        const v = pure.classifyPresetBlock({ id: 'y', content });
        assert.equal(v.keep, false);
        assert.equal(v.reason, 'render-protocol');
    }
});

test('语义块保留，宏被清掉', () => {
    const v = pure.classifyPresetBlock({
        id: 'style',
        content: '<<<|catgodml|radio:主文风选择:📝纯五感写实>>> 我希望画面能完全聚焦五感和实际的物理特征，不要写心理活动。',
    });
    assert.equal(v.keep, true);
    assert.equal(v.content.includes('catgodml'), false);
    assert.match(v.content, /五感/);
});

test('collectPresetBlocks：跳过协议块并统计，正文里不再出现 soliumbra_reply', () => {
    const oai = {
        preset_settings_openai: 'Meowssiah-2.1.9-3',
        prompts: [
            { identifier: 'main', name: '主提示', enabled: true, role: 'system', position: { type: 'relative' }, content: '你是叙事引擎，语气轻快。' },
            { identifier: 'SPresetSettings', name: 'SPresetSettings', enabled: true, role: 'system', position: { type: 'relative' }, content: JSON.stringify({ a: 'x'.repeat(1200) }) },
            { identifier: 'token', name: '（不要关）token重定义+初始化', enabled: true, role: 'system', position: { type: 'in_chat', depth: 4 }, content: '小猫之神会使用reply工具回复<run_tool_replacement>' },
            { identifier: 'gameTag', name: 'game标签（别关）', enabled: true, role: 'system', position: { type: 'in_chat', depth: 4 }, content: '正文要用<game></game>包上' },
            { identifier: 'style', name: '文风', enabled: true, role: 'system', position: { type: 'in_chat', depth: 2 }, content: '<<<|catgodml|radio:主文风选择:📝s喵特调>>> 电影运镜，先远景后特写。' },
        ],
    };
    const r = pure.collectPresetBlocks(oai, { limit: 0 });
    assert.equal(r.blocks.length, 2);
    assert.equal(r.skipped.length, 3);
    assert.deepEqual(r.skipped.map(s => s.reason).sort(), ['config', 'render-protocol', 'tool-protocol']);
    assert.equal(r.skipped_chars > 1000, true);
    assert.equal(r.text.includes('soliumbra_reply'), false);
    assert.equal(r.text.includes('catgodml'), false);
    assert.match(r.text, /电影运镜/);
});

/* ------------------------------ 生成层 ------------------------------ */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'st-agent-preset-proto-'));
const extDir = path.join(tmp, 'public/scripts/extensions/third-party/st-agent');
fs.mkdirSync(extDir, { recursive: true });
fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ type: 'module' }));
fs.writeFileSync(path.join(tmp, 'public/scripts/extensions.js'), 'export function getContext() { return globalThis.__staCtx; }\n');
for (const name of fs.readdirSync(repoRoot)) {
    if (name.endsWith('.js')) fs.copyFileSync(path.join(repoRoot, name), path.join(extDir, name));
}

const replyTool = {
    name: 'soliumbra_reply',
    async shouldRegister() { return true; },
    toFunctionOpenAI() {
        return { type: 'function', function: { name: 'soliumbra_reply', description: 'reply', parameters: { type: 'object', properties: {} } } };
    },
};
const ctx = {
    extensionSettings: {},
    saveSettingsDebounced() { },
    preset_name: 'Meowssiah-2.1.9-3',
    chatCompletionSettings: {
        preset_settings_openai: 'Meowssiah-2.1.9-3',
        prompts: [
            { identifier: 'token', enabled: true, content: '小猫之神会使用reply工具回复<run_tool_replacement>' },
            { identifier: 'style', enabled: true, content: '电影运镜。' },
        ],
    },
    ToolManager: {
        tools: [
            replyTool,
            { name: 'stagent_ops', async shouldRegister() { return true; }, toFunctionOpenAI() { return { type: 'function', function: { name: 'stagent_ops' } }; } },
            { name: 'off_tool', async shouldRegister() { return false; }, toFunctionOpenAI() { return { type: 'function', function: { name: 'off_tool' } }; } },
        ],
    },
};
globalThis.__staCtx = ctx;

const captured = [];
let nextRaw = { content: '', reasoning: '喵……让我想想', tool_calls: [{ id: 'c1', function: { name: 'soliumbra_reply', arguments: JSON.stringify({ think_nya: '思考', game_content: '<game>正文第一段</game>' }) } }] };
globalThis.TavernHelper = {
    getTavernHelperVersion: () => '4.13.1',
    getLoadedPresetName: () => 'Meowssiah-2.1.9-3',
    getContext: () => ctx,
    stopGenerationById() { },
    async generate(config) { captured.push(config); return nextRaw; },
    async generateRaw() { return '纯净正文'; },
};

const genmode = await import(path.join(extDir, 'adv-lib-genmode.js'));

test('presetUsesTools 能从当前预设认出工具协议', () => {
    assert.equal(genmode.presetUsesTools(), true);
    ctx.chatCompletionSettings.prompts = [{ identifier: 'x', enabled: true, content: '普通提示词' }];
    assert.equal(genmode.presetUsesTools(), false);
    ctx.chatCompletionSettings.prompts = [
        { identifier: 'token', enabled: true, content: '小猫之神会使用reply工具回复<run_tool_replacement>' },
        { identifier: 'style', enabled: true, content: '电影运镜。' },
    ];
});

test('collectRequestTools：带别人注册的工具，不带 stagent*，跳过 shouldRegister=false', async () => {
    const tools = await genmode.collectRequestTools();
    assert.deepEqual(tools.map(t => t.function.name), ['soliumbra_reply']);
});

test('工具型预设：tools 进请求，正文从 game_content 捞回并脱掉 <game> 壳', async () => {
    const r = await genmode.authorGenerate({ mode: 'preset', system: '', input: '写一段开场', timeoutSec: 20 });
    const cfg = captured.at(-1);
    assert.equal(cfg.tools.length, 1);
    assert.equal(cfg.tools[0].function.name, 'soliumbra_reply');
    assert.equal(cfg.tool_choice, 'auto');
    assert.equal(r.via, 'tool_call');
    assert.equal(r.text, '正文第一段');
    assert.equal(r.reasoningChars > 0, true);
});

test('正文只有 think_nya 时按思考处理，不当正文', async () => {
    nextRaw = { content: '<think_nya>只有思考</think_nya>', reasoning: '', tool_calls: [] };
    await assert.rejects(
        () => genmode.authorGenerate({ mode: 'preset', input: '写', timeoutSec: 20 }),
        /思考/,
    );
});

test('stripPresetTags：未闭合 think_nya 后面的整段都丢，<game> 内层标签保留', () => {
    assert.equal(genmode.stripPresetTags('开头<think_nya>没闭合的思考'), '开头');
    assert.equal(genmode.stripPresetTags('<game>正文<summary>卡片</summary></game>'), '正文<summary>卡片</summary>');
});
/* ------------------------------ v1.56.1 运行时字段复查 ------------------------------ */

test('prompt_order 才是启用状态：未选中的互斥菜单块不进提示，顺序按 order', () => {
    const oai = {
        preset_settings_openai: '猫神',
        prompts: [
            { identifier: 'a', name: '选中文风', enabled: true, content: '电影运镜。' },
            { identifier: 'b', name: '未选文风', enabled: true, content: '纯五感写实。' },
            { identifier: 'c', name: '关闭块', content: '不该出现。' },
        ],
        prompt_order: [
            { character_id: 100001, order: [
                { identifier: 'c', enabled: false },
                { identifier: 'b', enabled: false },
                { identifier: 'a', enabled: true },
            ] },
        ],
    };
    const active = pure.activePresetPrompts(oai, 0);
    assert.deepEqual(active.map(p => p.identifier), ['a']);
    const r = pure.collectPresetBlocks(oai, { limit: 0, characterId: 0 });
    assert.match(r.text, /电影运镜/);
    assert.equal(r.text.includes('纯五感'), false);
    assert.equal(r.text.includes('不该出现'), false);
});

test('角色策略组优先于全局 dummyId；找不到时回退最大组', () => {
    const oai = {
        prompts: [{ identifier: 'x', content: 'X' }],
        prompt_order: [
            { character_id: 100001, order: [{ identifier: 'x', enabled: true }] },
            { character_id: 'char-avatar-zzz', order: [{ identifier: 'x', enabled: false }] },
        ],
    };
    assert.equal(pure.promptOrderGroup(oai, 'char-avatar-zzz').character_id, 'char-avatar-zzz');
    // 角色组里 x 关闭 → 空
    assert.equal(pure.activePresetPrompts(oai, 'char-avatar-zzz').length, 0);
    // 未知 id 回退全局 100001
    assert.equal(pure.activePresetPrompts(oai, 999).length, 1);
});

test('ST 原生 injection_position=1 识别为 in_chat 并按 depth/order 排序', () => {
    const mk = (id, depth, order, content) => ({
        identifier: id, name: id, content,
        injection_position: 1, injection_depth: depth, injection_order: order,
    });
    const oai = {
        prompts: [
            { identifier: 'r1', name: 'relative', injection_position: 0, content: '相对块' },
            mk('d4', 4, 100, '深块'),
            mk('d0', 0, 100, '浅块'),
        ],
        prompt_order: [{ character_id: 100001, order: ['r1', 'd4', 'd0'].map(identifier => ({ identifier, enabled: true })) }],
    };
    const r = pure.collectPresetBlocks(oai, { limit: 0 });
    assert.deepEqual(r.blocks.map(b => b.id), ['r1', 'd0', 'd4']);
    assert.equal(r.blocks[1].position, 'in_chat d0 o100');
});

test('injection_trigger 非 normal 的块跳过并计入 skipped', () => {
    const oai = {
        prompts: [
            { identifier: 'n', content: '普通规则' },
            { identifier: 'c', content: '续写专用 nudge', injection_trigger: ['continue'] },
        ],
        prompt_order: [{ character_id: 100001, order: ['n', 'c'].map(identifier => ({ identifier, enabled: true })) }],
    };
    const r = pure.collectPresetBlocks(oai, { limit: 0 });
    assert.deepEqual(r.blocks.map(b => b.id), ['n']);
    assert.equal(r.skipped[0].reason, 'trigger');
});

test('长文风块顺带提到 <summary> 不整段误杀（>800 字保留语义）', () => {
    const long = '运镜要求：'.padEnd(900, '细') + '结尾用 <summary> 写场记。';
    const v = pure.classifyPresetBlock({ id: 'long-style', content: long });
    assert.equal(v.keep, true);
    assert.match(v.content, /summary/);
});

test('没有 prompt_order 时退回 prompts[].enabled 字段', () => {
    const oai = { prompts: [
        { identifier: 'on', enabled: true, content: '开' },
        { identifier: 'off', enabled: false, content: '关' },
    ] };
    assert.deepEqual(pure.activePresetPrompts(oai).map(p => p.identifier), ['on']);
});
