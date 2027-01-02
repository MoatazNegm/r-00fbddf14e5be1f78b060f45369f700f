// A restore that the process does not survive: nothing from before it and nothing it wrote may be lost.
// Records are lists of the saves they contain, so a save "on top" of another still holds it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCopySync } from '../src/copySync.js';
import { createStore } from '../stubs/store.js';
import { createFiles } from '../stubs/files.js';
import { restore } from '../stubs/caller.js';

const K = 'k';
const newDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'copy-'));

// One process on the disk `dir`. After `steps` changing steps (disk writes and store calls) it is dead: nothing more happens.
const boot = (store, dir, steps = Infinity) => {
    const disk = createFiles(dir);
    const p = { dead: false, left: steps };
    let die;
    p.gone = new Promise((resolve) => (die = resolve));
    p.kill = () => { p.dead = true; die(); };
    const alive = () => { if (p.dead) throw new Error('killed'); };
    const step = () => { alive(); if (p.left-- <= 0) { p.kill(); alive(); } };
    const stepped = (f) => (...args) => { step(); return f(...args); };
    p.files = {
        ...disk,
        path: (key) => { alive(); return disk.path(key); },
        write: stepped(disk.write), setNote: stepped(disk.setNote), aside: stepped(disk.aside), asideDone: stepped(disk.asideDone),
    };
    const call = (name) => async (...args) => { step(); return store[name](...args); };
    p.sync = createCopySync({ store: { head: call('head'), get: call('get'), put: call('put'), keep: call('keep') }, files: p.files });
    // Runs until it is done or the process is gone.
    p.run = (work) => Promise.race([work().catch((e) => { if (!p.dead) throw e; }), p.gone]);
    return p;
};

