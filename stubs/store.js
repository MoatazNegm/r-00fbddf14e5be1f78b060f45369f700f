// Stand-in for the shared store: rows in memory, the same answers as the real one (see CONTRACT.md).
export const createStore = () => {
    const rows = new Map(); // id -> { text, rev, at }
    let n = 0;
    const version = (r) => `${r.rev}|${r.stamp}`;
    const row = (text, rev) => ({ text, rev, stamp: String(++n), at: Date.now() });
    const view = (r) => (r ? { version: version(r), at: r.at, text: r.text } : null);
    const down = { on: false };
    const check = () => { if (down.on) throw new Error('store unreachable'); };
    return {
        rows, down,
        head: async (key) => { check(); return view(rows.get(key)); },
        get: async (key) => { check(); return view(rows.get(key)); },
        put: async (key, text, expected, whole) => {
            check();
            const body = JSON.stringify(JSON.parse(text)), old = rows.get(key);
            if (whole) {
                if (old && old.text !== body) rows.set(`kept.${key}.${++n}`, { ...old });
                rows.set(key, row(body, (old?.rev ?? 0) + 1));
            } else {
                if (expected === null ? !!old : !old || version(old) !== expected) return { ok: false, conflict: true };
                rows.set(key, row(body, (old?.rev ?? 0) + 1));
            }
            return { ok: true, version: version(rows.get(key)) };
        },
        keep: async (key, name, text) => {
            check();
            const body = JSON.stringify(JSON.parse(text)), id = `kept.${key}.${name}`;
            if (rows.get(key)?.text !== body && !rows.has(id)) rows.set(id, row(body, 0));
        },
    };
};
