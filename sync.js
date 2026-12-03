import { readFile, writeFile, readdir, stat } from 'node:fs/promises';
import { join, resolve, relative, dirname, sep } from 'node:path';
import { prepareSpec, isSpecText } from './convert.js';

// Mapping file: { "<workspaceId>::<spec path relative to the map file>": { id, name } }.
// Records which Postman collection each spec file syncs to, per workspace.

// Relative keys let the map file be committed and shared: teammates' checkouts differ in absolute paths.
export function mapKey(workspaceId, mapFile, specPath) {
  const rel = relative(dirname(resolve(mapFile)), specPath).split(sep).join('/');
  return `${workspaceId}::${rel}`;
}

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
export async function syncSpec({ postman, workspaceId, specPath, key = specPath, raw, map, pace }) {
  try {
    const { type, input } = await prepareSpec(raw);
    await pace();
    const res = await postman(`/import/openapi?workspace=${encodeURIComponent(workspaceId)}`, {
      method: 'POST',
      body: JSON.stringify({ type, input, options: { parametersResolution: 'Example' } }),
    });
    const imported = res.collections[0];
    const existing = map[key];
    if (!existing) {
      map[key] = { id: imported.id, name: imported.name };
      return { specPath, ok: true, action: 'created', id: imported.id };
    }
    return await updateInPlace({ postman, specPath, key, tmpId: imported.id, name: imported.name, existingId: existing.id, map });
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
    const key = mapKey(workspaceId, mapFile, target.path);
    let result = await syncSpec({ postman, workspaceId, specPath: target.path, key, raw, map, pace });
    if (result.ok) {
      try {
        await saveMap(mapFile, map);
      } catch (err) {
        // The collection exists in Postman but the map can't record it. Report it, with the id.
        const rerun = result.action === 'created' ? ' Until the map file can be written, a re-run will create another collection.' : '';
        result = {
          specPath: result.specPath,
          ok: false,
          error: `Synced to collection ${result.id}, but the map file could not be saved: ${err.message}.${rerun}`,
        };
      }
    }
    results.push(result);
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

async function updateInPlace({ postman, specPath, key, tmpId, name, existingId, map }) {
  const tmpPath = `/collections/${encodeURIComponent(tmpId)}`;
  const existingPath = `/collections/${encodeURIComponent(existingId)}`;
  let outcome;
  try {
    const { collection: temp } = await postman(tmpPath);
    const existing = await fetchCollection(postman, existingPath);
    if (existing === undefined) {
      // The mapped collection was deleted in Postman. Keep the temporary one as the new home.
      map[key] = { id: tmpId, name };
      outcome = { specPath, ok: true, action: 'created', id: tmpId, keepTemp: true };
    } else {
      await postman(existingPath, {
        method: 'PUT',
        body: JSON.stringify({ collection: { ...existing, item: stripIds(temp.item) } }),
      });
      outcome = { specPath, ok: true, action: 'updated', id: existingId };
    }
  } catch (err) {
    outcome = { specPath, ok: false, error: err.message };
  }
  if (!outcome.keepTemp) await deleteTemp(postman, tmpPath, tmpId, outcome);
  const { keepTemp, ...result } = outcome;
  return result;
}

// Returns undefined when the collection does not exist (404); rethrows anything else.
async function fetchCollection(postman, path) {
  try {
    return (await postman(path)).collection;
  } catch (err) {
    if (err.message.startsWith('Postman API 404')) return undefined;
    throw err;
  }
}

// A failed cleanup must not hide the outcome or the leftover id, so it is reported on the result.
async function deleteTemp(postman, tmpPath, tmpId, outcome) {
  try {
    await postman(tmpPath, { method: 'DELETE' });
  } catch (err) {
    const note = `temporary collection ${tmpId} was not deleted: ${err.message}`;
    if (outcome.ok) outcome.warning = `Updated, but ${note}`;
    else outcome.error = `${outcome.error}; ${note}`;
  }
}

// Postman rejects a PUT that copies items still carrying their ids, so drop them throughout the tree.
function stripIds(node) {
  if (Array.isArray(node)) return node.map(stripIds);
  if (node !== null && typeof node === 'object') {
    return Object.fromEntries(
      Object.entries(node)
        .filter(([key]) => !['id', 'uid', 'postman_id'].includes(key))
        .map(([key, value]) => [key, stripIds(value)]),
    );
  }
  return node;
}
