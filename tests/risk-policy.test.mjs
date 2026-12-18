import test from 'node:test';
import assert from 'node:assert/strict';
import { adjustRiskLevel } from '../risk-pure.js';

test('只读子任务委派不额外提权', () => {
    assert.equal(adjustRiskLevel('sub.spawn', { task: '盘点 API' }, 2), 2);
});

test('allowWrite 的子任务委派按高危审批', () => {
    assert.equal(adjustRiskLevel('sub.spawn', { task: '执行修复', allowWrite: true }, 2), 3);
    assert.equal(adjustRiskLevel('sub.spawn', { task: '执行修复', allowWrite: true }, 1), 3);
});

test('其他工具参数不改变风险等级', () => {
    assert.equal(adjustRiskLevel('fs.read', { path: 'README.md' }, 1), 1);
});
