/**
 * 聊天内工具注册的回归测试（v1.50.1）
 *
 * 背景：ST 的 ToolManager 会把每个注册的工具定义塞进每一次 chat completion 请求，
 * 旧版把 244 个工具全注册，正常角色卡聊天被工具说明淹没。这里锁死三件事：
 *   1. 旧命名能被识别并清理；
 *   2. 默认（registerChatTools=false 或 enabled=false）绝不附着；
 *   3. 只暴露 1 个总入口，描述里明确「正常角色扮演不要调用」。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    CHAT_TOOL_DISPATCHER, CHAT_TOOL_PREFIX, legacyChatToolName, isOursChatTool,
    chatToolNamesToPurge, shouldAttachChatTools, dispatcherDefinition,
} from '../chat-tools-pure.js';

test('旧版命名：点号换成下划线并加 stagent_ 前缀', () => {
    assert.equal(legacyChatToolName('char.list'), 'stagent_char_list');
    assert.equal(legacyChatToolName('script.upsert'), 'stagent_script_upsert');
});

test('归属判定：自己的才认，别人的一个都不碰', () => {
    assert.equal(isOursChatTool('stagent'), true);
    assert.equal(isOursChatTool('stagent_char_list'), true);
    assert.equal(isOursChatTool('stagent_evil'), true, '前缀相同即视为本插件遗留，可安全清除');
    assert.equal(isOursChatTool('weather'), false);
    assert.equal(isOursChatTool('stagentx'), false);
    assert.equal(isOursChatTool(''), false);
    assert.equal(isOursChatTool(undefined), false);
});

test('清理名单 = 实际注册里的本插件项 ∪ 按工具表反推的历史名', () => {
    const registered = ['stagent_char_list', 'stagent', 'weather', 'translate'];
    const names = chatToolNamesToPurge(registered, ['char.list', 'world.get']);
    assert.deepEqual(names.sort(), ['stagent', 'stagent_char_list', 'stagent_world_get']);
    assert.equal(names.includes('weather'), false);
});

test('清理名单去重，且不重复推同名的历史项', () => {
    const names = chatToolNamesToPurge(['stagent_char_list'], ['char.list', 'char.list']);
    assert.equal(names.length, 1);
});

test('默认不附着：两个开关都得为真', () => {
    assert.equal(shouldAttachChatTools({}), false);
    assert.equal(shouldAttachChatTools({ enabled: true }), false);
    assert.equal(shouldAttachChatTools({ registerChatTools: true }), false, '插件总开关关掉也不许挂');
    assert.equal(shouldAttachChatTools({ enabled: true, registerChatTools: false }), false);
    assert.equal(shouldAttachChatTools({ enabled: true, registerChatTools: true }), true);
});

test('总入口：一个名字、一个 tool 参数、描述里写明正常聊天别调', () => {
    const def = dispatcherDefinition({ toolCount: 244 });
    assert.equal(def.name, CHAT_TOOL_DISPATCHER);
    assert.equal(def.name, CHAT_TOOL_PREFIX);
    assert.ok(def.description.includes('正常角色扮演'));
    assert.ok(def.description.includes('244'), '描述里应给出工具规模的上界提示');
    assert.equal(def.description.length < 400, true, '描述必须短，它每轮都进请求');
});