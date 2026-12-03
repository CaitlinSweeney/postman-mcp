import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadMap, saveMap } from '../sync.js';

async function tempFile(name) {
  const dir = await mkdtemp(join(tmpdir(), 'sync-map-'));
  return join(dir, name);
}

test('loadMap returns {} when the file does not exist', async () => {
  const mapFile = await tempFile('postman-sync.json');
  assert.deepEqual(await loadMap(mapFile), {});
});

test('saveMap then loadMap round-trips the entries', async () => {
  const mapFile = await tempFile('postman-sync.json');
  const map = { '/repo/specs/payments.yaml': { id: 'col-1', name: 'Payments' } };
  await saveMap(mapFile, map);
  assert.deepEqual(await loadMap(mapFile), map);
});

test('loadMap throws an error naming the file when the JSON is corrupt', async () => {
  const mapFile = await tempFile('postman-sync.json');
  await writeFile(mapFile, '{ not json');
  await assert.rejects(loadMap(mapFile), (err) => err.message.includes(mapFile));
});

test('loadMap returns {} when the file is missing, and saveMap creates it', async () => {
  const mapFile = await tempFile('postman-sync.json');
  assert.deepEqual(await loadMap(mapFile), {});
  await saveMap(mapFile, {});
  const raw = await readFile(mapFile, 'utf8');
  assert.deepEqual(JSON.parse(raw), {});
});
