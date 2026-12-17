/**
 * 三卡真实回归（陈天爱 / 太虚纪 / 凌昭）。
 * 这些卡 JSON 体积大且属于用户附件，不入库；本地/CI 设 ST_CARD_DIR 指向附件目录后运行：
 *   ST_CARD_DIR=/path/to/attachments node --test tests/regression-three-cards.test.mjs
 * 未设置时本文件整体 skip，保证 `npm test` 在干净环境可过。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { auditCardPack } from '../adv-lib-card-audit.js';

const dir = process.env.ST_CARD_DIR || '';
const cards = ['陈天爱 (1).json', '太虚纪.json', '凌昭.json'];

test('三卡真实审计不抛异常并返回结构', { skip: !dir }, () => {
  for (const f of cards) {
    const fp = path.join(dir, f);
    if (!fs.existsSync(fp)) {
      console.log('skip missing fixture:', f);
      continue;
    }
    const pack = JSON.parse(fs.readFileSync(fp, 'utf8'));
    const r = auditCardPack(pack, { scopedAllowed: true });
    assert.ok(r && typeof r.ok === 'boolean', `${f} 应返回审计结果`);
    assert.ok(Array.isArray(r.problems) && Array.isArray(r.notes), `${f} 应含 problems/notes 数组`);
    console.log(`[regression] ${f}: ok=${r.ok} problems=${r.problems.length} notes=${r.notes.length}`);
  }
});
