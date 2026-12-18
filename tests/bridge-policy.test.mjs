import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = createRequire(import.meta.url);
const bridge = require('../st-agent-bridge/tools.js');

test('bridge denyGlobs matches basename and nested protected files', () => {
    assert.equal(bridge.isDenied(path.join(bridge.ST_ROOT, '.env')), true);
    assert.equal(bridge.isDenied(path.join(bridge.ST_ROOT, 'data', 'default-user', 'secrets.json')), true);
    assert.equal(bridge.isDenied(path.join(bridge.ST_ROOT, '.git', 'config')), true);
    assert.equal(bridge.isDenied(path.join(bridge.ST_ROOT, 'README.md')), false);
});

test('bridge path resolver rejects traversal outside configured roots', () => {
    assert.throws(() => bridge.resolvePath('../../../../etc/passwd'), /路径越界/);
});

test('denyCheck is the shared gate used by copy/move/delete/search handlers', () => {
    assert.throws(() => bridge.denyCheck(path.join(bridge.ST_ROOT, '.env')), /受保护/);
});
