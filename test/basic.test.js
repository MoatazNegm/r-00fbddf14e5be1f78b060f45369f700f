import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCopySync } from '../src/copySync.js';
import { createStore } from '../stubs/store.js';
import { createFiles } from '../stubs/files.js';
import { save, restore } from '../stubs/caller.js';

const setup = () => {
    const store = createStore(), files = createFiles(fs.mkdtempSync(path.join(os.tmpdir(), 'copy-')));
    return { store, files, sync: createCopySync({ store, files }) };
};
const kept = (store) => [...store.rows.keys()].filter(k => k.startsWith('kept.'));

test('a normal save reaches the store and keeps no copy', async () => {
    const { store, files, sync } = setup();
    await save(sync, files, 'k', { v: 'one' });
    await save(sync, files, 'k', { v: 'two' });
    assert.equal(JSON.parse(store.rows.get('k').text).v, 'two');
    assert.deepEqual(kept(store), []);
});

test('a restore keeps the copy it replaces', async () => {
    const { store, files, sync } = setup();
    await save(sync, files, 'k', { v: 'one' });
    await restore(sync, files, 'k', { v: 'restored' });
    assert.equal(JSON.parse(store.rows.get('k').text).v, 'restored');
    assert.equal(JSON.parse(store.rows.get(kept(store)[0]).text).v, 'one');
});
