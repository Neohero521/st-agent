/**
 * 变量更新规则生成回归（adv-lib-wc-entries.js）
 * 重点：wcVarUpdateRuleFromInitVar 从真实 InitVar 树派生，不再套写死的恋爱卡字段。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { wcVarUpdateRuleFromInitVar } from '../adv-lib-wc-entries.js';

test('从 InitVar 树派生规则：含真实根、UpdateVariable 契约与更新语义', () => {
  const init = [
    'stat_data:',
    '  修为: 0',
    '  灵石: 100',
    '  世界:',
    '    当前时间: 辰时',
    '    当前地点: 青云宗',
  ].join('\n');
  const rule = wcVarUpdateRuleFromInitVar(init);
  assert.ok(rule, '应返回规则文本');
  assert.ok(rule.includes('/修为/'), '含 /修为/ 根');
  assert.ok(rule.includes('/灵石/'), '含 /灵石/ 根');
  assert.ok(rule.includes('/世界/'), '含 /世界/ 根');
  assert.ok(rule.includes('<UpdateVariable>'), '含输出契约');
  assert.ok(/delta|replace|insert/.test(rule), '含 delta/replace/insert 更新语义');
});

test('空串或无键 InitVar 返回 null', () => {
  assert.equal(wcVarUpdateRuleFromInitVar(''), null);
  assert.equal(wcVarUpdateRuleFromInitVar('# 只有注释\n'), null);
});

test('跳过 _ 前缀只读与 $ 前缀派生字段，不把它们当可更新根', () => {
  const init = 'stat_data:\n  修为: 0\n  _关系阶段: 陌生\n  $成就: 1\n';
  const rule = wcVarUpdateRuleFromInitVar(init);
  assert.ok(rule);
  assert.ok(rule.includes('/修为/'));
  assert.ok(!rule.includes('/_关系阶段/'), '不应把 _ 字段写成可更新路径');
  assert.ok(!rule.includes('/$成就/'), '不应把 $ 字段写成可更新路径');
});

test('世界卡风格（修为/灵根/宗门/声望/气运/因果）根键全部进入规则', () => {
  const init = [
    'stat_data:',
    '  修为: 0',
    '  灵根: 无',
    '  宗门: 散修',
    '  声望: 0',
    '  气运: 0',
    '  因果: 0',
  ].join('\n');
  const rule = wcVarUpdateRuleFromInitVar(init);
  assert.ok(rule);
  for (const k of ['修为', '灵根', '宗门', '声望', '气运', '因果']) {
    assert.ok(rule.includes('/' + k + '/'), `规则应覆盖根 /${k}/`);
  }
});
