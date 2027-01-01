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

const row = (store, key = 'k') => JSON.parse(store.rows.get(key).text).v;
const keptValues = (store) => kept(store).map(id => JSON.parse(store.rows.get(id).text).v);
const held = (store, v) => [...store.rows.values()].some(r => JSON.parse(r.text).v === v);
const write = (files, data) => fs.writeFileSync(files.path('k'), JSON.stringify(data, null, 2));
const otherSaves = async (store, v) => {
    const { version } = await store.get('k');
    await store.put('k', JSON.stringify({ v }), version, false);
};
// A restore by a process that is killed before `changed`; `written`: after the new file was written.
const killedRestore = async ({ written = true, restored = 'restored' } = {}) => {
    const { store, files, sync } = setup();
    await save(sync, files, 'k', { v: 'one' });
    await sync.fresh('k');
    sync.replacing('k');
    if (written) write(files, { v: restored });
    return { store, files };
};
const restart = (store, files) => createCopySync({ store, files });
// The same on a server without a local copy: the store (with row "one", or empty) cannot be reached when it restores.
const killedNewServer = async ({ written = true, stored = true } = {}) => {
    const { store, files, sync } = setup();
    if (stored) await store.put('k', JSON.stringify({ v: 'one' }), null, false);
    store.down.on = true;
    assert.equal((await sync.fresh('k')).ok, false);
    sync.replacing('k');
    if (written) write(files, { v: 'restored' });
    store.down.on = false;
    return { store, files };
};
// The first call of the next process: `fresh`, or the server writing the copy at start.
const firstCalls = {
    fresh: (sync) => sync.fresh('k'),
    changed: (sync, files) => {
        write(files, { ...JSON.parse(files.read('k').text), started: true });
        return sync.changed('k');
    },
};

for (const [name, first] of Object.entries(firstCalls)) {
    for (const down of [false, true]) {
        for (const other of [false, true]) {
            test(`killed after the write, then ${name} (store down: ${down}, another save: ${other}): both texts stay`, async () => {
                const { store, files } = await killedRestore();
                if (other) await otherSaves(store, 'other');
                store.down.on = down;
                await first(restart(store, files), files);
                store.down.on = false;
                const sync = restart(store, files);
                await sync.fresh('k');
                // Another server's save stays the row; without one the restored copy is the row.
                assert.equal(row(store), other ? 'other' : 'restored');
                await save(sync, files, 'k', { v: 'later' });
                assert.ok(held(store, 'one'));
                assert.ok(held(store, 'restored'));
                assert.equal(sync.unsent('k'), false);
            });
        }
    }
    test(`killed before the write, another save, then ${name}: their data stays in the row`, async () => {
        const { store, files } = await killedRestore({ written: false });
        await otherSaves(store, 'other');
        const sync = restart(store, files);
        await first(sync, files);
        await sync.fresh('k');
        assert.equal(row(store), 'other');
        assert.equal(JSON.parse(files.read('k').text).v, 'other');
        assert.equal(sync.unsent('k'), false);
    });
}

test('a restore of the same content killed after the write leaves nothing unsent and keeps nothing', async () => {
    const { store, files } = await killedRestore({ restored: 'one' });
    const sync = restart(store, files);
    await sync.fresh('k');
    assert.equal(sync.unsent('k'), false);
    assert.deepEqual(kept(store), []);
});

// The store, with `hook(n)` run before its n-th call.
const hooked = (store, hook) => {
    let n = 0;
    const out = { ...store };
    for (const name of ['head', 'get', 'put', 'keep']) out[name] = async (...args) => { await hook(n++); return store[name](...args); };
    return out;
};

test('a recovery stopped at any store call keeps both texts, also when another server saves before the next one', async () => {
    for (const killed of [killedRestore, killedNewServer]) {
        for (const first of Object.values(firstCalls)) {
            for (let at = 0, reached = true; reached; at++) {
                const { store, files } = await killed();
                reached = false;
                // From this call on the store cannot be reached.
                await first(restart(hooked(store, (n) => { if (n >= at) { reached = true; store.down.on = true; } }), files), files);
                store.down.on = false;
                await otherSaves(store, 'other');
                const sync = restart(store, files);
                await sync.fresh('k');
                // Without a local copy before, "one" was never this server's data: the other save replaces it, and stays the row.
                if (killed === killedRestore) assert.ok(held(store, 'one'), `one, stopped at ${at}`);
                else assert.equal(row(store), 'other', `stopped at ${at}`);
                assert.ok(held(store, 'restored'), `restored, stopped at ${at}`);
                assert.equal(sync.unsent('k'), false);
            }
        }
    }
});

