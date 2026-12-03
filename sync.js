import { readFile, writeFile } from 'node:fs/promises';
import { prepareSpec } from './convert.js';

// Mapping file: { "<absolute spec path>": { id, name } }.
// Records which Postman collection each spec file syncs to.

export async function loadMap(mapFile) {
  let raw;
  try {
    raw = await readFile(mapFile, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw err;
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    throw new Error(`Sync map ${mapFile} is not valid JSON: ${err.message}`);
  }
}

export async function saveMap(mapFile, map) {
  await writeFile(mapFile, JSON.stringify(map, null, 2) + '\n', 'utf8');
}

// Syncs one spec. A spec with no map entry is created. A mapped spec is updated in place:
// its new contents are imported into a temporary collection, the request tree is copied
// into the existing collection, and the temporary collection is deleted.
export async function syncSpec({ postman, workspaceId, specPath, raw, map, pace }) {
  try {
    const { type, input } = await prepareSpec(raw);
    await pace();
    const res = await postman(`/import/openapi?workspace=${encodeURIComponent(workspaceId)}`, {
      method: 'POST',
      body: JSON.stringify({ type, input, options: { parametersResolution: 'Example' } }),
    });
    const imported = res.collections[0];
    const existing = map[specPath];
    if (!existing) {
      map[specPath] = { id: imported.id, name: imported.name };
      return { specPath, ok: true, action: 'created', id: imported.id };
    }
    return await updateInPlace({ postman, specPath, tmpId: imported.id, name: imported.name, existingId: existing.id, map });
  } catch (err) {
    return { specPath, ok: false, error: err.message };
  }
}

async function updateInPlace({ postman, specPath, tmpId, name, existingId, map }) {
  const tmpPath = `/collections/${encodeURIComponent(tmpId)}`;
  const existingPath = `/collections/${encodeURIComponent(existingId)}`;
  let keepTemp = false;
  try {
    const { collection: temp } = await postman(tmpPath);
    let existing;
    try {
      ({ collection: existing } = await postman(existingPath));
    } catch (err) {
      if (!err.message.startsWith('Postman API 404')) throw err;
      // The mapped collection was deleted in Postman. Keep the temporary one as the new home.
      map[specPath] = { id: tmpId, name };
      keepTemp = true;
      return { specPath, ok: true, action: 'created', id: tmpId };
    }
    await postman(existingPath, {
      method: 'PUT',
      body: JSON.stringify({ collection: { ...existing, item: temp.item } }),
    });
    return { specPath, ok: true, action: 'updated', id: existingId };
  } finally {
    if (!keepTemp) await postman(tmpPath, { method: 'DELETE' });
  }
}
