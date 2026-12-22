import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('crawler db uses WAL with synchronous NORMAL', async () => {
  process.env.CRAWLER_DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'crawler-pragma-'));
  const store = await import('../src/store.js');
  const journal = (store.db.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode;
  const sync = (store.db.prepare('PRAGMA synchronous').get() as { synchronous: number }).synchronous;
  assert.equal(journal, 'wal');
  assert.equal(sync, 1);
});
