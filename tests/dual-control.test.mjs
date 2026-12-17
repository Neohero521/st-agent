/**
 * v1.50 双端控制层纯函数回归（零 ST 依赖）。
 * 覆盖：版本/能力/通道计划、脚本树生命周期、世界书 40 字段与 JSR 绑定条目、正则归一与试跑。
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { parseVersion, cmpVersion, gteVersion, capReport, planChannels, versionVerdict, jsonSafe, thRisk, CAP_GROUPS } from '../adv-lib-compat-pure.js';
import {
    normScript, normFolder, upsertScript, findScript, removeScript, moveScript, duplicateScript,
    ensureFolderPath, countTree, describeTree, parseScriptImport, exportScripts, normTrees,
} from '../adv-lib-script-pure.js';
import {
    normalizeWbEntry, toTavernEntry, fromTavernEntry, isBindingEntry, bindingScriptsFromBook,
    applyBindingToEntries, makeBindingEntry, posNumToName, posNameToNum, summarizeWbEntry, BINDING_UID,
} from '../adv-lib-wb-pure.js';
import { normalizeRegexScript, toTavernRegex, fromTavernRegex, testRegexReplace, auditRegexScript, parseFindRegex, REGEX_PLACEMENT } from '../adv-lib-regex-pure.js';

/* ------------------------------ 版本 / 能力 / 通道 ------------------------------ */

test('版本解析与比较：4.13.1 / v1.19.1 / 1.19', () => {
    assert.deepEqual(parseVersion('4.13.1'), [4, 13, 1]);
    assert.deepEqual(parseVersion('v1.19.1-release'), [1, 19, 1]);
    assert.deepEqual(parseVersion('1.19'), [1, 19, 0]);
    assert.equal(cmpVersion('4.13.1', '4.13.0'), 1);
    assert.equal(cmpVersion('1.9.0', '1.19.0'), -1);
    assert.equal(cmpVersion('1.19.1', '1.19.1'), 0);
    assert.ok(gteVersion('1.19.1', '1.12.0'));
    assert.equal(cmpVersion(null, '1.0.0'), -1, '未知版本按 0.0.0 处理，不抛错');
    assert.equal(Number.isFinite(cmpVersion(undefined, undefined)), true);
});

test('能力报告：缺函数按域归集，core 三项判定', () => {
    const api = { getScriptTrees() { }, replaceScriptTrees() { }, getWorldbook() { }, getChatMessages() { } };
    const r = capReport(api);
    assert.equal(r.installed, true);
    assert.equal(r.methods, 4);
    assert.equal(r.groups.script.present < r.groups.script.total, true);
    assert.ok(r.groups.script.missing.includes('updateScriptTreesWith'));
    assert.equal(r.core.scripts, false, 'replaceScriptTrees 有、getScriptTrees 有，但 getAllEnabledScriptButtons 缺，core.scripts 仍要求整组');
    assert.equal(r.core.chat, false);
    assert.equal(capReport(null).installed, false);
});

test('通道计划：没 JSR 时全部降级且 primary 不是 th', () => {
    const p1 = planChannels({ th: null, features: { getContext: true, extensionSettings: true, fetch: true } });
    for (const [domain, v] of Object.entries(p1)) {
        assert.notEqual(v.primary, 'th', `${domain} 不该走 th`);
        assert.equal(v.degraded, true);
    }
    const api = Object.fromEntries(Object.values(CAP_GROUPS).flat().map(f => [f, () => { }]));
    const p2 = planChannels({ th: api, features: { getContext: true, extensionSettings: true, fetch: true } });
    assert.equal(p2.script.primary, 'th');
    assert.equal(p2.worldbook.primary, 'th');
    assert.equal(p2.chat_message.primary, 'th');
    assert.equal(p2.regex.primary, 'th');
});

test('版本诊断：低版本 / 缺 JSR 都给出可执行 notes', () => {
    const v1 = versionVerdict({ stVersion: '1.11.0', jsrVersion: null });
    assert.equal(v1.st.ok, false);
    assert.ok(v1.notes.some(n => n.includes('低于')));
    assert.ok(v1.notes.some(n => n.includes('酒馆助手')));
    const v2 = versionVerdict({ stVersion: '1.19.1', jsrVersion: '4.13.1' });
    assert.equal(v2.st.ok, true);
    assert.equal(v2.jsr.ok, true);
    assert.equal(v2.notes.length, 0);
});

