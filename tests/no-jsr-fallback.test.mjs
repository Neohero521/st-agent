/**
 * 降级路径回归（v1.50.1）：**没装酒馆助手**时插件也得能用。
 *
 * 覆盖：
 *   · st.probe 如实报 jsr.installed=false，脚本通道降级为 storage
 *   · 脚本仍能从角色卡 extensions 读出、写入，并顺手打开该卡总闸
 *   · 世界书走 ST 原生 loadWorldInfo / saveWorldInfo，读写都补官方默认字段
 *   · charBy / cardOf 认「索引」——旧版把 this_chid 当 avatar，0 号卡永远解析不到
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'st-agent-nojsr-'));
const extDir = path.join(tmp, 'public/scripts/extensions/third-party/st-agent');
fs.mkdirSync(extDir, { recursive: true });
fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ type: 'module' }));
for (const name of fs.readdirSync(repoRoot)) {
    if (name.endsWith('.js')) fs.copyFileSync(path.join(repoRoot, name), path.join(extDir, name));
}

const books = { W: { entries: { 1: { uid: 1, comment: '普通', content: 'c', key: ['a'], disable: false } } } };
const ctx = {
    characters: [
        { avatar: 'A.png', name: '甲', data: { extensions: { tavern_helper: { scripts: [{ type: 'script', name: '旧脚本', content: 'x', enabled: true }] } } } },
        { avatar: 'B.png', name: '乙', data: { extensions: {} } },
    ],
    characterId: 0,
    extensionSettings: { tavern_helper: { script: { enabled: { global: false, characters: [], presets: [], worldbooks: [] }, scripts: [] } } },
    chatMetadata: {}, chat: [{ name: 'U', is_user: true, mes: 'hi', swipes: ['hi'], variables: [{}] }],
    name1: 'U', name2: '甲',
    eventSource: { on() { }, removeListener() { } }, eventTypes: {},
    getRequestHeaders: () => ({}),
    loadWorldInfo: async n => (books[n] ? JSON.parse(JSON.stringify(books[n])) : null),
    saveWorldInfo: async (n, d) => { books[n] = JSON.parse(JSON.stringify(d)); },
    saveSettingsDebounced() { }, saveMetadataDebounced() { }, reloadWorldInfoEditor() { },
    getPresetManager: () => ({ getPresetList: () => ({ preset_names: ['P'], presets: [{ extensions: {} }] }), getSelectedPresetName: () => 'P' }),
    setExtensionPrompt() { }, printMessages() { }, addOneMessage() { },
};
globalThis.__ctx = ctx;
fs.writeFileSync(path.join(tmp, 'public/scripts/extensions.js'), 'export function getContext(){ return globalThis.__ctx; }\n');
globalThis.window = globalThis;
globalThis.document = { querySelector: () => null, querySelectorAll: () => [] };
globalThis.fetch = async u => ({ ok: true, status: 200, json: async () => (String(u).includes('/version') ? { pkgVersion: '1.19.1' } : { ok: true }) });
delete globalThis.TavernHelper; // 关键：模拟没装酒馆助手

const S = await import(path.join(extDir, 'adv-lib-scripts.js'));
const W = await import(path.join(extDir, 'adv-lib-world.js'));
const C = await import(path.join(extDir, 'adv-lib-compat.js'));
const R = await import(path.join(extDir, 'adv-lib-regex.js'));

test('没装酒馆助手：probe 报缺口，脚本通道降级 storage', async () => {
    const probe = await C.probe({ wait: 0 });
    assert.equal(probe.jsr.installed, false);
    assert.equal(probe.channels.script.primary, 'storage');
    assert.equal(probe.st.pkgVersion, '1.19.1');
});

test('脚本：裸卡 extensions 也能读，写入后自动开该卡总闸', async () => {
    const list = await S.listScripts({ scope: 'character' });
    assert.equal(list.enabled, false, '总闸如实报告为未开');
    assert.equal(list.tree[0].name, '旧脚本');
    const up = await S.upsertScriptInScope({ scope: 'character', name: '新脚本', content: 'y' });
    assert.equal(up.created, true);
    assert.match(String(up.channel), /edit-attribute|merge-attributes|updateCharacterWith|storage/);
    assert.equal(ctx.characters[0].data.extensions.tavern_helper.scripts.some(s => s.name === '新脚本'), true);
    assert.equal(ctx.extensionSettings.tavern_helper.script.enabled.characters.includes('A.png'), true);
});

test('世界书：ST 原生通道读写，读侧补官方默认字段，写盘不写 null', async () => {
    const got = await W.getEntries({ name: 'W' });
    assert.equal(got.entries.length, 1);
    assert.equal(got.binding, null);
    assert.equal(got.entries[0].selective, true);
    assert.equal(got.entries[0].role, 0);
    await W.setEntry({ name: 'W', uid: 1, comment: '改过', content: 'd' });
    assert.equal(books.W.entries[1].comment, '改过');
    assert.equal(books.W.entries[1].selective, true);
    assert.equal(books.W.entries[1].role, 0);
});

test('charBy / cardOf 认索引：0 号卡不再报「找不到角色卡 0」', async () => {
    assert.equal(R.charBy(0)?.avatar, 'A.png');
    assert.equal(R.charBy(1)?.avatar, 'B.png');
    assert.equal(R.charBy('B.png')?.name, '乙');
    assert.equal(R.charBy('乙')?.avatar, 'B.png');
    assert.equal(R.charBy(undefined)?.avatar, 'A.png');
    assert.equal(R.charBy(99) ?? null, null);
    assert.equal((await S.cardOf(0))?.avatar, 'A.png');
});

test.after(() => {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
});