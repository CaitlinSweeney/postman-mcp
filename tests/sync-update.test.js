import { test } from 'node:test';
import assert from 'node:assert/strict';
import { syncSpec } from '../sync.js';

const SPEC = '/repo/specs/payments.json';
const RAW_OAS3 = JSON.stringify({ openapi: '3.0.3', info: { title: 'Payments', version: '2' }, paths: {} });
const NEW_ITEM = { name: 'Create payment', request: { method: 'POST', url: '{{baseUrl}}/payments' } };
const OLD_ITEM = { name: 'Old endpoint', request: { method: 'GET', url: '{{baseUrl}}/old' } };

// Routes are keyed by "METHOD /path?query". A route value is a response or a function of init.
function router(routes) {
  const calls = [];
  const postman = async (path, init = {}) => {
    const key = `${init.method ?? 'GET'} ${path}`;
    calls.push({ key, init });
    if (!(key in routes)) throw new Error(`unexpected call: ${key}`);
    const route = routes[key];
    return typeof route === 'function' ? route(init) : route;
  };
  return { postman, calls };
}

const importTemp = {
  'POST /import/openapi?workspace=ws-1': { collections: [{ id: 'tmp-9', name: 'Payments' }] },
};

const tempCollection = {
  'GET /collections/tmp-9': { collection: { info: { name: 'Payments' }, item: [NEW_ITEM] } },
};

test('syncSpec updates the mapped collection in place, keeping variable and auth, and deletes the temp collection', async () => {
  const existing = {
    info: { name: 'Payments' },
    item: [OLD_ITEM],
    variable: [{ key: 'baseUrl', value: 'https://api.example.com' }],
    auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{token}}', type: 'string' }] },
  };
  let putBody;
  const { postman, calls } = router({
    ...importTemp,
    ...tempCollection,
    'GET /collections/col-1': { collection: existing },
    'PUT /collections/col-1': (init) => {
      putBody = JSON.parse(init.body);
      return { collection: {} };
    },
    'DELETE /collections/tmp-9': {},
  });
  const map = { [SPEC]: { id: 'col-1', name: 'Payments' } };

  const result = await syncSpec({
    postman,
    workspaceId: 'ws-1',
    specPath: SPEC,
    raw: RAW_OAS3,
    map,
    pace: async () => {},
  });

  assert.deepEqual(result, { specPath: SPEC, ok: true, action: 'updated', id: 'col-1' });
  assert.deepEqual(putBody.collection.item, [NEW_ITEM]);
  assert.deepEqual(putBody.collection.variable, existing.variable);
  assert.deepEqual(putBody.collection.auth, existing.auth);
  assert.deepEqual(putBody.collection.info, existing.info);
  assert.deepEqual(map, { [SPEC]: { id: 'col-1', name: 'Payments' } });
  assert.ok(calls.some((c) => c.key === 'DELETE /collections/tmp-9'));
});

test('the PUT copies items without id, uid or postman_id, including nested items and event scripts', async () => {
  // Postman rejects a PUT that copies another collection's items with their ids still set.
  const tempItem = {
    id: 'i-1',
    uid: 'u-1',
    name: 'Folder',
    event: [{ listen: 'test', script: { id: 's-1', type: 'text/javascript', exec: ['x'] } }],
    item: [{ id: 'i-2', uid: 'u-2', postman_id: 'p-2', name: 'Create payment', request: { method: 'POST', url: 'x' } }],
  };
  let putBody;
  const { postman } = router({
    ...importTemp,
    'GET /collections/tmp-9': { collection: { info: { name: 'Payments' }, item: [tempItem] } },
    'GET /collections/col-1': { collection: { info: { name: 'Payments' }, item: [] } },
    'PUT /collections/col-1': (init) => {
      putBody = JSON.parse(init.body);
      return { collection: {} };
    },
    'DELETE /collections/tmp-9': {},
  });

  await syncSpec({
    postman,
    workspaceId: 'ws-1',
    specPath: SPEC,
    raw: RAW_OAS3,
    map: { [SPEC]: { id: 'col-1', name: 'Payments' } },
    pace: async () => {},
  });

  assert.deepEqual(putBody.collection.item, [
    {
      name: 'Folder',
      event: [{ listen: 'test', script: { type: 'text/javascript', exec: ['x'] } }],
      item: [{ name: 'Create payment', request: { method: 'POST', url: 'x' } }],
    },
  ]);
});

test('a failed temp delete after a successful update reports the temp id and keeps the update result', async () => {
  const { postman } = router({
    ...importTemp,
    ...tempCollection,
    'GET /collections/col-1': { collection: { info: { name: 'Payments' }, item: [OLD_ITEM] } },
    'PUT /collections/col-1': { collection: {} },
    'DELETE /collections/tmp-9': () => {
      throw new Error('Postman API 500: delete failed');
    },
  });
  const map = { [SPEC]: { id: 'col-1', name: 'Payments' } };

  const result = await syncSpec({
    postman,
    workspaceId: 'ws-1',
    specPath: SPEC,
    raw: RAW_OAS3,
    map,
    pace: async () => {},
  });

  assert.equal(result.ok, true);
  assert.equal(result.action, 'updated');
  assert.equal(result.id, 'col-1');
  assert.match(result.warning, /tmp-9/);
  assert.match(result.warning, /delete failed/);
});

test('syncSpec deletes the temp collection and leaves the map unchanged when the PUT fails', async () => {
  const { postman, calls } = router({
    ...importTemp,
    ...tempCollection,
    'GET /collections/col-1': { collection: { info: { name: 'Payments' }, item: [OLD_ITEM] } },
    'PUT /collections/col-1': () => {
      throw new Error('Postman API 500: server error');
    },
    'DELETE /collections/tmp-9': {},
  });
  const map = { [SPEC]: { id: 'col-1', name: 'Payments' } };

  const result = await syncSpec({
    postman,
    workspaceId: 'ws-1',
    specPath: SPEC,
    raw: RAW_OAS3,
    map,
    pace: async () => {},
  });

  assert.deepEqual(result, { specPath: SPEC, ok: false, error: 'Postman API 500: server error' });
  assert.deepEqual(map, { [SPEC]: { id: 'col-1', name: 'Payments' } });
  assert.ok(calls.some((c) => c.key === 'DELETE /collections/tmp-9'));
});

test('syncSpec recreates the mapping when the mapped collection is gone (404)', async () => {
  const { postman, calls } = router({
    ...importTemp,
    ...tempCollection,
    'GET /collections/col-1': () => {
      throw new Error('Postman API 404: collection not found');
    },
    'DELETE /collections/tmp-9': {},
  });
  const map = { [SPEC]: { id: 'col-1', name: 'Payments' } };

  const result = await syncSpec({
    postman,
    workspaceId: 'ws-1',
    specPath: SPEC,
    raw: RAW_OAS3,
    map,
    pace: async () => {},
  });

  assert.deepEqual(result, { specPath: SPEC, ok: true, action: 'created', id: 'tmp-9' });
  assert.deepEqual(map, { [SPEC]: { id: 'tmp-9', name: 'Payments' } });
  assert.ok(calls.some((c) => c.key === 'GET /collections/col-1'), 'the mapped collection must be checked');
  assert.ok(!calls.some((c) => c.key.startsWith('PUT ')));
  assert.ok(!calls.some((c) => c.key === 'DELETE /collections/tmp-9'));
});
