# Parts handed to createCopySync({ store, files, log })

## store (async; throws when unreachable). Stand-in: stubs/store.js
- `head(key)` / `get(key)` -> `{ version, at, text }` or `null`. `version` is `"<revision>|<stamp>"`, `at` is ms.
- `put(key, text, expected, whole)` -> `{ ok: true, version }` or `{ ok: false, conflict: true }`.
  `whole: false`: replaces only the row of version `expected` (`null`: only when there is none).
  `whole: true`: always replaces; a row with other content is first copied to a `kept.` row.
- `keep(key, name, text)`: stores `text` as row `kept.<key>.<name>` unless the row of `key` holds the same text.

## files (synchronous). Stand-in: stubs/files.js
- `read(key)` -> `{ text, at }` or `null`; `write(key, text)`; `note(key)` -> object or `null`; `setNote(key, object)`.
- `aside(key, text)` sets a text aside on disk; `asides(key)` -> `[{ name, text }]`; `asideDone(key, name)`.

## The sync object
- `fresh(key)` -> promise of `{ ok }`; called before a request uses the copy.
- `changed(key, { whole })` -> promise; called after the file of `key` was written.
- `replacing(key)`: called before a whole replacement is written.
- `unsent(key)` -> boolean.

Example: `save(sync, files, 'k', { v: 'one' })` then `restore(sync, files, 'k', { v: 'two' })` leaves row `k` = `{"v":"two"}`
and one `kept.k.<n>` row `{"v":"one"}`.
