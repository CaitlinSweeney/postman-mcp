import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { syncOpenApi, loadMap } from '../sync.js';

const OAS3 = JSON.stringify({ openapi: '3.0.3', info: { title: 'Payments', version: '1' }, paths: {} });
const SWAGGER2_YAML = await readFile(new URL('./fixtures/petstore-v2.yaml', import.meta.url), 'utf8');

// Fake Postman: every import gets a fresh collection id. Imports listed in failOn throw.
function fakePostman({ failOn = [] } = {}) {
  let n = 0;
  const imports = [];
  const postman = async (path, init = {}) => {
    if (path.startsWith('/import/openapi')) {
      n += 1;
      imports.push(JSON.parse(init.body));
      if (failOn.includes(n)) throw new Error('Postman API 500: boom');
      return { collections: [{ id: `col-${n}`, name: `Spec ${n}` }] };
    }
    throw new Error(`unexpected call: ${init.method ?? 'GET'} ${path}`);
  };
  return { postman, imports };
}

async function setup() {
  const dir = await mkdtemp(join(tmpdir(), 'sync-orch-'));
  const specs = join(dir, 'specs');
  await mkdir(specs);
  await writeFile(join(specs, 'payments.json'), OAS3);
  await writeFile(join(specs, 'legacy.yaml'), SWAGGER2_YAML);
  await writeFile(join(specs, 'package.json'), JSON.stringify({ name: 'not-a-spec' }));
  return { dir, specs, mapFile: join(dir, 'postman-sync.json') };
}

test('syncOpenApi expands a folder and skips non-spec files', async () => {
  const { specs, mapFile } = await setup();
  const { postman, imports } = fakePostman();

  const results = await syncOpenApi({
    postman,
    workspaceId: 'ws-1',
    paths: [specs],
    mapFile,
    pace: async () => {},
  });

  assert.equal(results.length, 2);
  assert.ok(results.every((r) => r.ok));
  assert.deepEqual(results.map((r) => basename(r.specPath)).sort(), ['legacy.yaml', 'payments.json']);
  assert.equal(imports.length, 2);
  assert.ok(imports.every((body) => body.type === 'json'));
});

test('syncOpenApi reports a missing file as an error and still syncs the other specs', async () => {
  const { dir, specs, mapFile } = await setup();
  const { postman } = fakePostman();
  const missing = join(dir, 'missing.json');

  const results = await syncOpenApi({
    postman,
    workspaceId: 'ws-1',
    paths: [missing, join(specs, 'payments.json')],
    mapFile,
    pace: async () => {},
  });

  assert.equal(results[0].ok, false);
  assert.equal(results[0].specPath, missing);
  assert.match(results[0].error, /ENOENT/);
  assert.equal(results[1].ok, true);
  assert.equal(results[1].action, 'created');
});

test('syncOpenApi saves the map after each successful spec, so a later failure keeps earlier results', async () => {
  const { specs, mapFile } = await setup();
  const { postman } = fakePostman({ failOn: [2] });
  const payments = join(specs, 'payments.json');
  const legacy = join(specs, 'legacy.yaml');

  const results = await syncOpenApi({
    postman,
    workspaceId: 'ws-1',
    paths: [payments, legacy],
    mapFile,
    pace: async () => {},
  });

  assert.equal(results[0].ok, true);
  assert.equal(results[1].ok, false);
  const map = await loadMap(mapFile);
  assert.deepEqual(map, { 'ws-1::specs/payments.json': { id: 'col-1', name: 'Spec 1' } });
});

test('map keys are workspace-scoped and relative to the map file', async () => {
  const { specs, mapFile } = await setup();
  const { postman } = fakePostman();

  await syncOpenApi({
    postman,
    workspaceId: 'ws-1',
    paths: [join(specs, 'payments.json')],
    mapFile,
    pace: async () => {},
  });

  assert.deepEqual(Object.keys(await loadMap(mapFile)), ['ws-1::specs/payments.json']);
});

test('a map save failure is reported per spec and names the collection id', async () => {
  const { dir, specs } = await setup();
  const { postman } = fakePostman();
  const payments = join(specs, 'payments.json');
  const unwritable = join(dir, 'no-such-dir', 'postman-sync.json');

  const results = await syncOpenApi({
    postman,
    workspaceId: 'ws-1',
    paths: [payments],
    mapFile: unwritable,
    pace: async () => {},
  });

  assert.equal(results.length, 1);
  assert.equal(results[0].ok, false);
  assert.equal(results[0].specPath, payments);
  assert.match(results[0].error, /col-1/);
  assert.match(results[0].error, /map file could not be saved/);
});