test('th.call 风险分级：删除/覆盖/安装算 dangerous，读算 read', () => {
    assert.equal(thRisk('deleteCharacter'), 'dangerous');
    assert.equal(thRisk('replaceWorldbook'), 'dangerous');
    assert.equal(thRisk('installExtension'), 'dangerous');
    assert.equal(thRisk('getCharacterNames'), 'read');
    assert.equal(thRisk('setChatMessages'), 'write');
});

test('jsonSafe：函数丢弃、循环引用可序列化、超长字符串截断', () => {
    const a = { x: 1, f() { }, s: 'a'.repeat(50) };
    a.self = a;
    const safe = jsonSafe(a, { maxString: 10 });
    assert.equal(safe.f, undefined);
    assert.equal(safe.s.endsWith('…(50 chars)'), true);
    assert.equal(typeof safe.self, 'object');
});

/* ------------------------------ 脚本树 ------------------------------ */

test('脚本归一：字段齐全、id 稳定、未知字段保留', () => {
    const s = normScript({ name: 'A', content: 'x', id: 'fixed', extra_future: 1 });
    assert.equal(s.type, 'script');
    assert.equal(s.id, 'fixed');
    assert.equal(s.enabled, false);
    assert.deepEqual(s.button, { enabled: true, buttons: [] });
    assert.deepEqual(s.export_with, { data: true, button: true });
    assert.equal(s.extra_future, 1);
});

test('upsert：更新时保留 id / 按钮 / data / info，只改显式字段', () => {
    let trees = [{ type: 'script', name: 'A', id: 'id-a', content: 'old', info: '说明', button: { enabled: true, buttons: [{ name: 'B', visible: true }] }, data: { k: 1 } }];
    const r = upsertScript(trees, { name: 'A', content: 'new' });
    assert.equal(r.created, false);
    assert.equal(r.script.id, 'id-a');
    assert.equal(r.script.content, 'new');
    assert.equal(r.script.info, '说明');
    assert.deepEqual(r.script.button.buttons, [{ name: 'B', visible: true }]);
    assert.deepEqual(r.script.data, { k: 1 });
});

test('upsert：文件夹路径自动创建，folder.enabled=true（否则脚本不执行）', () => {
    const trees = [];
    const r = upsertScript(trees, { name: 'S', content: 'x' }, { folder: '界面/状态栏' });
    assert.equal(r.created, true);
    const ui = trees.find(n => n.type === 'folder' && n.name === '界面');
    const sb = ui.scripts.find(n => n.type === 'folder' && n.name === '状态栏');
    assert.equal(ui.enabled, true);
    assert.equal(sb.enabled, true);
    assert.equal(sb.scripts[0].name, 'S');
    assert.deepEqual(r.path, ['界面', '状态栏', 'S']);
});

test('findScript：path 限定同名脚本，id 优先', () => {
    const trees = [
        { type: 'script', name: 'S', id: 'root-s' },
        { type: 'folder', name: 'F', id: 'f1', enabled: true, scripts: [{ type: 'script', name: 'S', id: 'inner-s' }] },
    ];
    assert.equal(findScript(trees, { path: 'F/S' }).script.id, 'inner-s');
    assert.equal(findScript(trees, { name: 'S' }).script.id, 'root-s');
    assert.equal(findScript(trees, { id: 'inner-s' }).script.id, 'inner-s');
    assert.equal(findScript(trees, { name: 'nope' }), null);
});

test('move / duplicate / remove：保持 id、副本换新 id', () => {
    const trees = [
        { type: 'script', name: 'S', id: 's1' },
        { type: 'folder', name: 'F', id: 'f1', enabled: true, scripts: [] },
    ];
    moveScript(trees, { id: 's1' }, 'F/子');
    const inner = trees.find(n => n.type === 'folder' && n.name === 'F').scripts.find(n => n.name === '子').scripts;
    assert.equal(inner[0].id, 's1');
    const d = duplicateScript(trees, { id: 's1' }, { name: 'S2' });
    assert.notEqual(d.script.id, 's1');
    assert.equal(d.script.name, 'S2');
    const r = removeScript(trees, { id: 's1' });
    assert.equal(r.removed.id, 's1');
    assert.equal(countTree(trees).scripts, 1);
});

