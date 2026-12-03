import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { prepareSpec, isSpecText } from '../convert.js';

const fixture = (name) => readFile(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');

test('prepareSpec converts a Swagger 2.0 JSON file to OpenAPI 3', async () => {
  const out = await prepareSpec(await fixture('petstore-v2.json'));
  assert.equal(out.type, 'json');
  assert.match(out.input.openapi, /^3\./);
  assert.ok(out.input.paths['/pets']);
});

test('prepareSpec converts a Swagger 2.0 YAML file to OpenAPI 3', async () => {
  const out = await prepareSpec(await fixture('petstore-v2.yaml'));
  assert.equal(out.type, 'json');
  assert.match(out.input.openapi, /^3\./);
  assert.ok(out.input.paths['/pets']);
});

test('prepareSpec accepts a Swagger 2.0 response with no description', async () => {
  // Common in real repos. Strict conversion rejects it; patch and warnOnly let it through.
  const doc = {
    swagger: '2.0',
    info: { title: 'Loose', version: '1' },
    paths: { '/pets': { get: { responses: { 200: { schema: { type: 'string' } } } } } },
  };
  const out = await prepareSpec(JSON.stringify(doc));
  assert.equal(out.type, 'json');
  assert.match(out.input.openapi, /^3\./);
  assert.ok(out.input.paths['/pets']);
});

test('prepareSpec passes OpenAPI 3.x JSON through as type json', async () => {
  const doc = { openapi: '3.0.3', info: { title: 'x', version: '1' }, paths: {} };
  const out = await prepareSpec(JSON.stringify(doc));
  assert.deepEqual(out, { type: 'json', input: doc });
});

test('prepareSpec passes OpenAPI 3.x YAML through as type string', async () => {
  const raw = "openapi: 3.0.3\ninfo:\n  title: x\n  version: '1'\npaths: {}\n";
  const out = await prepareSpec(raw);
  assert.deepEqual(out, { type: 'string', input: raw });
});

test('isSpecText is false for a package.json-style object', () => {
  assert.equal(isSpecText(JSON.stringify({ name: 'x', scripts: {} })), false);
});

test('isSpecText is true for OpenAPI 3 YAML', () => {
  assert.equal(isSpecText("openapi: 3.0.3\ninfo:\n  title: x\n"), true);
});
