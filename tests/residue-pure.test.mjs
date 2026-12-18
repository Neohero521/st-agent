import test from 'node:test';
import assert from 'node:assert/strict';
import {
    classifyOwnership,
    flattenScriptTrees,
    isOwnInjectKey,
    protocolMarkers,
    sanitizeGeneratedText,
    summarizeResidue,
} from '../residue-pure.js';

test('旧版注入 key 同时识别 st-agent 与 stagent 命名', () => {
    assert.equal(isOwnInjectKey('st-agent'), true);
    assert.equal(isOwnInjectKey('st-agent:preset'), true);
    assert.equal(isOwnInjectKey('stagent_triggers'), true);
    assert.equal(isOwnInjectKey('stagent:global'), true);
    assert.equal(isOwnInjectKey('user-world-info'), false);
});

test('classifyOwnership 识别 id、名称和正文标记，但不按业务词误判', () => {
    assert.equal(classifyOwnership({ id: 'st-agent-regex-1' }).owned, true);
    assert.equal(classifyOwnership({ name: '[ST Agent] 开场白修复' }).owned, true);
    assert.equal(classifyOwnership({ content: 'prefix\n[st-agent]\nx' }).owned, true);
    assert.equal(classifyOwnership({ name: '开场白生成器', content: '用户自己的脚本' }).owned, false);
});

test('sanitizeGeneratedText 优先保留 final 正文并删除工具协议', () => {
    const raw = [
        '好的，我先调用工具',
        '<tool_call name="char.update">{"field":"first_mes"}</tool_call>',
        '<final>',
        '夜色落在窗台。',
        '</final>',
    ].join('\n');
    const result = sanitizeGeneratedText(raw);
    assert.equal(result.changed, true);
    assert.equal(result.text, '夜色落在窗台。');
    assert.ok(result.markers.includes('tool_call'));
    assert.ok(result.markers.includes('final_tag'));
});

test('sanitizeGeneratedText 清理未闭合工具 JSON 和开场白说明前缀', () => {
    const raw = '好的，这是为你生成的开场白：\n\n```text\n你好，旅行者。\n```\n<tool_call>{"broken":';
    const result = sanitizeGeneratedText(raw);
    assert.equal(result.text, '你好，旅行者。');
    assert.ok(result.markers.includes('chatty_label'));
});

test('sanitizeGeneratedText 还原被二次转义的换行', () => {
    const result = sanitizeGeneratedText('第一行\\n第二行\\n第三行');
    assert.equal(result.text, '第一行\n第二行\n第三行');
});

test('正常角色正文不被误改', () => {
    const raw = '她笑着说：“这只是一段普通对话，没有协议标签。”';
    const result = sanitizeGeneratedText(raw);
    assert.equal(result.changed, false);
    assert.deepEqual(result.markers, []);
    assert.equal(result.text, raw);
});

test('flattenScriptTrees 递归展开文件夹并保留路径', () => {
    const scripts = flattenScriptTrees([
        {
            type: 'folder',
            name: '写作工具',
            scripts: [
                { id: 'st-agent-x', name: '旧脚本', content: '' },
                { id: 'user-script', name: '我的脚本', content: '' },
            ],
        },
    ], 'global');
    assert.equal(scripts.length, 2);
    assert.equal(scripts[0].path, '写作工具 / 旧脚本');
    assert.equal(scripts[0].owned, true);
    assert.equal(scripts[1].owned, false);
});

test('summarizeResidue 只把自动项计入 removable', () => {
    const summary = summarizeResidue({
        textFixes: [{ auto: true }],
        regexes: [{ auto: true }, { auto: false }],
        scripts: [],
        worldEntries: [{ auto: false }],
    });
    assert.equal(summary.textFixes.auto, 1);
    assert.equal(summary.regexes.total, 2);
    assert.equal(summary.regexes.auto, 1);
    assert.equal(summary.removable, 2);
});

test('protocolMarkers 覆盖旧 upsert 输出块', () => {
    assert.deepEqual(protocolMarkers('::: upsert script: x'), ['upsert_block']);
});
