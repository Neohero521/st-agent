import test from 'node:test';
import assert from 'node:assert/strict';
import { noteRepeat, resetRepeat } from '../index-guard.js';

test('相同调用在第 3 次才温和提醒，5/8 次升级', () => {
    resetRepeat();
    assert.equal(noteRepeat('chat.send', { text: 'a' }, { ok: true }), null);
    assert.equal(noteRepeat('chat.send', { text: 'a' }, { ok: true }), null);
    assert.match(noteRepeat('chat.send', { text: 'a' }, { ok: true }), /重复|same tool/i);
    // 第 4 次不在阈值上，不重复轰炸
    assert.equal(noteRepeat('chat.send', { text: 'a' }, { ok: true }), null);
    assert.match(noteRepeat('chat.send', { text: 'a' }, { ok: true }), /连续次数：5|consecutive_calls: 5/);
});

test('参数键排序后等价（属性顺序不同不算新调用）', () => {
    resetRepeat();
    noteRepeat('st.get', { a: 1, b: 2 }, { ok: true });
    noteRepeat('st.get', { b: 2, a: 1 }, { ok: true });
    assert.match(noteRepeat('st.get', { a: 1, b: 2 }, { ok: true }), /重复|same tool/i);
});

test('restart 类工具成功调用清空链，失败仍计数', () => {
    resetRepeat();
    noteRepeat('job.output', { id: 'j1' }, { ok: true });
    noteRepeat('job.output', { id: 'j1' }, { ok: true });
    // 成功等待不提醒，且重置后普通工具重新计数
    assert.equal(noteRepeat('job.output', { id: 'j1' }, { ok: true }), null);

    resetRepeat();
    noteRepeat('job.output', { id: 'bad' }, { ok: false });
    noteRepeat('job.output', { id: 'bad' }, { ok: false });
    assert.match(noteRepeat('job.output', { id: 'bad' }, { ok: false }), /重复|same tool/i);
});

test('exclude 的记录类工具对链透明：穿插不掩盖重复', () => {
    resetRepeat();
    noteRepeat('chat.send', { x: 1 }, { ok: true });
    noteRepeat('todo.write', { items: [] }, { ok: true });
    noteRepeat('goal.update', { text: 'g' }, { ok: true });
    noteRepeat('chat.send', { x: 1 }, { ok: true });
    noteRepeat('team.task.update', { id: 1 }, { ok: true });
    // 中间穿插 todo/goal/team，第三次 chat.send 仍算连续重复
    assert.match(noteRepeat('chat.send', { x: 1 }, { ok: true }), /重复|same tool/i);
});

test('被用户拒绝的调用照常计数', () => {
    resetRepeat();
    noteRepeat('risky.write', { x: 1 }, { denied: true });
    noteRepeat('risky.write', { x: 1 }, { denied: true });
    assert.match(noteRepeat('risky.write', { x: 1 }, { denied: true }), /重复|same tool/i);
});

test('不同参数重置链', () => {
    resetRepeat();
    noteRepeat('chat.send', { text: 'a' }, { ok: true });
    noteRepeat('chat.send', { text: 'a' }, { ok: true });
    assert.equal(noteRepeat('chat.send', { text: 'b' }, { ok: true }), null);
});
