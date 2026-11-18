import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { readFile } from 'node:fs/promises';

const API_KEY = process.env.POSTMAN_API_KEY;
// Use https://api.eu.postman.com if your Postman account is on the EU data region.
const BASE_URL = process.env.POSTMAN_API_BASE ?? 'https://api.postman.com';

// IMPORTANT: with stdio transport, stdout IS the protocol channel.
// Never console.log() here. Use console.error() for debugging (goes to stderr).
if (!API_KEY) {
  console.error('POSTMAN_API_KEY is not set. Add it to the "env" block of your MCP client config.');
  process.exit(1);
}

async function postman(path, init = {}) {
  const res = await fetch(`${BASE_URL}${path}`, {
    ...init,
    headers: {
      'x-api-key': API_KEY,
      'Content-Type': 'application/json',
      ...init.headers,
    },
  });
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text };
  }
  if (!res.ok) {
    const msg = json?.error?.message ?? json?.error?.name ?? text;
    throw new Error(`Postman API ${res.status}: ${msg}`);
  }
  return json;
}

const ok = (value) => ({
  content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }],
});

// Return errors as tool results (isError) so the LLM can read them and adjust,
// instead of crashing the server.
const fail = (err) => ({
  isError: true,
  content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
});

const server = new McpServer({
  name: 'postman-collection-server',
  version: '1.0.0',
});

