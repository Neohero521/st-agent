import test from 'node:test';
import assert from 'node:assert/strict';
import {
    levenshtein,
    toolDomain,
    suggestTools,
    toolDomains,
    unknownToolHint,
    isTransientGenerateError,
    backoffMs,
    emptyTurnAction,
    lastStepHint,
    EMPTY_RETRY_HINT,
} from '../index-agent-policy.js';

const NAMES = [
    'char.list', 'char.get', 'char.edit', 'world.list', 'world.get',
    'regex.list', 'regex.upsert', 'script.list', 'script.upsert', 'th.call', 'st.probe',
];

test('levenshtein 基础距离', () => {
    assert.equal(levenshtein('char.list', 'char.lsit'), 2);
    assert.equal(levenshtein('abc', 'abc'), 0);
    assert.equal(levenshtein('', 'abc'), 3);
});

test('toolDomain 取第一个点之前', () => {
    assert.equal(toolDomain('char.list'), 'char');
    assert.equal(toolDomain('st.probe'), 'st');
    assert.equal(toolDomain('standalone'), 'standalone');
});

test('suggestTools：拼写错误优先推荐同域工具', () => {
    const r = suggestTools('char.lsit', NAMES);
    assert.ok(r.includes('char.list'));
    // 前几个候选都应来自 char 域，而不是跨域的 world/regex
    assert.ok(r.slice(0, 3).every(n => n.startsWith('char.')));
});

test('suggestTools：完全无关的名字不硬塞候选', () => {
    const r = suggestTools('zzzzzzzzzz', NAMES);
    assert.deepEqual(r, []);
});

test('suggestTools：限制数量且不重复', () => {
    const r = suggestTools('list', NAMES, 3);
    assert.ok(r.length <= 3);
    assert.equal(new Set(r).size, r.length);
});

test('toolDomains 按数量降序', () => {
    const d = toolDomains(NAMES);
    assert.match(d[0], /^(char|world|regex|script)\(\d+\)$/);
    assert.ok(d.includes('th(1)'));
});

test('unknownToolHint：已删除的 mvu 域明确告知不存在且不推荐同族', () => {
    const hint = unknownToolHint('mvu.build', NAMES);
    assert.match(hint, /已移除/);
    assert.match(hint, /mvu/);
    // 不应把 mvu.* 当候选返回
    assert.doesNotMatch(hint, /最接近的可用工具：mvu/);
});

test('unknownToolHint：拼写错误给候选', () => {
    const hint = unknownToolHint('regex.upser', NAMES);
    assert.match(hint, /regex\.upsert/);
});

test('unknownToolHint：无候选时给 th.call / st.command 兜底通道', () => {
    const hint = unknownToolHint('totally.unknown', NAMES);
    assert.match(hint, /th\.call/);
    assert.match(hint, /st\.command/);
});

test('isTransientGenerateError：限流与 5xx/网络抖动可重试', () => {
    assert.equal(isTransientGenerateError({ status: 429 }), true);
    assert.equal(isTransientGenerateError({ statusCode: 503 }), true);
    assert.equal(isTransientGenerateError(new Error('ECONNRESET')), true);
    assert.equal(isTransientGenerateError(new Error('fetch failed')), true);
    assert.equal(isTransientGenerateError(new Error('locked stream pipeThrough')), true);
});

test('isTransientGenerateError：中止/上下文超限/输出上限不算临时错误', () => {
    const abort = new Error('aborted'); abort.name = 'AbortError';
    assert.equal(isTransientGenerateError(abort), false);
    assert.equal(isTransientGenerateError(new Error('maximum context length exceeded')), false);
    assert.equal(isTransientGenerateError(new Error('invalid max_tokens')), false);
    assert.equal(isTransientGenerateError(new Error('用户停止生成')), false);
    assert.equal(isTransientGenerateError(null), false);
});

test('backoffMs：指数增长且带抖动边界', () => {
    for (let i = 0; i < 4; i++) {
        const v = backoffMs(i);
        assert.ok(v >= 700 && v <= 9200, `attempt ${i} = ${v}`);
    }
    assert.ok(backoffMs(10) <= 9200);
});

test('emptyTurnAction：有正文就停，空且有重试额度才重试', () => {
    assert.equal(emptyTurnAction({ shown: '结论', emptyRetries: 0 }), 'stop');
    assert.equal(emptyTurnAction({ shown: '', reasoningChars: 100, emptyRetries: 0 }), 'retry');
    assert.equal(emptyTurnAction({ shown: '   ', emptyRetries: 2, maxEmptyRetries: 2 }), 'stop');
    assert.equal(emptyTurnAction({ shown: '', emptyRetries: 1, maxEmptyRetries: 2 }), 'retry');
});

test('EMPTY_RETRY_HINT 要求输出工具调用或 final', () => {
    assert.match(EMPTY_RETRY_HINT, /<tool_call>/);
    assert.match(EMPTY_RETRY_HINT, /<final>/);
});

test('lastStepHint 只在最后一步给收尾指令', () => {
    assert.equal(lastStepHint(19, 20), '');
    const h = lastStepHint(20, 20);
    assert.match(h, /最后一步/);
    assert.match(h, /<final>/);
});
