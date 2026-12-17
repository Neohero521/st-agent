/**
 * v1.54 写卡输出质量回归（对照「Au-角色创作台 5.9」的做法）。
 *
 * 钉死四类真实故障：
 *   1. 无内容输出：generate 返回空串/详情对象，但流式事件里其实有正文 → 必须用流兜底；
 *   2. 只有思考没有正文：要报「已收到思考过程…正文为空」并给可操作建议，而不是返回空字符串；
 *   3. 牛头不对马嘴：没写 guard 时也必须注入「写卡模式说明」（depth 0），把角色扮演拉回写卡；
 *   4. 被截断：结尾切在半句要标 truncated 并给调大最大回复长度的提示；maxTokens 要落到 custom_api。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'st-agent-quality-'));
const extDir = path.join(tmp, 'public/scripts/extensions/third-party/st-agent');
fs.mkdirSync(extDir, { recursive: true });
fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ type: 'module' }));
fs.writeFileSync(path.join(tmp, 'public/scripts/extensions.js'), 'export function getContext() { return globalThis.__staCtx; }\n');
for (const name of fs.readdirSync(repoRoot)) {
    if (name.endsWith('.js')) fs.copyFileSync(path.join(repoRoot, name), path.join(extDir, name));
}

const listeners = new Map();
const bus = {
    on(evt, fn) { if (!listeners.has(evt)) listeners.set(evt, new Set()); listeners.get(evt).add(fn); },
    removeListener(evt, fn) { listeners.get(evt)?.delete(fn); },
};
const emit = (evt, ...args) => { for (const fn of [...(listeners.get(evt) || [])]) fn(...args); };

const ctx = {
    extensionSettings: {},
    saveSettingsDebounced() { },
    preset_name: '写卡预设',
    chatCompletionSettings: { preset_settings_openai: '写卡预设' },
    eventSource: bus,
};
globalThis.__staCtx = ctx;

let behavior = 'normal';
const calls = [];
globalThis.TavernHelper = {
    getTavernHelperVersion: () => '4.13.1',
    getLoadedPresetName: () => '写卡预设',
    getContext: () => ctx,
    stopGenerationById(id) { calls.push({ stop: id }); return true; },
    async generate(config) {
        calls.push(config);
        if (behavior === 'stream-only') {
            emit('js_stream_token_received_incrementally', '前半句，', config.generation_id);
            emit('js_stream_token_received_incrementally', '后半句。', config.generation_id);
            return { message: '' };
        }
        if (behavior === 'both-events') {
            // 真实 JSR：responseGenerator 每来一个增量都会同时发 fully（全文）与 incrementally（增量）
            emit('js_stream_token_received_fully', '前半句，', config.generation_id);
            emit('js_stream_token_received_incrementally', '前半句，', config.generation_id);
            emit('js_stream_token_received_fully', '前半句，后半句。', config.generation_id);
            emit('js_stream_token_received_incrementally', '后半句。', config.generation_id);
            return { message: '' };
        }
        if (behavior === 'reasoning-only') {
            emit('js_reasoning_token_received_fully', '想了很久'.repeat(50), config.generation_id);
            return { message: '', reasoning: '想了很久' };
        }
        if (behavior === 'hang') return new Promise(() => { });
        if (behavior === 'cut') return { message: '他抬手，想说什么，' };
        return { message: '他抬手，最终什么也没说。' };
    },
    async generateRaw(config) { calls.push(config); return '纯净正文'; },
};

const genmode = await import(path.join(extDir, 'adv-lib-genmode.js'));

test('默认护栏：不传 guard 也注入写卡模式说明（depth 0）', async () => {
    const r = await genmode.authorGenerate({ mode: 'preset', system: 'S', input: '写开场' });
    assert.equal(r.text, '他抬手，最终什么也没说。');
    assert.equal(r.truncated, false);
    const sent = calls.at(-1);
    assert.equal(sent.injects.length, 1);
    assert.equal(sent.injects[0].position, 'in_chat');
    assert.equal(sent.injects[0].depth, 0);
    assert.match(sent.injects[0].content, /写卡模式说明/);
    assert.match(sent.injects[0].content, /只输出可以直接填入/);
    assert.equal(sent.should_stream, true);
    assert.ok(sent.generation_id);
});

test('用户 guard 追加在默认护栏之后，不顶掉默认护栏', async () => {
    await genmode.authorGenerate({ mode: 'preset', input: 'x', guard: '避免重复用词' });
    const sent = calls.at(-1);
    assert.match(sent.injects[0].content, /写卡模式说明/);
    assert.match(sent.injects[0].content, /避免重复用词/);
});

test('流式兜底：返回空 message，但流里有正文 → 用流', async () => {
    behavior = 'stream-only';
    const r = await genmode.authorGenerate({ mode: 'preset', input: '写开场' });
    behavior = 'normal';
    assert.equal(r.text, '前半句，后半句。');
    assert.equal(r.streamed, true);
    assert.equal(r.truncated, false);
});

test('fully + incrementally 同时到：正文不能重复拼接（v1.54.1）', async () => {
    behavior = 'both-events';
    const r = await genmode.authorGenerate({ mode: 'preset', input: '写开场' });
    behavior = 'normal';
    assert.equal(r.text, '前半句，后半句。');
    assert.equal(r.chars, 8);
});

test('非流式也要有看门狗：stream=false 挂起仍会超时中止（v1.54.1）', async () => {
    behavior = 'hang';
    calls.length = 0;
    await assert.rejects(
        () => genmode.authorGenerate({ mode: 'preset', input: '写开场', stream: false, timeoutSec: 1 }),
        /1 秒没收到有效响应/,
    );
    assert.ok(calls.some(c => c && c.stop), '非流式路径也应调用 stopGenerationById');
    behavior = 'normal';
});

test('只有思考没有正文：给可操作诊断而不是空字符串', async () => {
    behavior = 'reasoning-only';
    await assert.rejects(
        () => genmode.authorGenerate({ mode: 'preset', input: '写开场' }),
        /已收到模型思考过程[\s\S]*正文为空/,
    );
    behavior = 'normal';
});

test('静默超时：stopGenerationById 被调用，错误里写明秒数', async () => {
    behavior = 'hang';
    calls.length = 0;
    await assert.rejects(
        () => genmode.authorGenerate({ mode: 'preset', input: '写开场', timeoutSec: 1 }),
        /1 秒没收到有效响应/,
    );
    assert.ok(calls.some(c => c && c.stop), '应调用 stopGenerationById');
    behavior = 'normal';
});

test('结尾切在半句：标 truncated 并给调大最大回复长度的提示', async () => {
    behavior = 'cut';
    const r = await genmode.authorGenerate({ mode: 'preset', input: '写开场' });
    behavior = 'normal';
    assert.equal(r.truncated, true);
    assert.match(r.truncationHint, /最大回复长度/);
});

test('maxTokens 落到 custom_api.max_tokens，preset 编排仍交给预设', async () => {
    await genmode.authorGenerate({ mode: 'preset', input: 'x', maxTokens: 8192 });
    const sent = calls.at(-1);
    assert.equal(sent.custom_api.max_tokens, 8192);
    assert.equal('ordered_prompts' in sent, false);
});

test('stripThinking 剥内联思考；looksTruncated 认逗号结尾与未闭合围栏', () => {
    assert.equal(genmode.stripThinking('\u003cthink\u003e想一下\u003c/think\u003e正文').text, '正文');
    assert.equal(genmode.stripThinking('普通正文').text, '普通正文');
    assert.equal(genmode.stripThinking('\u003cthink\u003e还没写完').text, '');
    assert.equal(genmode.looksTruncated('他说，'), true);
    assert.equal(genmode.looksTruncated('他说。'), false);
    assert.equal(genmode.looksTruncated('```js\nconst a = 1;'), true);
    assert.equal(genmode.looksTruncated('```js\nconst a = 1;\n```'), false);
});

test('isolated 模式仍不注入 guard，也不带 custom_api', async () => {
    await genmode.authorGenerate({ mode: 'isolated', system: 'S', input: 'hi' });
    const sent = calls.at(-1);
    assert.deepEqual(sent.injects, []);
    assert.equal(sent.custom_api, undefined);
    assert.equal(sent.max_chat_history, 0);
});