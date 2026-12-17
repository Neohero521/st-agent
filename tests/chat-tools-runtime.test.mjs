/**
 * 聊天内工具注册的运行时回归（v1.50.1）
 *
 * 把仓库真实的 .js 拷进临时扩展目录，配 mock extensions.js（getContext 带 ToolManager），
 * 直接跑 index-tools.js —— 验证的是酒馆里真正会执行的那份代码：
 *   · 默认关：旧版 stagent_* 注册被清、别人的工具不动、不注册总入口
 *   · 开启后：只多出 1 个总入口，参数只有 tool
 *   · shouldRegister 跟随开关（关掉立刻为假，不需要刷新页面）
 *   · 插件总开关关掉时也不挂
 *   · 非法 args 返回明确错误而不是抛异常
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'st-agent-ct-'));
const extDir = path.join(tmp, 'public/scripts/extensions/third-party/st-agent');
fs.mkdirSync(extDir, { recursive: true });
fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ type: 'module' }));
for (const name of fs.readdirSync(repoRoot)) {
    if (name.endsWith('.js')) fs.copyFileSync(path.join(repoRoot, name), path.join(extDir, name));
}

const registry = new Map();
const ctx = {
    ToolManager: { get tools() { return [...registry.values()].map(t => ({ name: t.name })); } },
    registerFunctionTool(def) { registry.set(def.name, def); },
    unregisterFunctionTool(name) { registry.delete(name); },
    extensionPrompts: { 'st-agent': { value: 'x' }, other: { value: 'y' } },
    characters: [], characterId: 0, extensionSettings: {}, chat: [],
    eventSource: { on() { }, removeListener() { } }, eventTypes: {},
    getRequestHeaders: () => ({}),
};
globalThis.__ctx = ctx;
fs.writeFileSync(path.join(tmp, 'public/scripts/extensions.js'), 'export function getContext(){ return globalThis.__ctx; }\n');
globalThis.window = globalThis;
globalThis.document = { querySelector: () => null, querySelectorAll: () => [] };
globalThis.localStorage = { getItem: () => null, setItem() { }, removeItem() { } };
globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({}) });

const state = await import(path.join(extDir, 'index-state.js'));
const tools = await import(path.join(extDir, 'index-tools.js'));

// quietMode 默认是开的（v1.55 完全隔离）。这些用例测的是「开关本身」，所以显式关掉隔离；
// 「隔离是否压住开关」由 tests/isolation.test.mjs 覆盖。
const setFlags = (enabled, registerChatTools, quietMode = false) => state.setSettings({ ...state.settings, enabled, registerChatTools, quietMode });

test('默认关：清掉旧版 stagent_* 注册，不碰别人的工具，不注册总入口', () => {
    registry.set('stagent_char_list', { name: 'stagent_char_list' });
    registry.set('weather', { name: 'weather' });
    setFlags(true, false);
    const r = tools.syncChatTools();
    assert.equal(registry.has('stagent_char_list'), false);
    assert.equal(registry.has('weather'), true);
    assert.equal(registry.has('stagent'), false);
    assert.equal(r.registered, 0);
});

test('启动清理只动自己的注入槽', () => {
    const cleared = tools.clearStaleInjectPrompts();
    assert.deepEqual(cleared.cleared, ['st-agent']);
    assert.equal('st-agent' in ctx.extensionPrompts, false);
    assert.equal('other' in ctx.extensionPrompts, true);
});

test('开启后只注册 1 个总入口，参数只有 tool', () => {
    setFlags(true, true);
    const r = tools.syncChatTools();
    assert.equal(r.registered, 1);
    const def = registry.get('stagent');
    assert.ok(def);
    assert.deepEqual(def.parameters.required, ['tool']);
    assert.equal(Object.keys(def.parameters.properties).sort().join(), 'args,tool');
    assert.equal(registry.size, 2, '除总入口外只剩别人注册的 weather');
});

test('shouldRegister 跟随开关，关掉当场失效', () => {
    const def = registry.get('stagent');
    assert.equal(def.shouldRegister(), true);
    setFlags(true, false);
    assert.equal(def.shouldRegister(), false);
    setFlags(false, true);
    assert.equal(def.shouldRegister(), false);
});

test('非法 args 返回明确错误，不抛异常', async () => {
    const def = registry.get('stagent');
    const out = await def.action({ tool: 'char.list', args: '{bad}' });
    assert.equal(String(out).startsWith('错误：args 不是合法 JSON'), true);
});

test.after(() => {
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
});