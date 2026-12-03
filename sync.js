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

// Syncs one spec. Creating a collection is the only branch so far; see Task 4 for updates.
export async function syncSpec({ postman, workspaceId, specPath, raw, map, pace }) {
  try {
    const { type, input } = await prepareSpec(raw);
    await pace();
    const res = await postman(`/import/openapi?workspace=${encodeURIComponent(workspaceId)}`, {
      method: 'POST',
      body: JSON.stringify({ type, input, options: { parametersResolution: 'Example' } }),
    });
    const c = res.collections[0];
    map[specPath] = { id: c.id, name: c.name };
    return { specPath, ok: true, action: 'created', id: c.id };
  } catch (err) {
    return { specPath, ok: false, error: err.message };
  }
}