const write = (p, data) => {
    const f = p.files.path(K);
    fs.writeFileSync(f + '.tmp', JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(f + '.tmp', f);
};
const local = (p) => { const c = p.files.read(K); return c ? JSON.parse(c.text) : { log: [] }; };
const saveId = async (p, id) => {
    await p.sync.fresh(K);
    write(p, { log: [...local(p).log, id] });
    return p.sync.changed(K, { whole: false });
};
const rowTexts = (store) => [...store.rows.values()].map((r) => r.text);
const has = (store, ...logs) => logs.forEach((log) => assert.ok(rowTexts(store).includes(JSON.stringify({ log })), `no row holds ${log}: ${rowTexts(store)}`));
const holds = (store, id) => rowTexts(store).some((t) => JSON.parse(t).log.includes(id));
const row = (store) => JSON.parse(store.rows.get(K).text).log;
const keptRows = (store) => [...store.rows.keys()].filter((k) => k.startsWith('kept.'));
const snapshot = (store) => JSON.stringify([...store.rows]);

// A server with `one` saved, then a restore to `two` that is killed between the write and `changed`.
const cutRestore = async ({ unsent = false } = {}) => {
    const store = createStore(), dir = newDir();
    const p = boot(store, dir);
    await saveId(p, 'one');
    if (unsent) {
        store.down.on = true;
        await saveId(p, 'unsent');
    }
    await p.sync.fresh(K);
    p.sync.replacing(K);
    write(p, { log: ['two'] });
    p.kill();
    store.down.on = false;
    return { store, dir, before: unsent ? ['one', 'unsent'] : ['one'] };
};

// What must hold after any restart: a further restart changes no row.
const restartAddsNothing = async (store, dir) => {
    await boot(store, dir).sync.fresh(K);
    const rows = snapshot(store);
    const p = boot(store, dir);
    await p.sync.fresh(K);
    assert.equal(snapshot(store), rows);
    assert.equal(p.sync.unsent(K), false);
};

for (const unsent of [false, true]) {
    const of = unsent ? ' (with a save the store did not have yet)' : '';

    test(`killed before changed, first call fresh: both copies are in the store${of}`, async () => {
        const { store, dir, before } = await cutRestore({ unsent });
        const p = boot(store, dir);
        assert.equal(p.sync.unsent(K), true);
        assert.deepEqual(await p.sync.fresh(K), { ok: true });
        has(store, before, ['two']);
        await saveId(p, 'three');
        assert.deepEqual(row(store), ['two', 'three']);
        has(store, before);
        await restartAddsNothing(store, dir);
    });

    test(`killed before changed, first call changed (a write at start): both are in the store${of}`, async () => {
        const { store, dir, before } = await cutRestore({ unsent });
        const p = boot(store, dir);
        write(p, { log: [...local(p).log, 'start'] });
        assert.deepEqual(await p.sync.changed(K), { ok: true });
        has(store, before, ['two', 'start']);
        await restartAddsNothing(store, dir);
    });

    for (const first of ['fresh', 'changed']) {
        test(`killed before changed, store away after the restart, first call ${first}${of}`, async () => {
            const { store, dir, before } = await cutRestore({ unsent });
            store.down.on = true;
            const p = boot(store, dir);
            const r = first === 'fresh' ? await p.sync.fresh(K) : await p.sync.changed(K);
            assert.equal(r.ok, false);
            assert.equal((await saveId(p, 'three')).ok, false);
            assert.equal(p.sync.unsent(K), true);
            const q = boot(store, dir); // killed again while the store is still away
            assert.equal((await q.sync.fresh(K)).ok, false);
            store.down.on = false;
            assert.deepEqual(await q.sync.fresh(K), { ok: true });
            has(store, before, ['two', 'three']);
            await restartAddsNothing(store, dir);
        });
    }
}

test('the usual interrupted restore keeps the replaced copy, and no later save adds rows', async () => {
    const { store, dir } = await cutRestore();
    const p = boot(store, dir);
    await p.sync.fresh(K);
    const count = store.rows.size;
    await saveId(p, 'three');
    await saveId(p, 'four');
    assert.equal(store.rows.size, count);
});

test('a restore that is not interrupted keeps one copy, also with a second one right after', async () => {
    const store = createStore(), p = boot(store, newDir());
    await saveId(p, 'one');
    await restore(p.sync, p.files, K, { log: ['two'] });
    assert.equal(keptRows(store).length, 1);
    await restore(p.sync, p.files, K, { log: ['three'] });
    assert.equal(keptRows(store).length, 2);
    has(store, ['one'], ['two'], ['three']);
});

for (const written of [false, true]) {
    test(`killed after replacing, before the write: ${written ? 'a write at start' : 'fresh'}`, async () => {
        const store = createStore(), dir = newDir();
        const a = boot(store, dir), b = boot(store, newDir());
        await saveId(a, 'one');
        a.sync.replacing(K);
        a.kill();
        await saveId(b, 'other');
        const p = boot(store, dir);
        if (written) {
            // Nobody can tell this write from the replacement: more is kept.
            write(p, { log: [...local(p).log, 'start'] });
            await p.sync.changed(K);
            has(store, ['one'], ['one', 'other'], ['one', 'start']);
        } else {
            await p.sync.fresh(K);
            assert.deepEqual(local(p).log, ['one', 'other']);
            await saveId(p, 'next');
            assert.deepEqual(row(store), ['one', 'other', 'next']);
            assert.deepEqual(keptRows(store), []);
        }
    });
}

test('a write that failed replaces nothing, also when a save that shared the check comes right after', async () => {
    const store = createStore(), a = boot(store, newDir()), b = boot(store, newDir());
    await saveId(a, 'one');
    await saveId(b, 'other');
    const check = a.sync.fresh(K);
    const failed = check.then(() => a.sync.replacing(K)); // the write throws: no `changed`
    const saved = check.then(() => {
        write(a, { log: [...local(a).log, 'mine'] });
        return a.sync.changed(K, { whole: false });
    });
    await failed;
    assert.deepEqual(await saved, { ok: true });
    assert.deepEqual(row(store), ['one', 'other', 'mine']);
    assert.deepEqual(keptRows(store), []);
});

// A kill at every step of a restore, then a kill at every step of the recovery.
for (const first of ['fresh', 'changed']) {
    for (const away of [false, true]) {
        test(`kill at every step of a restore and of the recovery (first ${first}${away ? ', store away at the restore' : ''})`, async () => {
            for (let k = 0, over = false; !over; k++) {
                for (let n = 0, done = false; !done; n++) {
                    const store = createStore(), dir = newDir();
                    await saveId(boot(store, dir), 'one');
                    const a = boot(store, dir, k);
                    store.down.on = away;
                    await a.run(() => restore(a.sync, a.files, K, { log: ['two'] }));
                    over = !a.dead;
                    const replaced = local(boot(store, dir)).log[0] === 'two';
                    store.down.on = false;
                    const b = boot(store, dir, n);
                    await b.run(async () => (first === 'fresh' || !b.files.read(K) ? b.sync.fresh(K) : b.sync.changed(K)));
                    done = !b.dead;
                    const c = boot(store, dir);
                    await c.sync.fresh(K);
                    has(store, ['one']);
                    if (replaced) has(store, ['two']);
                    else assert.deepEqual(row(store), ['one']);
                    await restartAddsNothing(store, dir);
                }
            }
        });
    }
}

test('kill at every step of a save and of a check: nothing acknowledged is lost', async () => {
    for (let k = 0, over = false; !over; k++) {
        const store = createStore(), dir = newDir();
        const other = boot(store, newDir());
        await saveId(boot(store, dir), 'one');
        await saveId(other, 'other');
        const a = boot(store, dir, k);
        await a.run(() => saveId(a, 'two'));
        over = !a.dead;
        const p = boot(store, dir);
        await saveId(p, 'three');
        for (const id of ['one', 'other', 'three']) assert.ok(holds(store, id), `${id} at step ${k}`);
        assert.deepEqual(keptRows(store), []);
    }
});

// (a) Somebody else writes the row while the kept data is on its way: at each store call in turn.
for (const unsent of [false, true]) {
    for (const what of ['a save on top of the row', 'a late write of the killed process']) {
        test(`${what} between the steps of the recovery${unsent ? ', with an unsent save' : ''}`, async () => {
            for (let at = 0, reached = true; reached; at++) {
                const { store, dir, before } = await cutRestore({ unsent });
                const held = await store.get(K);
                let calls = 0;
                reached = false;
                const meanwhile = async () => {
                    if (calls++ !== at) return;
                    reached = true;
                    const now = await store.get(K);
                    const from = what === 'a save on top of the row' ? now : held; // late: refused once the row has moved on
                    await store.put(K, JSON.stringify({ log: [...JSON.parse(from.text).log, 'x'] }), from.version, false);
                };
                const slipped = Object.fromEntries(['head', 'get', 'put', 'keep'].map((n) => [n, async (...a) => { await meanwhile(); return store[n](...a); }]));
                const p = boot(slipped, dir);
                await p.sync.fresh(K);
                await p.sync.fresh(K);
                has(store, before); // exactly as it was
                assert.ok(holds(store, 'two'));
            }
        });
    }
}

// (b) The kept data goes slowly; the refusal of a save does not wait for it.
for (const unsent of [false, true]) {
    test(`after an interrupted restore a refused save is answered at once, however slow the kept data is${unsent ? ' (unsent save)' : ''}`, async () => {
        const { store, dir, before } = await cutRestore({ unsent });
        let release;
        const gate = new Promise((resolve) => (release = resolve));
        const longest = setTimeout(() => release(), 5000); // so that a wait for the gate fails the test and does not hang it
        const p = boot({ ...store, keep: async (...args) => { await gate; return store.keep(...args); } }, dir);
        const other = boot(store, newDir());
        await p.sync.fresh(K);
        await saveId(other, 'other');
        write(p, { log: [...local(p).log, 'mine'] }); // another request of this server, whose check was before the other save
        const began = Date.now();
        assert.deepEqual(await p.sync.changed(K, { whole: false }), { ok: false, reason: 'conflict' });
        assert.ok(Date.now() - began < 1000);
        clearTimeout(longest);
        release();
        await p.sync.fresh(K);
        await new Promise((resolve) => setTimeout(resolve, 20));
        await p.sync.fresh(K);
        has(store, before);
        assert.ok(holds(store, 'two') && holds(store, 'other'));
    });
}

test('the answer of the replacement is lost: both copies stay and nothing is reported as saved that is not', async () => {
    const { store, dir, before } = await cutRestore();
    let lose = true;
    const p = boot({ ...store, put: async (...args) => { const r = await store.put(...args); if (lose) { lose = false; throw new Error('answer lost'); } return r; } }, dir);
    assert.equal((await p.sync.fresh(K)).ok, false);
    assert.deepEqual(await p.sync.fresh(K), { ok: true });
    has(store, before, ['two']);
    await restartAddsNothing(store, dir);
});

test('several interrupted restores in a row while the store is away: every one of the copies arrives', async () => {
    const { store, dir } = await cutRestore();
    store.down.on = true;
    for (const id of ['three', 'four']) {
        const p = boot(store, dir);
        await p.sync.fresh(K);
        p.sync.replacing(K);
        write(p, { log: [id] });
    }
    store.down.on = false;
    await boot(store, dir).sync.fresh(K);
    has(store, ['one'], ['two'], ['three'], ['four']);
    await restartAddsNothing(store, dir);
});

// A fixed selection of random runs: two servers, kills at any step, the store away at times.
test('random runs: nothing acknowledged or replaced is lost', async () => {
    let seed = 1;
    const pick = (n) => (seed = (seed * 48271) % 2147483647) % n;
    for (let run = 0; run < 300; run++) {
        const store = createStore(), dirs = [newDir(), newDir()];
        const servers = dirs.map((dir) => boot(store, dir));
        const need = new Set(), copies = [];
        for (let i = 0; i < 14; i++) {
            const at = pick(2);
            if (servers[at].dead) servers[at] = boot(store, dirs[at]);
            const p = servers[at], id = `i${i}`, what = pick(8);
            if (pick(4) === 0) p.left = pick(7);
            if (what === 0) store.down.on = !store.down.on;
            await p.run(async () => {
                if (what <= 3) {
                    const r = await saveId(p, id);
                    if (!p.dead && (r.ok || r.reason === 'unreachable')) need.add(id);
                } else if (what <= 5) {
                    await p.sync.fresh(K);
                    const copy = p.files.read(K);
                    p.sync.replacing(K);
                    write(p, { log: [id] });
                    if (pick(2)) { // killed right here
                        p.kill();
                        need.add(id);
                        if (copy) copies.push(JSON.parse(copy.text).log);
                    } else {
                        need.add(id);
                        await p.sync.changed(K, { whole: true });
                    }
                } else await p.sync.fresh(K);
            });
            p.left = Infinity;
        }
        store.down.on = false;
        for (let round = 0; round < 3; round++) for (const dir of dirs) await boot(store, dir).sync.fresh(K);
        const waiting = dirs.flatMap((dir) => createFiles(dir).asides(K).map((a) => a.text));
        assert.deepEqual(waiting, [], `run ${run}`);
        for (const id of need) assert.ok(holds(store, id), `run ${run}: ${id} is lost`);
        for (const log of copies) has(store, log);
    }
});