server.registerTool(
  'list_collections',
  {
    title: 'List Postman collections',
    description:
      'List Postman collections (id and name). Call this first to find the collection id before adding requests.',
    inputSchema: {
      workspaceId: z.string().optional().describe('Limit results to this workspace id'),
      nameContains: z.string().optional().describe('Case-insensitive filter on collection name'),
    },
    annotations: { readOnlyHint: true },
  },
  async ({ workspaceId, nameContains }) => {
    try {
      const qs = workspaceId ? `?workspace=${encodeURIComponent(workspaceId)}` : '';
      const { collections = [] } = await postman(`/collections${qs}`);
      const needle = nameContains?.toLowerCase();
      const rows = collections
        .filter((c) => !needle || c.name?.toLowerCase().includes(needle))
        .map((c) => ({ id: c.id, uid: c.uid, name: c.name }));
      return ok(rows);
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  'add_request_to_collection',
  {
    title: 'Add request to Postman collection',
    description:
      'Create a new HTTP request inside an existing Postman collection. Use list_collections first to get the collection id.',
    inputSchema: {
      collectionId: z.string().describe('Collection id from list_collections'),
      folderId: z.string().optional().describe('Optional folder id; omit to add at the collection root'),
      name: z.string().describe('Request name, e.g. "Get ticket by id"'),
      method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']),
      url: z.string().describe('Full URL. Postman variables like {{baseUrl}}/tickets/{{id}} are allowed'),
      description: z.string().optional(),
      headers: z
        .array(z.object({ key: z.string(), value: z.string() }))
        .optional()
        .describe('Request headers'),
      jsonBody: z.string().optional().describe('Raw JSON request body as a string (for POST/PUT/PATCH)'),
    },
    // Not read-only: this changes the user's Postman workspace.
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  async ({ collectionId, folderId, name, method, url, description, headers, jsonBody }) => {
    try {
      const body = {
        name,
        method,
        url,
        ...(description ? { description } : {}),
        ...(headers?.length ? { headerData: headers } : {}),
        ...(jsonBody
          ? { dataMode: 'raw', rawModeData: jsonBody, dataOptions: { raw: { language: 'json' } } }
          : {}),
      };
      const qs = folderId ? `?folder=${encodeURIComponent(folderId)}` : '';
      const res = await postman(`/collections/${encodeURIComponent(collectionId)}/requests${qs}`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      return ok({ created: true, requestId: res?.data?.id, name: res?.data?.name, collection: collectionId });
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  'list_workspaces',
  {
    title: 'List Postman workspaces',
    description: 'List Postman workspaces (id, name, type).',
    inputSchema: { nameContains: z.string().optional() },
    annotations: { readOnlyHint: true },
  },
  async ({ nameContains }) => {
    try {
      const { workspaces = [] } = await postman('/workspaces');
      const needle = nameContains?.toLowerCase();
      return ok(
        workspaces
          .filter((w) => !needle || w.name?.toLowerCase().includes(needle))
          .map((w) => ({ id: w.id, name: w.name, type: w.type })),
      );
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  'create_workspace',
  {
    title: 'Create Postman workspace',
    description: 'Create a new Postman workspace and return its id.',
    inputSchema: {
      name: z.string(),
      type: z.enum(['personal', 'team']).default('personal'),
      description: z.string().optional(),
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  async ({ name, type, description }) => {
    try {
      const res = await postman('/workspaces', {
        method: 'POST',
        body: JSON.stringify({ workspace: { name, type, ...(description ? { description } : {}) } }),
      });
      return ok({ created: true, id: res?.workspace?.id, name: res?.workspace?.name });
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  'import_openapi',
  {
    title: 'Import OpenAPI specs as collections',
    description:
      'Import one or more local OpenAPI/Swagger JSON or YAML files into a workspace. Each file becomes a collection (named after the spec title unless a name is given). Paths must be absolute.',
    inputSchema: {
      workspaceId: z.string().describe('Target workspace id'),
      specs: z
        .array(
          z.object({
            path: z.string().describe('Absolute path to the spec file'),
            collectionName: z.string().optional().describe('Override the collection name'),
          }),
        )
        .min(1),
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  async ({ workspaceId, specs }) => {
    const results = [];
    for (const { path, collectionName } of specs) {
      try {
        const raw = await readFile(path, 'utf8');
        let input;
        try {
          input = JSON.parse(raw);
          if (collectionName) input.info = { ...(input.info ?? {}), title: collectionName };
        } catch {
          input = raw; // YAML
        }
        const res = await postman(`/import/openapi?workspace=${encodeURIComponent(workspaceId)}`, {
          method: 'POST',
          body: JSON.stringify({
            type: typeof input === 'string' ? 'string' : 'json',
            input,
            options: { parametersResolution: 'Example' },
          }),
        });
        const c = res?.collections?.[0];
        results.push({ path, ok: true, id: c?.id, uid: c?.uid, name: c?.name });
      } catch (err) {
        results.push({ path, ok: false, error: err.message });
      }
    }
    const out = ok(results);
    if (results.some((r) => !r.ok)) out.isError = true;
    return out;
  },
);

server.registerTool(
  'create_environment',
  {
    title: 'Create Postman environment',
    description: 'Create an environment with variables (e.g. baseUrl, token) in a workspace.',
    inputSchema: {
      workspaceId: z.string(),
      name: z.string(),
      variables: z.array(
        z.object({
          key: z.string(),
          value: z.string().default(''),
          type: z.enum(['default', 'secret']).default('default'),
        }),
      ),
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  async ({ workspaceId, name, variables }) => {
    try {
      const res = await postman(`/environments?workspace=${encodeURIComponent(workspaceId)}`, {
        method: 'POST',
        body: JSON.stringify({
          environment: { name, values: variables.map((v) => ({ ...v, enabled: true })) },
        }),
      });
      return ok({ created: true, id: res?.environment?.id, name: res?.environment?.name });
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  'configure_collection',
  {
    title: 'Set collection variables and bearer auth',
    description:
      'Set/overwrite collection-level variables (e.g. baseUrl) and optionally set collection auth to Bearer using a variable such as {{token}}. Other collection content is left unchanged.',
    inputSchema: {
      collectionId: z.string().describe('Collection id from list_collections'),
      variables: z.array(z.object({ key: z.string(), value: z.string() })).optional(),
      bearerTokenValue: z.string().optional().describe('e.g. "{{token}}" to set collection auth to Bearer'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  async ({ collectionId, variables, bearerTokenValue }) => {
    try {
      const { collection } = await postman(`/collections/${encodeURIComponent(collectionId)}`);
      if (variables?.length) {
        const vars = collection.variable ?? [];
        for (const v of variables) {
          const existing = vars.find((x) => x.key === v.key);
          if (existing) existing.value = v.value;
          else vars.push({ key: v.key, value: v.value });
        }
        collection.variable = vars;
      }
      if (bearerTokenValue) {
        collection.auth = { type: 'bearer', bearer: [{ key: 'token', value: bearerTokenValue, type: 'string' }] };
      }
      await postman(`/collections/${encodeURIComponent(collectionId)}`, {
        method: 'PUT',
        body: JSON.stringify({ collection }),
      });
      return ok({ updated: true, collectionId, variables: collection.variable, auth: collection.auth?.type });
    } catch (err) {
      return fail(err);
    }
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
console.error('postman-collection-server running on stdio');