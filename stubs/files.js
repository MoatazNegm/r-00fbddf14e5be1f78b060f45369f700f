// The disk side, as the caller makes it. Files of key K in `dir`: K.json (the copy), K.note, K.note.aside.<time>.<id>.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export const createFiles = (dir) => {
    const copy = (key) => path.join(dir, `${key}.json`);
    const notePath = (key) => path.join(dir, `${key}.note`);
    const replace = (f, text) => { fs.writeFileSync(f + '.tmp', text, 'utf8'); fs.renameSync(f + '.tmp', f); };
    return {
        path: copy,
        aside: (key, text) => replace(`${notePath(key)}.aside.${Date.now()}.${crypto.randomUUID()}`, text),
        asides: (key) => {
            const at = notePath(key) + '.aside.', start = path.basename(at);
            const names = fs.readdirSync(dir).filter(f => f.startsWith(start) && !f.endsWith('.tmp')).sort().map(f => f.slice(start.length));
            return names.map(name => ({ name, get text() { return fs.readFileSync(at + name, 'utf8'); } }));
        },
        asideDone: (key, name) => { fs.unlinkSync(`${notePath(key)}.aside.${name}`); },
        read: (key) => { try { return { text: fs.readFileSync(copy(key), 'utf8'), at: fs.statSync(copy(key)).mtimeMs }; } catch { return null; } },
        write: (key, text) => replace(copy(key), text),
        note: (key) => { try { return JSON.parse(fs.readFileSync(notePath(key), 'utf8')); } catch { return null; } },
        setNote: (key, n) => replace(notePath(key), JSON.stringify(n)),
    };
};
