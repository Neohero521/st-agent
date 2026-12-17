/**
 * MVU 六条固定正则资产回归（adv-lib-mvu-assets.js）
 * 写卡器 3.1.63 口径：substituteRegex=0、trimStrings=[]、状态栏正则 ```html 围栏。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { fixedMvuRegexes, FIXED_MVU_REGEX_IDS } from '../adv-lib-mvu-assets.js';

test('fixedMvuRegexes：恰好 6 条且 id 与 FIXED_MVU_REGEX_IDS 一致', () => {
  const list = fixedMvuRegexes('<html><body>x</body></html>');
  assert.equal(list.length, 6);
  const ids = list.map(r => r.id);
  for (const id of FIXED_MVU_REGEX_IDS) assert.ok(ids.includes(id), `缺固定正则 ${id}`);
});

test('每条固定正则：substituteRegex=0、trimStrings=[]、disabled=false', () => {
  const list = fixedMvuRegexes('<html></html>');
  for (const r of list) {
    assert.equal(r.substituteRegex, 0, `${r.scriptName} substituteRegex 应为 0`);
    assert.deepEqual(r.trimStrings, [], `${r.scriptName} trimStrings 应为 []`);
    assert.equal(r.disabled, false);
  }
});

test('mvu-status-bar：placement=[2]、markdownOnly、replaceString 带 ```html 围栏', () => {
  const list = fixedMvuRegexes('<html><body>状态栏</body></html>');
  const bar = list.find(r => r.id === 'mvu-status-bar');
  assert.ok(bar, '存在 mvu-status-bar');
  assert.deepEqual(bar.placement, [2]);
  assert.equal(bar.markdownOnly, true);
  assert.ok(/```html/.test(String(bar.replaceString || '')), '状态栏 replaceString 必须有 ```html 围栏');
});

test('mvu-status-hide：promptOnly 且替换为空', () => {
  const list = fixedMvuRegexes('<html></html>');
  const hide = list.find(r => r.id === 'mvu-status-hide');
  assert.ok(hide);
  assert.equal(hide.promptOnly, true);
  assert.equal(String(hide.replaceString || '').trim(), '');
});