test('describeTree / countTree：层级与预览', () => {
    const trees = normTrees([
        { type: 'script', name: 'A', id: 'a', content: '12345' },
        { type: 'folder', name: 'F', scripts: [{ type: 'script', name: 'B', id: 'b' }] },
    ]);
    assert.deepEqual(countTree(trees), { scripts: 2, folders: 1, total: 3 });
    const rows = describeTree(trees, { contentLimit: 3 });
    assert.equal(rows[0].kind, 'script');
    assert.equal(rows[0].preview, '123');
    assert.equal(rows[1].kind, 'folder');
    assert.equal(rows[2].depth, 1);
});

test('导入解析：单对象 / 数组 / {scripts} / 旧版 {type,value}', () => {
    assert.equal(parseScriptImport({ type: 'script', name: 'A', content: 'x' }).trees[0].name, 'A');
    assert.equal(parseScriptImport([{ name: 'B', content: 'x' }]).trees[0].name, 'B');
    assert.equal(parseScriptImport({ scripts: [{ name: 'C', content: 'x' }] }).trees[0].name, 'C');
    assert.equal(parseScriptImport({ type: 'script', value: { name: 'D', content: 'x' } }).trees[0].name, 'D');
    assert.throws(() => parseScriptImport('not json'), /不是合法 JSON/);
});

test('导出：按 ids 过滤，文件夹保留结构', () => {
    const trees = normTrees([
        { type: 'script', name: 'A', id: 'a' },
        { type: 'folder', name: 'F', scripts: [{ type: 'script', name: 'B', id: 'b' }] },
    ]);
    const out = exportScripts(trees, { ids: ['b'] });
    assert.equal(out.length, 1);
    assert.equal(out[0].type, 'folder');
    assert.equal(out[0].scripts.length, 1);
    assert.equal(out[0].scripts[0].name, 'B');
});

/* ------------------------------ 世界书 ------------------------------ */

test('世界书归一：官方 40 字段默认值（selective=true / role=0 / useProbability=true）', () => {
    const e = normalizeWbEntry({ comment: 'x', content: 'y' }, 7);
    assert.equal(e.uid, 7);
    assert.equal(e.selective, true);
    assert.equal(e.role, 0);
    assert.equal(e.useProbability, true);
    assert.equal(e.order, 100);
    assert.equal(e.depth, 4);
    assert.deepEqual(e.key, []);
    assert.deepEqual(e.triggers, []);
    assert.equal(e.characterFilterExclude, false);
});

test('position / role 名字 ↔ 数字（含 before_char / atDepth 别名）', () => {
    assert.equal(posNameToNum('at_depth'), 4);
    assert.equal(posNameToNum('before_char'), 0);
    assert.equal(posNameToNum('outlet'), 7);
    assert.equal(posNumToName(5), 'before_example_messages');
    const e = normalizeWbEntry({ position: 'at_depth', role: 'assistant' });
    assert.equal(e.position, 4);
    assert.equal(e.role, 2);
});

test('JSR WorldbookEntry 往返：strategy / recursion / effect / characterFilter 不丢', () => {
    const st = normalizeWbEntry({
        uid: 3, comment: '设定', content: '内容', key: ['k1'], keysecondary: ['k2'], selectiveLogic: 3,
        position: 4, role: 1, depth: 2, order: 50, excludeRecursion: true, preventRecursion: true, delayUntilRecursion: 2,
        sticky: 3, cooldown: 4, delay: 5, group: 'g', groupWeight: 80, caseSensitive: true, matchWholeWords: true,
        scanDepth: 6, triggers: ['t'], characterFilterExclude: true, characterFilterNames: ['A'], characterFilterTags: ['b'],
        automationId: 'auto', outletName: 'out', ignoreBudget: true, addMemo: true,
    });
    const t = toTavernEntry(st);
    assert.equal(t.name, '设定');
    assert.equal(t.strategy.keys_secondary.logic, 'and_all');
    assert.equal(t.position.type, 'at_depth');
    assert.equal(t.position.role, 'user');
    assert.equal(t.recursion.delay_until, 2);
    assert.equal(t.effect.sticky, 3);
    assert.equal(t.characterFilter.isExclude, true);
    const back = fromTavernEntry(t, 3);
    assert.equal(back.comment, '设定');
    assert.equal(back.key[0], 'k1');
    assert.equal(back.selectiveLogic, 3);
    assert.equal(back.position, 4);
    assert.equal(back.role, 1);
    assert.equal(back.sticky, 3);
    assert.equal(back.characterFilterNames[0], 'A');
    assert.equal(back.ignoreBudget, true);
});