test('a save that comes during any await of a recovery is answered ok only once its data is stored', async () => {
    // `landed`: the recovery before this one was stopped after its put had reached the store.
    for (const [killed, landed] of [[killedRestore, false], [killedRestore, true], [killedNewServer, false], [killedNewServer, true]]) {
        for (const first of Object.values(firstCalls)) {
            for (let at = 0, reached = true; reached; at++) {
                const { store, files } = await killed();
                if (landed) {
                    const lost = { ...store, put: async (...args) => { await store.put(...args); throw new Error('no answer'); } };
                    await first(restart(lost, files), files);
                }
                reached = false;
                let late, loaded = false;
                const sync = restart(hooked(store, (n) => {
                    if (n !== at) return;
                    reached = true;
                    // Without a local copy before, "one" is another server's row: a save made on top of it (after it was loaded) replaces it.
                    loaded = killed === killedNewServer && !!files.read('k') && JSON.parse(files.read('k').text).v === 'one';
                    write(files, { v: 'late' });
                    late = sync.changed('k').then((answer) => ({ answer, stored: held(store, 'late') }));
                }), files);
                await first(sync, files);
                await sync.fresh('k');
                if (late) {
                    const { answer, stored } = await late;
                    assert.ok(!answer.ok || stored, `at ${at}`);
                    assert.ok(loaded || held(store, 'one'), `one, at ${at}`);
                    assert.ok(held(store, 'restored'), `restored, at ${at}`);
                }
            }
        }
    }
});

for (const [name, first] of Object.entries(firstCalls)) {
    for (const down of [false, true]) {
        test(`no local copy, killed after the write, then ${name} (store down: ${down}): the restored text stays`, async () => {
            const { store, files } = await killedNewServer();
            store.down.on = down;
            await first(restart(store, files), files);
            store.down.on = false;
            const sync = restart(store, files);
            await sync.fresh('k');
            // This server never had the row, so the row stays.
            assert.equal(row(store), 'one');
            assert.equal(JSON.parse(files.read('k').text).v, 'one');
            assert.ok(held(store, 'restored'));
            assert.equal(sync.unsent('k'), false);
        });
    }
    test(`no local copy and no row, killed after the write, then ${name}: the restored text becomes the row`, async () => {
        const { store, files } = await killedNewServer({ stored: false });
        const sync = restart(store, files);
        await first(sync, files);
        await sync.fresh('k');
        assert.equal(row(store), 'restored');
        assert.equal(sync.unsent('k'), false);
    });
}

test('no local copy, killed before the write, then fresh: the row is loaded and a later save keeps no copy', async () => {
    const { store, files } = await killedNewServer({ written: false });
    const sync = restart(store, files);
    await sync.fresh('k');
    assert.equal(JSON.parse(files.read('k').text).v, 'one');
    assert.equal(sync.unsent('k'), false);
    await save(sync, files, 'k', { v: 'later' });
    assert.equal(row(store), 'later');
    assert.deepEqual(kept(store), []);
});

test('no local copy, killed before the write, then the server writes at start: that text does not replace the row', async () => {
    const { store, files } = await killedNewServer({ written: false });
    const sync = restart(store, files);
    write(files, { v: 'start' });
    await sync.changed('k');
    await sync.fresh('k');
    assert.equal(row(store), 'one');
    assert.equal(JSON.parse(files.read('k').text).v, 'one');
    assert.equal(sync.unsent('k'), false);
});

test('a restore on a server without a local copy that is not interrupted keeps the row it replaces', async () => {
    const { store, files, sync } = setup();
    await store.put('k', JSON.stringify({ v: 'one' }), null, false);
    store.down.on = true;
    assert.equal((await restore(sync, files, 'k', { v: 'restored' })).ok, false);
    store.down.on = false;
    await sync.fresh('k');
    assert.equal(row(store), 'restored');
    assert.deepEqual(keptValues(store), ['one']);
    assert.equal(sync.unsent('k'), false);
});

test('a failed restore does not make the save that waits with it a whole replacement', async () => {
    const { store, files, sync } = setup();
    await save(sync, files, 'k', { v: 'one' });
    const failed = (async () => {
        await sync.fresh('k');
        sync.replacing('k');
        throw new Error('write failed');
    })();
    const saved = (async () => {
        await sync.fresh('k');
        await otherSaves(store, 'other');
        write(files, { v: 'normal' });
        return sync.changed('k', { whole: false });
    })();
    await assert.rejects(failed);
    assert.deepEqual(await saved, { ok: false, reason: 'conflict' });
    assert.equal(row(store), 'other');
    assert.deepEqual(keptValues(store), []);
    assert.equal(sync.unsent('k'), false);
});
