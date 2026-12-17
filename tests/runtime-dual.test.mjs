/**
 * v1.50 运行时回归：在 Node 里用「假酒馆 + 假酒馆助手」把真实模块跑起来。
 *
 * 做法：把仓库根目录的 .js 全部拷进
 *   <tmp>/public/scripts/extensions/third-party/st-agent/
 * 并在 <tmp>/public/scripts/extensions.js 放一个 getContext() 的 mock ——
 * 这样模块里的 `../../../extensions.js` 能原样解析，测的是真正会被酒馆加载的那份代码。
 *
 * 覆盖：脚本四个作用域（global / character / preset / worldbook）读写、
 * 作用域总闸、世界书绑定条目保护、楼层批量改删、正则真实引擎试跑、st.probe 端到端。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'st-agent-rt-'));
const extDir = path.join(tmp, 'public/scripts/extensions/third-party/st-agent');
fs.mkdirSync(extDir, { recursive: true });
fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ type: 'module' }));
for (const name of fs.readdirSync(repoRoot)) {
    if (name.endsWith('.js')) fs.copyFileSync(path.join(repoRoot, name), path.join(extDir, name));
}

const clone = v => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

const books = {};
const scriptStores = { global: [], character: [], preset: [] };
const presets = { P1: { extensions: { tavern_helper: { scripts: [], variables: {} } } }, P2: { extensions: {} } };

const ctx = {
    characters: [
        { avatar: 'A.png', name: 'A', data: { extensions: { tavern_helper: { scripts: [], variables: {} }, regex_scripts: [] } }, json_data: JSON.stringify({ data: { extensions: {} } }) },
        { avatar: 'B.png', name: 'B', data: { extensions: {} } },
    ],
    characterId: 0,
    extensionSettings: {
        tavern_helper: { script: { enabled: { global: true, presets: [], characters: [], worldbooks: [] }, scripts: [] } },
        variables: { global: {} },
        regex: [{ id: 'g1', scriptName: '全局正则', findRegex: '/foo/g', replaceString: 'bar', placement: [2], disabled: false }],
        character_allowed_regex: [],
    },
    chatMetadata: { variables: {} },
    chat: [
        { name: 'User', is_user: true, mes: 'hi', swipes: ['hi'], variables: [{}], swipe_info: [{}] },
        { name: 'A', mes: 'hello', swipes: ['hello'], variables: [{}], swipe_info: [{}] },
    ],
    name1: 'User',
    name2: 'A',
    chatId: 'c1',
    eventSource: { on() { }, removeListener() { } },
    eventTypes: { APP_READY: 'app_ready' },
    getRequestHeaders: () => ({ 'X-CSRF-Token': 't' }),
    loadWorldInfo: async name => clone(books[name]) || null,
    saveWorldInfo: async (name, data) => { books[name] = clone(data); },
    saveSettingsDebounced() { },
    saveMetadataDebounced() { },
    reloadWorldInfoEditor() { },
    getPresetManager: () => ({
        getPresetList: () => ({ preset_names: Object.keys(presets), presets: Object.values(presets) }),
        getSelectedPresetName: () => 'P1',
        selectPreset: async () => { },
        updateList() { },
    }),
    getOneCharacter: async () => ({}),
    setExtensionPrompt() { },
    chatCompletionSettings: presets.P1,
    powerUserSettings: {},
    deleteMessage: async () => { },
    printMessages() { },
    addOneMessage() { },
};

globalThis.window = globalThis;
globalThis.document = { querySelector: () => null, querySelectorAll: () => [] };
globalThis.getContextMock = () => ctx;
fs.writeFileSync(path.join(tmp, 'public/scripts/extensions.js'), 'export function getContext(){ return globalThis.getContextMock(); }\n');

globalThis.fetch = async (url) => {
    if (String(url).includes('/version')) return { ok: true, status: 200, json: async () => ({ pkgVersion: '1.19.1', gitRevision: 'abc123456789', agent: 'st-agent' }) };
    return { ok: true, status: 200, json: async () => ({ ok: true }), text: async () => '' };
};

let thEngineCalls = 0;
globalThis.TavernHelper = {
    getTavernHelperVersion: () => '4.13.1',
    getTavernVersion: () => '1.19.1',
    getScriptTrees: ({ type }) => clone(scriptStores[type] || []),
    replaceScriptTrees: (trees, { type }) => { scriptStores[type] = clone(trees); },
    updateScriptTreesWith: async (updater, { type }) => { scriptStores[type] = clone(await updater(scriptStores[type] || [])); },
    getAllEnabledScriptButtons: () => [],
    updatePresetWith: async (name, updater) => { presets[name] = await updater(clone(presets[name])); },
    getPreset: name => clone(presets[name]),
    getChatMessages: (range, { role = 'all' } = {}) => {
        const [s, e] = String(range).split('-').map(Number);
        return ctx.chat.slice(s, e + 1).map((m, k) => ({ message_id: s + k, name: m.name, role: m.is_user ? 'user' : 'assistant', is_hidden: !!m.is_system, message: m.mes, data: m.variables?.[0] || {}, extra: {}, swipe_id: 0, swipes: m.swipes || [m.mes] })).filter(m => role === 'all' || m.role === role);
    },
    setChatMessages: async (list) => {
        for (const item of list) {
            const m = ctx.chat[item.message_id];
            if (!m) continue;
            if (item.message !== undefined) { m.mes = item.message; if (Array.isArray(m.swipes)) m.swipes[0] = item.message; }
            if (item.name !== undefined) m.name = item.name;
            if (item.is_hidden !== undefined) m.is_system = item.is_hidden;
            if (item.data !== undefined) m.variables[0] = item.data;
        }
    },
    createChatMessages: async (list, { insert_at = 'end' } = {}) => {
        const at = insert_at === 'end' ? ctx.chat.length : Number(insert_at);
        for (const item of list) ctx.chat.splice(at, 0, { name: item.name || 'A', is_user: item.role === 'user', mes: item.message, swipes: [item.message], variables: [item.data || {}], swipe_info: [{}] });
    },
    deleteChatMessages: async (ids) => {
        for (const id of [...ids].sort((a, b) => b - a)) ctx.chat.splice(id, 1);
    },
    updateVariablesWith: async (updater, { type, message_id }) => {
        if (type === 'message') {
            const m = ctx.chat[message_id === -1 ? ctx.chat.length - 1 : message_id];
            m.variables = [await updater(m.variables?.[0] || {})];
            return m.variables[0];
        }
        const target = type === 'global' ? ctx.extensionSettings.variables.global : (ctx.chatMetadata.variables || (ctx.chatMetadata.variables = {}));
        Object.assign(target, await updater(clone(target)));
        return target;
    },
    formatAsTavernRegexedString: (text, source, dest) => { thEngineCalls += 1; return String(text).replace(/foo/g, 'bar'); },
    getWorldbook: async name => Object.values(books[name]?.entries || {}),
    getWorldbookNames: () => Object.keys(books),
    replaceWorldbook: async () => { },
    updateWorldbookWith: async () => [],
    createWorldbook: async () => true,
    createOrReplaceWorldbook: async () => true,
    deleteWorldbook: async () => { },
    createWorldbookEntries: async () => ({ worldbook: [], new_entries: [] }),
    deleteWorldbookEntries: async () => ({ worldbook: [], deleted_entries: [] }),
    getGlobalWorldbookNames: () => [],
    rebindGlobalWorldbooks: async () => { },
    getCharWorldbookNames: () => ({ primary: null, additional: [] }),
    rebindCharWorldbooks: async () => { },
    getChatWorldbookName: () => null,
    rebindChatWorldbook: async () => { },
    getOrCreateChatWorldbook: async () => '',
};

const lib = await import(path.join(extDir, 'adv-lib-scripts.js'));
const world = await import(path.join(extDir, 'adv-lib-world.js'));
const core = await import(path.join(extDir, 'adv-lib-core.js'));
const ext = await import(path.join(extDir, 'adv-lib-ext.js'));
const tools = await import(path.join(extDir, 'adv-tools-v23.js'));
const compat = await import(path.join(extDir, 'adv-lib-compat.js'));

const tool = name => tools.TOOLS.find(t => t.name === name);

test('探针：识别两端版本 + 通道计划（script 主通道 = th）', async () => {
    const p = await compat.probe();
    assert.equal(p.st.pkgVersion, '1.19.1');
    assert.equal(p.jsr.version, '4.13.1');
    assert.equal(p.channels.script.primary, 'th');
    assert.equal(p.channels.worldbook.primary, 'th');
    const r = await tool('st.probe').run({ wait: 0 });
    assert.equal(r.ok, true);
    assert.equal(r.st.version, '1.19.1');
    assert.equal(r.jsr.version, '4.13.1');
    assert.equal(typeof r.channels.chat_message.primary, 'string');
});

test('global 脚本：新建默认打开总闸，更新保留 id/button/data', async () => {
    const created = await lib.upsertScriptInScope({ scope: 'global', name: 'S1', content: 'console.log(1)', buttons: [{ name: 'btn', visible: true }], data: { n: 1 } });
    assert.equal(created.created, true);
    assert.equal(ctx.extensionSettings.tavern_helper.script.enabled.global, true);
    const updated = await lib.upsertScriptInScope({ scope: 'global', name: 'S1', content: 'console.log(2)' });
    assert.equal(updated.id, created.id);
    const list = await lib.listScripts({ scope: 'global' });
    const row = list.tree.find(x => x.name === 'S1');
    assert.deepEqual(row.buttons, ['btn']);
    const got = await lib.getScript({ scope: 'global', name: 'S1' });
    assert.equal(got.script.content, 'console.log(2)');
    assert.deepEqual(got.script.data, { n: 1 });
});

test('character 脚本：写非当前卡 → 走卡通道 + 自动把该卡加入总闸', async () => {
    const r = await lib.upsertScriptInScope({ scope: 'character', character: 'B.png', name: 'CB', content: 'x' });
    assert.equal(r.created, true);
    assert.deepEqual(ctx.characters[1].data.extensions.tavern_helper.scripts.map(s => s.name), ['CB']);
    assert.ok(ctx.extensionSettings.tavern_helper.script.enabled.characters.includes('B.png'));
    const back = await lib.readScripts({ scope: 'character', character: 'B.png' });
    assert.equal(back[0].name, 'CB');
});

test('preset 脚本：当前预设走 TH store，命名预设走 updatePresetWith，总闸同步', async () => {
    const cur = await lib.upsertScriptInScope({ scope: 'preset', preset: 'in_use', name: 'PS', content: 'p' });
    assert.equal(cur.channel, 'tavern_helper');
    assert.equal(scriptStores.preset[0].name, 'PS');
    assert.ok(ctx.extensionSettings.tavern_helper.script.enabled.presets.includes('P1'));
    const named = await lib.upsertScriptInScope({ scope: 'preset', preset: 'P2', name: 'P2S', content: 'q' });
    assert.equal(named.channel, 'tavern_helper');
    assert.equal(presets.P2.extensions.tavern_helper.scripts[0].name, 'P2S');
    assert.ok(ctx.extensionSettings.tavern_helper.script.enabled.presets.includes('P2'));
});

test('worldbook 脚本：读写绑定条目，普通条目不受影响，删条目拒绝碰绑定', async () => {
    books.W = { name: 'W', entries: { 1: { uid: 1, comment: '普通', content: 'c' } } };
    const r = await lib.upsertScriptInScope({ scope: 'worldbook', worldbook: 'W', name: 'WS', content: 'w' });
    assert.equal(r.channel, 'worldbook_binding');
    const entries = Object.values(books.W.entries);
    assert.equal(entries.filter(e => e.extra?.tavern_helper).length, 1);
    assert.ok(entries.find(e => e.comment === '普通'));
    const read = await lib.readScripts({ scope: 'worldbook', worldbook: 'W' });
    assert.equal(read[0].name, 'WS');
    await assert.rejects(() => world.deleteEntry({ name: 'W', uid: 1000001 }), /脚本绑定条目/);
    assert.equal(Object.values(books.W.entries).filter(e => e.extra?.tavern_helper).length, 1);
});

test('世界书条目：40 字段补齐、默认不列绑定条目、批量追加不覆盖绑定', async () => {
    const created = await world.createWorldbook('W2', [{ comment: 'a', content: 'x', keys: ['k'] }]);
    assert.equal(created.ok, true);
    const e = (await world.getEntries({ name: 'W2' })).entries[0];
    assert.equal(e.selective, true);
    assert.equal(e.role, 0);
    assert.equal(e.position_name, 'before_character_definition');
    assert.equal(e.protected, false);
    // 塞一条绑定后再追加，绑定必须还在
    books.W2.entries[1000001] = { uid: 1000001, comment: '酒馆助手绑定数据（勿删）', extra: { tavern_helper: { scripts: [{ type: 'script', name: 'keep', id: 'k' }] } } };
    await world.createWorldbookEntries('W2', [{ comment: 'b', content: 'y' }]);
    assert.ok(Object.values(books.W2.entries).some(x => x.extra?.tavern_helper), '绑定条目被覆盖了');
    const listed = await world.getEntries({ name: 'W2' });
    assert.equal(listed.count, 2);
    assert.equal(listed.binding.scripts, 1);
});

test('楼层：批量改 / 新建 / 删除都走 JSR（swipe 同步）', async () => {
    const r = await core.setMessages({ items: [{ id: 1, message: 'edited' }] });
    assert.equal(r.channel, 'tavern_helper');
    assert.equal(ctx.chat[1].mes, 'edited');
    assert.equal(ctx.chat[1].swipes[0], 'edited');
    const c = await core.createMessage({ role: 'system', text: 'narr', at: 'end' });
    assert.equal(c.channel, 'tavern_helper');
    assert.equal(ctx.chat.length, 3);
    const del = await core.deleteMessages({ ids: [2] });
    assert.equal(del.channel, 'tavern_helper');
    assert.equal(ctx.chat.length, 2);
});

test('变量：var.patch 深路径合并走 updateVariablesWith', async () => {
    const r = await tool('var.patch').run({ scope: 'global', path: 'stat_data.好感', value: '42' });
    assert.equal(r.channel, 'tavern_helper');
    assert.equal(ctx.extensionSettings.variables.global.stat_data['好感'], 42);
    const r2 = await tool('var.patch').run({ scope: 'message', id: 0, path: 'hp', value: '3' });
    assert.equal(r2.channel, 'tavern_helper');
    assert.equal(ctx.chat[0].variables[0].hp, 3);
});

test('正则：三作用域合并 + 真实引擎试跑（命中 formatAsTavernRegexedString）', async () => {
    ctx.characters[0].data.extensions.regex_scripts = [{ id: 'c1', scriptName: '卡正则', findRegex: '/x/g', replaceString: 'y', placement: [2] }];
    presets.P1.extensions.regex_scripts = [{ id: 'p1', scriptName: '预设正则', findRegex: '/z/g', replaceString: 'w', placement: [2] }];
    const all = ext.allRegexes();
    assert.deepEqual(all.map(r => r.scope).sort(), ['character', 'global', 'preset']);
    const before = thEngineCalls;
    const r = await ext.testRegex({ id: 'g1', text: 'foo' });
    assert.equal(r.engine, 'tavern_helper');
    assert.equal(r.output, 'bar');
    assert.equal(thEngineCalls, before + 1);
    assert.equal(ext.setRegexEnabled({ id: 'g1', enabled: false }).enabled, false);
});

test('th.call：读函数放行，危险函数必须 confirm，参数非法给出明确错误', async () => {
    const read = await tool('th.call').run({ fn: 'getTavernHelperVersion', args: '[]' });
    assert.equal(read.ok, true);
    const blocked = await tool('th.call').run({ fn: 'replaceScriptTrees', args: '[[], {"type":"global"}]' });
    assert.equal(blocked.blocked, true);
    await assert.rejects(() => tool('th.call').run({ fn: 'getTavernHelperVersion', args: '{bad}' }), /不是合法 JSON/);
});

test('script.move / export / import：跨作用域搬迁 + 往返', async () => {
    await lib.upsertScriptInScope({ scope: 'global', name: 'MV', content: 'mv' });
    const moved = await lib.moveScriptInScope({ from: { scope: 'global' }, to: { scope: 'character', character: 'A.png' }, name: 'MV', folder: '工具' });
    assert.equal(moved.ok, true);
    assert.equal(scriptStores.global.some(s => s.name === 'MV'), false);
    const inCard = await lib.readScripts({ scope: 'character', character: 'A.png' });
    const folder = inCard.find(n => n.type === 'folder' && n.name === '工具');
    assert.equal(folder.scripts[0].name, 'MV');
    const exp = await tool('script.export').run({ scope: 'character', character: 'A.png' });
    assert.ok(exp.json.includes('MV'));
    const imp = await tool('script.import').run({ json: JSON.stringify([{ type: 'script', name: 'IMP', content: 'i' }]), scope: 'global' });
    assert.equal(imp.ok, true);
    const g = await lib.readScripts({ scope: 'global' });
    assert.ok(g.some(s => s.name === 'IMP'));
});

test('世界书导出 / 导入：保留绑定条目', async () => {
    books.W3 = { name: 'W3', entries: { 1: { uid: 1, comment: 'n', content: 'c' }, 1000001: { uid: 1000001, comment: '酒馆助手绑定数据（勿删）', extra: { tavern_helper: { scripts: [{ type: 'script', name: 's', id: 's' }] } } } } };
    const exp = await tool('world.export').run({ name: 'W3' });
    assert.equal(exp.binding.scripts, 1);
    const imp = await tool('world.import').run({ name: 'W3', json: JSON.stringify(exp.json ? JSON.parse(exp.json).entries : []), mode: 'replace' });
    assert.equal(imp.ok, true);
    assert.ok(Object.values(books.W3.entries).some(e => e.extra?.tavern_helper), '导入后绑定条目丢失');
});

test.after(() => {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
});