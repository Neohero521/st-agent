/**
 * 阶段2 体检口径回归（adv-lib-card-audit.js，纯函数）
 * 覆盖：开场白 warn 不阻断、状态栏 message 快照/楼层守卫、规则根覆盖与坏根。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { auditCardPack, auditStatusBar, auditRuleRoots } from '../adv-lib-card-audit.js';

test('开场白缺 <StatusPlaceHolderImpl/> 只进 notes，不进 problems（写卡器 3.1.40/42 仅 warn）', () => {
  const pack = { data: { first_mes: '你好，旅行者。', extensions: { regex_scripts: [], tavern_helper: { scripts: [] } }, character_book: { entries: [] } } };
  const r = auditCardPack(pack, { scopedAllowed: true });
  assert.ok(!r.problems.some(p => p.includes('开场白')), '开场白缺占位不应是 problem');
  assert.ok(r.notes.some(n => n.includes('开场白')), '开场白缺占位应进 notes');
});

test('auditStatusBar：try/catch + getAllVariables 回退的楼层快照合规', () => {
  const safe = [
    '<!DOCTYPE html><html><head><script type="module">',
    'function populate(v){ var all=v||getAllVariables(); }',
    'async function init(){ await waitGlobalInitialized("Mvu");',
    'var _floorVars=null; try{_floorVars=getVariables({type:"message"});}catch(e){_floorVars=null;}',
    'populate(_floorVars&&Object.keys(_floorVars).length?_floorVars:undefined);',
    'if(_cwIsLatestStatusMessage()){ eventOn(Mvu.events.VARIABLE_UPDATE_ENDED,function(v){populate(v);}); }',
    'function _cwIsLatestStatusMessage(){ return true; }',
    '</script></head><body></body></html>',
  ].join('\n');
  const r = auditStatusBar(safe, 'stat_data:\n  修为: 0\n');
  assert.ok(!r.problems.some(p => p.includes('裸用')), '安全快照不应报裸用');
  assert.ok(r.notes.some(n => n.includes('楼层快照') || n.includes('楼层守卫')), '应给合规 note');
});

test('auditStatusBar：裸用 getVariables(message) 无回退报 problem', () => {
  const bare = '<!DOCTYPE html><script>async function init(){ var x=getVariables({type:"message"}); eventOn(Mvu.events.VARIABLE_UPDATE_ENDED,function(v){}); }</script>';
  const r = auditStatusBar(bare, 'stat_data:\n  修为: 0\n');
  assert.ok(r.problems.some(p => p.includes('裸用')));
});

test('auditStatusBar：有事件监听但无楼层守卫给 note', () => {
  const noGuard = '<!DOCTYPE html><script>async function init(){ getAllVariables(); eventOn(Mvu.events.VARIABLE_UPDATE_ENDED,function(v){}); }</script>';
  const r = auditStatusBar(noGuard, 'stat_data:\n  修为: 0\n');
  assert.ok(r.notes.some(n => n.includes('楼层守卫')));
});

test('auditRuleRoots：每个真实根都被覆盖且无坏根 → ok', () => {
  const rule = '更新 /修为/ 数值；/灵石/ 增减；/世界/ 时间地点。';
  const r = auditRuleRoots(rule, ['修为', '灵石', '世界']);
  assert.equal(r.ok, true);
  assert.equal(r.problems.length, 0);
});

test('auditRuleRoots：漏覆盖真实根 → problem', () => {
  const rule = '只更新 /修为/。';
  const r = auditRuleRoots(rule, ['修为', '灵石']);
  assert.ok(r.problems.some(p => p.includes('灵石')));
});

test('auditRuleRoots：规则里出现不存在的多段根 → problem', () => {
  const rule = '更新 /修为/；再写 /太虚纪/好感度/。';
  const r = auditRuleRoots(rule, ['修为']);
  assert.ok(r.problems.some(p => p.includes('太虚纪')));
});

test('auditRuleRoots：无 InitVar 键时跳过（不报错）', () => {
  const r = auditRuleRoots('随便写', []);
  assert.equal(r.ok, true);
});