test('JSR 绑定条目识别：uid / comment / extra 三路都能认', () => {
    assert.equal(isBindingEntry({ uid: BINDING_UID }), true);
    assert.equal(isBindingEntry({ uid: 5, comment: '酒馆助手绑定数据（勿删）' }), true);
    assert.equal(isBindingEntry({ uid: 5, extra: { tavern_helper: { scripts: [] } } }), true);
    assert.equal(isBindingEntry({ uid: 5, comment: '普通条目' }), false);
});

test('绑定条目读写：合并同 id、写回只留一条、清空则移除', () => {
    const e1 = makeBindingEntry([{ type: 'script', name: 'A', id: 'a' }], 1);
    const e2 = makeBindingEntry([{ type: 'script', name: 'A2', id: 'a' }, { type: 'script', name: 'B', id: 'b' }], 2);
    const book = { entries: { 1: { uid: 1, comment: '普通' }, 1000001: e1, 1000002: e2 } };
    const scripts = bindingScriptsFromBook(book);
    assert.deepEqual(scripts.map(s => s.name), ['A', 'B'], '同 id 去重，先出现者胜');
    const entries = applyBindingToEntries(book.entries, scripts);
    const bindings = Object.values(entries).filter(isBindingEntry);
    assert.equal(bindings.length, 1);
    assert.equal(bindings[0].uid, BINDING_UID);
    assert.equal(bindings[0].disable, true);
    assert.ok(entries[1], '普通条目保留');
    const empty = applyBindingToEntries(entries, []);
    assert.equal(Object.values(empty).filter(isBindingEntry).length, 0);
});

test('summarizeWbEntry：content 截断 + protected 标记', () => {
    const s = summarizeWbEntry({ uid: BINDING_UID, content: 'x'.repeat(500) }, { contentLimit: 10 });
    assert.equal(s.protected, true);
    assert.equal(s.content.length, 10);
    assert.equal(s.chars, 500);
});

/* ------------------------------ 正则 ------------------------------ */

test('正则归一：camelCase 字段（旧实现读 find_regex 是错的）', () => {
    const r = normalizeRegexScript({ scriptName: 'N', findRegex: '/a/g', replaceString: '$1b', placement: [2], trimStrings: ['x'] });
    assert.equal(r.scriptName, 'N');
    assert.equal(r.findRegex, '/a/g');
    assert.equal(r.replaceString, '$1b');
    assert.deepEqual(r.placement, [2]);
    assert.deepEqual(r.trimStrings, ['x']);
});

test('正则试跑：$1 捕获组 + trimStrings 去前缀', () => {
    const r = testRegexReplace({ findRegex: '/(?:前缀)(\\d+)/g', replaceString: '数字:$1', trimStrings: ['0'], text: '前缀012 前缀99' });
    assert.equal(r.ok, true);
    assert.equal(r.output, '数字:12 数字:99');
});

test('正则非法 / 空 findRegex：audit 给出 problems', () => {
    const bad = auditRegexScript({ scriptName: 'x', findRegex: '/(/g' });
    assert.equal(bad.ok, false);
    assert.ok(bad.problems.some(p => p.includes('不是合法正则')));
    const empty = auditRegexScript({ scriptName: 'y', findRegex: '' });
    assert.ok(empty.problems.some(p => p.includes('findRegex 为空')));
    assert.equal(parseFindRegex('/a/g').flags, 'g');
});

test('ST ↔ TavernRegex：source / destination 语义往返', () => {
    const t = toTavernRegex({ scriptName: 'N', findRegex: '/a/g', replaceString: 'b', placement: [1, 2], markdownOnly: true, minDepth: 1, maxDepth: 3 });
    assert.equal(t.source.user_input, true);
    assert.equal(t.source.ai_output, true);
    assert.equal(t.destination.display, true);
    assert.equal(t.destination.prompt, false);
    assert.equal(t.min_depth, 1);
    const back = fromTavernRegex(t);
    assert.deepEqual(back.placement, [1, 2]);
    assert.equal(back.markdownOnly, true);
    assert.equal(back.minDepth, 1);
    assert.equal(back.disabled, false);
});