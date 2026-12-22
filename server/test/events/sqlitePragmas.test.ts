import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { db as eventsDb } from '../../src/events/db.js';
import { createDb } from '../../src/db.js';

test('events db uses WAL with synchronous NORMAL', () => {
  const journal = (eventsDb.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode;
  const sync = (eventsDb.prepare('PRAGMA synchronous').get() as { synchronous: number }).synchronous;
  assert.equal(journal, 'wal');
  assert.equal(sync, 1);
});

test('file db uses WAL with synchronous NORMAL; memory db stays unchanged', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'photoscout-pragma-'));
  try {
    const fileDb = createDb(path.join(dir, 'test.db'));
    assert.equal((fileDb.handle.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode, 'wal');
    assert.equal((fileDb.handle.prepare('PRAGMA synchronous').get() as { synchronous: number }).synchronous, 1);
    fileDb.handle.close();

    const memoryDb = createDb(':memory:');
    assert.equal((memoryDb.handle.prepare('PRAGMA journal_mode').get() as { journal_mode: string }).journal_mode, 'memory');
    assert.equal((memoryDb.handle.prepare('PRAGMA synchronous').get() as { synchronous: number }).synchronous, 2);
    memoryDb.handle.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
