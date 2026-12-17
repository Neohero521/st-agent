/**
 * 阶段1 写入层规范纯函数回归（adv-lib-spec-pure.js，零 ST 依赖）
 * 运行：node --test tests/  或  npm test
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseResponseText, wbToStEntry, wbPosNum, wbRoleNum,
  stripRegexShell, normalizeRegexScript, toStRegexScript,
} from '../adv-lib-spec-pure.js';

test('parseResponseText：成功纯文本 / 空串 / JSON', () => {
  assert.deepEqual(parseResponseText('OK'), { ok: true, text: 'OK' });
  assert.equal(parseResponseText(''), null);
  assert.deepEqual(parseResponseText('{"a":1}'), { a: 1 });
});

test('wbPosNum / wbRoleNum：字符串与数字归一', () => {
  assert.equal(wbPosNum('before_char'), 0);
  assert.equal(wbPosNum('after_author_note'), 3);
  assert.equal(wbPosNum('示例后'), 6);
  assert.equal(wbPosNum(2), 2);
  assert.equal(wbPosNum('unknown'), 4);
  assert.equal(wbRoleNum('user'), 1);
  assert.equal(wbRoleNum('assistant'), 2);
  assert.equal(wbRoleNum('system'), 0);
});

test('wbToStEntry：enabled/position/strategy/recursion/role 混合风格归一', () => {
  const e = wbToStEntry({
    uid: 7, enabled: false, position: 'before_char',
    strategy: { type: 'constant', keys: ['魔法'], keys_secondary: ['元素'] },
    recursion: { prevent_outgoing: true, prevent_incoming: false, delay_until: 3 },
    name: '测试条目', content: '正文', order: 5, depth: 2, role: 'user',
  }, 3);
  assert.equal(e.uid, 7);
  assert.equal(e.disable, true, 'enabled=false → disable=true');
  assert.equal(e.position, 0);
  assert.equal(e.constant, true);
  assert.deepEqual(e.key, ['魔法']);
  assert.deepEqual(e.keysecondary, ['元素']);
  assert.equal(e.excludeRecursion, true);
  assert.equal(e.preventRecursion, false);
  assert.equal(e.delayUntilRecursion, 3);
  assert.equal(e.order, 5);
  assert.equal(e.depth, 2);
  assert.equal(e.role, 1);
  assert.equal(e.comment, '测试条目');
});

test('stripRegexShell：只剥非 html 语言围栏，保留 ```html 状态栏渲染围栏', () => {
  assert.equal(stripRegexShell('```markdown\n/abc/\n```'), '/abc/');
  assert.equal(stripRegexShell('```js\nx\n```'), 'x');
  const htmlFence = '```html\n<div>x</div>\n```';
  assert.equal(stripRegexShell(htmlFence), htmlFence);
  assert.equal(stripRegexShell('/plain/'), '/plain/');
});

test('normalizeRegexScript：snake_case / destination / enabled 兼容', () => {
  const n = normalizeRegexScript({
    script_name: 'y', find_regex: '/b/', replace_string: 'r',
    markdown_only: true, enabled: false, trim_strings: ['x'],
  });
  assert.equal(n.scriptName, 'y');
  assert.equal(n.findRegex, '/b/');
  assert.equal(n.markdownOnly, true);
  assert.equal(n.disabled, true);
  assert.deepEqual(n.trimStrings, ['x']);
});

test('toStRegexScript：严格 13 个 camelCase 字段，无名正则返回 null', () => {
  const out = toStRegexScript({ scriptName: 'x', findRegex: '/a/g', replaceString: '', placement: [2], markdownOnly: true });
  assert.ok(out);
  assert.deepEqual(Object.keys(out).sort(),
    ['disabled', 'findRegex', 'id', 'markdownOnly', 'maxDepth', 'minDepth', 'placement', 'promptOnly', 'replaceString', 'runOnEdit', 'scriptName', 'substituteRegex', 'trimStrings'].sort());
  assert.equal(out.scriptName, 'x');
  assert.equal(out.substituteRegex, 0);
  assert.deepEqual(out.trimStrings, []);
  assert.deepEqual(out.placement, [2]);
  assert.equal(toStRegexScript({ findRegex: '/x/' }), null);
});
