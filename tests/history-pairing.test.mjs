import test from 'node:test';
import assert from 'node:assert/strict';
import { compactHistory, isToolResultMessage, messageHasToolCall } from '../index-history-pure.js';

const sys = { role: 'system', content: 'S' };
const user = (c) => ({ role: 'user', content: c });
const asst = (c) => ({ role: 'assistant', content: c });

test('未超预算原样返回', () => {
    const list = [sys, user('hi')];
    assert.equal(compactHistory(list, 99999), list);
});

test('早期普通长消息被压短，工具协议消息不被半截截断', () => {
    const longPlain = 'x'.repeat(2000);
    const toolPayload = '<tool_result name="st.get" ok="true">' + 'y'.repeat(2000) + '</tool_result>';
    // 长普通消息必须落在“最近 3 条”保护窗口之外才会进入早期压缩。
    const list = [sys, user('任务'), asst(longPlain), user(toolPayload), asst('中间步'), user('收尾问题'), asst('收尾')];
    const out = compactHistory(list, 3200);
    const joined = out.map(m => m.content).join('\n');
    assert.match(joined, /早期结果已压缩/);
    // 工具回执要么完整保留，要么随硬裁整体省略；不能被切成无法解析的半截。
    if (joined.includes('tool_result')) {
        assert.ok(joined.includes('</tool_result>'), '保留的 tool_result 必须闭合');
    }
});

test('硬裁边界不会留下没有 assistant 调用的孤儿 tool_result', () => {
    // 构造：旧调用 A + 它的结果 R，之后用大量近期消息占满预算，
    // 让朴素的“从后往前装”恰好从 R 开始保留。
    const callA = asst('思考…\n<tool_call name="st.get">' + 'a'.repeat(800) + '</tool_call>');
    const resultR = user('<tool_result name="st.get" ok="true">' + 'r'.repeat(200) + '</tool_result>');
    const filler = [];
    for (let i = 0; i < 20; i++) filler.push(user('近期消息 ' + i + ' ' + 'z'.repeat(500)));
    const list = [sys, user('任务'), callA, resultR, ...filler];

    const out = compactHistory(list, 9000, { bodyMinChars: 4000 });
    // 找到省略提示之后的第一条真实消息（提示本身也是 user）。
    const firstKeptIdx = out.findIndex((m, i) => i > 0 && !/更早的 .* 上下文已省略/.test(m.content));
    const first = out[firstKeptIdx];
    if (isToolResultMessage(first)) {
        // 若第一条是一串 tool_result 的开头，它前一条必须是对应 assistant 调用。
        const prev = out[firstKeptIdx - 1];
        assert.ok(
            messageHasToolCall(prev),
            'tool_result 前必须配对 assistant tool_call，实际前一条：' + String(prev?.content).slice(0, 80),
        );
    }
    // 无论如何，system 与最新消息都在。
    assert.equal(out[0].role, 'system');
    assert.match(out.at(-1).content, /近期消息 19/);
});

test('连续多个 tool_result 一起回补到同一个 assistant 调用', () => {
    const call = asst('<tool_call name="batch">' + 'c'.repeat(600) + '</tool_call>');
    const r1 = user('<tool_result name="batch" ok="true">1</tool_result>');
    const r2 = user('<tool_result name="batch" ok="true">2</tool_result>');
    const filler = Array.from({ length: 18 }, (_, i) => user('f' + i + ' ' + 'z'.repeat(500)));
    const out = compactHistory([sys, user('t'), call, r1, r2, ...filler], 8000, { bodyMinChars: 3000 });
    const joined = out.map(m => m.content).join('|');
    if (joined.includes('>1</tool_result>') || joined.includes('>2</tool_result>')) {
        assert.ok(joined.includes('<tool_call name="batch"'), '保留任一结果时必须保留其调用');
    }
});
