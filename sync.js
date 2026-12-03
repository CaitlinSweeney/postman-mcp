import { readFile, writeFile } from 'node:fs/promises';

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
