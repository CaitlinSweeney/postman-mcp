import { readFile, writeFile, readdir, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { prepareSpec, isSpecText } from './convert.js';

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

// Syncs each path in turn. Folders expand to their spec files; explicit files are always attempted.
// The map is saved after every successful sync, so a later failure keeps earlier results.
export async function syncOpenApi({ postman, workspaceId, paths, mapFile, readFile: readSpec = readFile, pace }) {
  const map = await loadMap(mapFile);
  const results = [];
  for (const target of await expandPaths(paths)) {
    let raw;
    try {
      raw = await readSpec(target.path, 'utf8');
    } catch (err) {
      results.push({ specPath: target.path, ok: false, error: err.message });
      continue;
    }
    if (target.fromFolder && !isSpecText(raw)) continue;
    const result = await syncSpec({ postman, workspaceId, specPath: target.path, raw, map, pace });
    results.push(result);
    if (result.ok) await saveMap(mapFile, map);
  }
  return results;
}

async function expandPaths(paths) {
  const targets = [];
  for (const p of paths) {
    const abs = resolve(p);
    const info = await stat(abs).catch(() => undefined);
    if (info?.isDirectory()) {
      for (const name of (await readdir(abs)).sort()) {
        if (/\.(json|ya?ml)$/i.test(name)) targets.push({ path: join(abs, name), fromFolder: true });
      }
    } else {
      targets.push({ path: abs, fromFolder: false });
    }
  }
  return targets;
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
