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
    providerRetryAfterMs,
    retryWaitMs,
    interruptedVisibleText,
    emptyTurnAction,
    lastStepHint,
    EMPTY_RETRY_HINT,
} from '../index-agent-policy.js';

const NAMES = [
    'runtime.info', 'th.api', 'th.call', 'st.command', 'js.eval',
    'plan.write', 'todo.write', 'session.list', 'spill.read',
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
    const r = suggestTools('th.cal', NAMES);
    assert.ok(r.includes('th.call'));
    assert.ok(r.slice(0, 3).every(n => n.startsWith('th.')));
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
    assert.match(d[0], /^(th|session)\(\d+\)$/);
    assert.ok(d.includes('runtime(1)'));
});

test('unknownToolHint：旧专用域明确改走通用通道', () => {
    const hint = unknownToolHint('char.update', NAMES);
    assert.match(hint, /专用工具已移除/);
    assert.match(hint, /th\.call/);
    assert.doesNotMatch(hint, /最接近的可用工具：char/);
});

test('unknownToolHint：拼写错误给候选', () => {
    const hint = unknownToolHint('th.cal', NAMES);
    assert.match(hint, /th\.call/);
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

test('providerRetryAfterMs：支持毫秒头、秒头、Headers 对象和直接字段', () => {
    assert.equal(providerRetryAfterMs({ providerRetryAfterMs: 1234 }), 1234);
    assert.equal(providerRetryAfterMs({ headers: { 'retry-after-ms': '2500' } }), 2500);
    assert.equal(providerRetryAfterMs({ headers: { 'Retry-After': '3' } }), 3000);
    const headers = new Map([['retry-after', '0']]);
    headers.get = key => Map.prototype.get.call(headers, String(key).toLowerCase());
    assert.equal(providerRetryAfterMs({ headers }), 0);
    assert.equal(providerRetryAfterMs({ response: { headers: { 'retry-after': 'nonsense' } } }), 0);
});

test('retryWaitMs：服务端等待时间优先并限制上限，否则使用指数退避', () => {
    assert.equal(retryWaitMs({ headers: { 'retry-after': '30' } }, 0, { cap: 10000 }), 10000);
    assert.equal(retryWaitMs({ providerRetryAfterMs: 1500 }, 0, { cap: 10000 }), 1500);
    const jittered = retryWaitMs({}, 0, { cap: 10000 });
    assert.ok(jittered >= 700 && jittered <= 1150);
});

test('interruptedVisibleText：保留正文和未闭合 final，丢弃半截工具 JSON', () => {
    assert.equal(interruptedVisibleText('已经完成前半段，'), '已经完成前半段，');
    assert.equal(interruptedVisibleText('<final>结论写了一半'), '结论写了一半');
    assert.equal(interruptedVisibleText('准备调用：<tool_call name="x">{"a":'), '准备调用：');
    assert.equal(interruptedVisibleText('<tool_call name="x">{"a":1}</tool_call>'), '');
    assert.equal(interruptedVisibleText('   '), '');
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
