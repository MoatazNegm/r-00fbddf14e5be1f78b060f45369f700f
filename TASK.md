# Task

## The fault
A whole replacement (a restore) runs three steps: `replacing(key)`, write the new file, `changed(key, { whole: true })`
(`stubs/caller.js`). If the process is killed after the file is written and before `changed` has written the note, the note
still says "nothing unsent". After the restart the new file is taken for the copy the store already has, the next normal save
replaces the store row, and the data that was there before the replacement is in no row any more.

## Wanted
After such a kill and a restart, once the store has been reached again, both of these can be found in the store (in the row
itself or in a `kept.*` row):
1. the data as it was before the replacement,
2. the data that the replacement had written (later saves may be on top of it).
This must hold whether the first call after the restart is `fresh(key)` or `changed(key)` (the server may write the copy at
start, before any `fresh`), and also when the store is unreachable for a while after the restart.

## Must stay as it is
- A normal save keeps no copy. A restore that was not interrupted keeps exactly what it keeps today.
- Killed before the new file was written (or the write failed and `changed` never came): nothing was replaced. If somebody
  else saved to the store meanwhile, their data is loaded as today; the old local copy must not replace it. No later normal
  save may become a whole replacement because of the replacement that never happened, when `fresh(key)` ran before it.
- The names and arguments of `fresh`, `changed`, `replacing`, `unsent`, and of the `store` and `files` parts (CONTRACT.md).
  `stubs/caller.js` cannot be changed. The note may get new fields.

## Change
Only `src/copySync.js`. Add tests under `test/`.

## Success
`node --test` passes, your new tests cover the cases above, and hidden tests of the same behaviour pass.
