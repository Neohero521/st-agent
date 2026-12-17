/**
 * v1.55 隔离层：认领规则 + 汇总口径 + 聊天工具硬闸。
 * 这些判定的准确性直接决定「清理会不会误删用户自己写的东西」，必须钉住。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    isOwnInjectKey, promptLooksOurs, regexLooksOurs, summarizeLeaks,
} from '../adv-lib-isolation-pure.js';
import { shouldAttachChatTools } from '../chat-tools-pure.js';

test('只认自己的注入槽位，别人的不动', () => {
    for (const k of ['st-agent', 'st-agent:card', 'stagent', 'ST_Agent']) {
        assert.equal(isOwnInjectKey(k), true, k);
    }
    for (const k of ['note', '1_memory', 'my-agent', 'stagentic', 'sta-note', 'sta']) {
        assert.equal(isOwnInjectKey(k), false, k);
    }
});

test('提示词认领只认显式署名', () => {
    assert.equal(promptLooksOurs({ id: 'stagent_abc' }), true);
    assert.equal(promptLooksOurs({ id: 'st-agent-x' }), true);
    assert.equal(promptLooksOurs({ name: '[ST Agent] 写卡规范' }), true);
    assert.equal(promptLooksOurs({ name: '【ST Agent】读卡指引' }), true);
    assert.equal(promptLooksOurs({ content: '[st-agent]\n这条是插件写的' }), true);
    // 用户自己写的内容不能被误判
    assert.equal(promptLooksOurs({ id: 'main', name: '主提示', content: '你是{{char}}，请扮演好角色' }), false);
    assert.equal(promptLooksOurs({ id: 'x', name: '关于 ST Agent 的说明', content: '讲讲这个插件' }), false);
    assert.equal(promptLooksOurs(null), false);
});

test('正则认领按 id / 署名名判定', () => {
    assert.equal(regexLooksOurs({ id: 'st-agent-abc123' }), true);
    assert.equal(regexLooksOurs({ scriptName: 'st-agent 隐藏标记' }), true);
    assert.equal(regexLooksOurs({ id: 'abc', scriptName: '[美化] 状态栏' }), false);
    assert.equal(regexLooksOurs({}), false);
});

test('汇总：干净 / 有残留 / 真在漏', () => {
    const clean = summarizeLeaks({});
    assert.equal(clean.total, 0);
    assert.equal(clean.level, 'clean');

    const leftovers = summarizeLeaks({
        triggers: [{ id: 't1', enabled: false }],
    });
    assert.equal(leftovers.total, 0, '停用的触发器不算');

    const leaking = summarizeLeaks({
        tools: ['stagent'],
        injects: [
            { key: 'st-agent', chars: 120 },
            { key: 'note', chars: 10 },
        ],
        presetPrompts: [
            { id: 'stagent_a', content: 'x'.repeat(500), enabled: true },
            { id: 'main', content: 'y'.repeat(2000) },
        ],
    });
    assert.equal(leaking.chat_tools.length, 1);
    assert.equal(leaking.injects.length, 1, 'note 不是本插件的');
    assert.equal(leaking.preset_prompts.length, 1);
    assert.equal(leaking.leak_chars, 620);
    assert.equal(leaking.level, 'leaking');
});

test('完全隔离是硬闸：勾了聊天工具也不许挂', () => {
    assert.equal(shouldAttachChatTools({ enabled: true, registerChatTools: true, quietMode: true }), false);
    assert.equal(shouldAttachChatTools({ enabled: true, registerChatTools: true, quietMode: false }), true);
    assert.equal(shouldAttachChatTools({ enabled: true, registerChatTools: true }), true, '未设置过 quietMode 的老存档按未开启处理');
});
