// How the server uses the sync object. The order of the steps is fixed: the server cannot be changed in this task.
import fs from 'node:fs';

const put = (files, key, data) => {
    const f = files.path(key);
    fs.writeFileSync(f + '.tmp', JSON.stringify(data, null, 2), 'utf8');
    fs.renameSync(f + '.tmp', f);
};

// One request: fresh() first, then the change.
export const save = async (sync, files, key, data) => {
    await sync.fresh(key);
    put(files, key, data);
    return sync.changed(key, { whole: false });
};

// A whole replacement. The three steps run with nothing in between; the process can be killed between any two of them.
export const restore = async (sync, files, key, data) => {
    await sync.fresh(key);
    sync.replacing(key);
    put(files, key, data);
    return sync.changed(key, { whole: true });
};
