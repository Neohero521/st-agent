/**
 * v1.54.1 截断判定回归：不能把「正常写完的长回复」误判成被切断。
 *
 * 旧算法用 estimateTokens（中文 1.3 token/字，明显高估）只看「估算 ≥ 95% 上限」，
 * 一份 6000 字的完整回复配 8192 上限就会被误判 → 自动续写 → 模型接着写一份新的，
 * 用户看到的就是「前后不搭、内容重复」。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'st-agent-trunc-'));
const extDir = path.join(tmp, 'public/scripts/extensions/third-party/st-agent');
fs.mkdirSync(extDir, { recursive: true });
fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ type: 'module' }));
fs.writeFileSync(path.join(tmp, 'public/scripts/extensions.js'), 'export function getContext() { return globalThis.__staCtx || {}; }\n');
for (const name of fs.readdirSync(repoRoot)) {
    if (name.endsWith('.js')) fs.copyFileSync(path.join(repoRoot, name), path.join(extDir, name));
}

const noop = () => { };
globalThis.window = globalThis;
globalThis.document = {
    querySelector: () => null, querySelectorAll: () => [],
    createElement: () => ({ style: {}, classList: { add: noop, remove: noop, toggle: noop }, appendChild: noop, addEventListener: noop, setAttribute: noop }),
    addEventListener: noop, body: { appendChild: noop }, head: { appendChild: noop },
};
globalThis.__staCtx = {
    extensionSettings: {}, saveSettingsDebounced: noop, saveMetadataDebounced: noop,
    eventSource: { on: noop, removeListener: noop }, eventTypes: {}, chatCompletionSettings: { prompts: [] },
    getRequestHeaders: () => ({}), chat: [], characters: [], characterId: 0,
};

const loop = await import(path.join(extDir, 'index-loop.js'));

test('写完的长回复（以句号收尾）不判截断，即使估算顶到上限', () => {
    const long = '他抬手，最终什么也没说。'.repeat(500); // 6000 字，estimateTokens 约 7800
    const r = loop.detectTruncation(long, 8192);
    assert.equal(r.truncated, false, `误判：${r.reason}`);
});

test('顶到上限且结尾悬在半句：仍判截断', () => {
    const long = '他抬手，最终什么也没说。'.repeat(499) + '他抬手，想说什么，';
    const r = loop.detectTruncation(long, 8192);
    assert.equal(r.truncated, true);
});

test('未闭合代码块是铁证', () => {
    assert.equal(loop.detectTruncation('说明\n```js\nconst a = 1;', 8192).truncated, true);
});

test('未闭合的 tool_call 是铁证', () => {
    assert.equal(loop.detectTruncation('<tool_call name="char.get">{"name":', 8192).truncated, true);
});
