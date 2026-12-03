import { test } from 'node:test';
import assert from 'node:assert/strict';
import { syncSpec } from '../sync.js';

const RAW_OAS3 = JSON.stringify({ openapi: '3.0.3', info: { title: 'Payments', version: '1' }, paths: {} });
const IMPORT_RESPONSE = { collections: [{ id: 'col-1', name: 'Payments', uid: '1-col-1' }] };
const SPEC = '/repo/specs/payments.json';

function fakePostman(handler) {
  const calls = [];
  const postman = async (path, init = {}) => {
    calls.push({ path, init });
    return handler(path, init);
  };
  return { postman, calls };
}

test('syncSpec creates a collection and records it in the map when the spec is new', async () => {
  const { postman, calls } = fakePostman(() => IMPORT_RESPONSE);
  const map = {};
  const result = await syncSpec({
    postman,
    workspaceId: 'ws-1',
    specPath: SPEC,
    raw: RAW_OAS3,
    map,
    pace: async () => {},
  });

  assert.deepEqual(result, { specPath: SPEC, ok: true, action: 'created', id: 'col-1' });
  assert.deepEqual(map, { [SPEC]: { id: 'col-1', name: 'Payments' } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, '/import/openapi?workspace=ws-1');
  assert.equal(calls[0].init.method, 'POST');
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.type, 'json');
  assert.equal(body.input.openapi, '3.0.3');
  assert.deepEqual(body.options, { parametersResolution: 'Example' });
});

test('syncSpec calls pace before the import request', async () => {
  const order = [];
  const { postman } = fakePostman(async () => {
    order.push('import');
    return IMPORT_RESPONSE;
  });
  await syncSpec({
    postman,
    workspaceId: 'ws-1',
    specPath: SPEC,
    raw: RAW_OAS3,
    map: {},
    pace: async () => {
      order.push('pace');
    },
  });
  assert.deepEqual(order, ['pace', 'import']);
});

test('syncSpec returns ok: false with the error message when the import fails, and does not change the map', async () => {
  const { postman } = fakePostman(() => {
    throw new Error('Postman API 429: rate limited');
  });
  const map = {};
  const result = await syncSpec({
    postman,
    workspaceId: 'ws-1',
    specPath: SPEC,
    raw: RAW_OAS3,
    map,
    pace: async () => {},
  });

  assert.deepEqual(result, { specPath: SPEC, ok: false, error: 'Postman API 429: rate limited' });
  assert.deepEqual(map, {});
});
