#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { syncOpenApi } from './sync.js';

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

// Destructive tools require an explicit confirm:true to avoid accidental data loss.
function requireConfirm(confirm, action) {
  if (!confirm) {
    throw new Error(`Refusing to ${action} without confirm: true. Re-run the tool call with confirm: true if you are sure.`);
  }
}

function simplifyItem(item) {
  if (Array.isArray(item.item)) {
    return { id: item.id, name: item.name, type: 'folder', item: item.item.map(simplifyItem) };
  }
  const url = typeof item.request?.url === 'string' ? item.request.url : item.request?.url?.raw;
  return { id: item.id, name: item.name, type: 'request', method: item.request?.method, url };
}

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
  'sync_openapi',
  {
    title: 'Sync OpenAPI specs into Postman collections',
    description:
      'Import spec files (or every spec file in a folder) into a workspace. The first run creates one collection per spec and records it in the map file. Later runs update that collection in place, so its id stays the same. Swagger 2.0 is converted automatically. Updating replaces the collection request tree, and any manual edits to it are overwritten. Paths must be absolute.',
    inputSchema: {
      workspaceId: z.string().describe('Target workspace id'),
      paths: z
        .array(z.string())
        .min(1)
        .describe('Absolute paths to spec files or folders. Folders are scanned for .json, .yaml and .yml files that are OpenAPI or Swagger specs.'),
      mapFile: z
        .string()
        .optional()
        .describe('Path to the sync map JSON. Defaults to postman-sync.json in the server working directory. Pass an absolute path to be explicit.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  async ({ workspaceId, paths, mapFile }) => {
    try {
      const results = await syncOpenApi({
        postman,
        workspaceId,
        paths,
        mapFile: mapFile ? resolve(mapFile) : resolve('postman-sync.json'),
        readFile,
        // Imports are limited to 10 requests per 10 seconds; keep them 1.1 s apart.
        pace: () => new Promise((r) => setTimeout(r, 1100)),
      });
      const out = ok(results);
      if (results.some((r) => !r.ok)) out.isError = true;
      return out;
    } catch (err) {
      return fail(err);
    }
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

server.registerTool(
  'get_collection',
  {
    title: 'Get Postman collection structure',
    description:
      'Fetch a collection and return a simplified folder/request tree (id, name, type, method/url for requests). Use this to find requestId/folderId values before calling update_request, delete_request, delete_folder, or create_folder.',
    inputSchema: {
      collectionId: z.string().describe('Collection id from list_collections'),
    },
    annotations: { readOnlyHint: true },
  },
  async ({ collectionId }) => {
    try {
      const { collection } = await postman(`/collections/${encodeURIComponent(collectionId)}`);
      return ok({
        id: collection.info?._postman_id ?? collectionId,
        name: collection.info?.name,
        item: (collection.item ?? []).map(simplifyItem),
      });
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  'create_folder',
  {
    title: 'Create folder in Postman collection',
    description:
      'Create a new folder inside an existing Postman collection. Use get_collection first to find the collection id and, if nesting, the parent folder id.',
    inputSchema: {
      collectionId: z.string().describe('Collection id from list_collections'),
      parentFolderId: z.string().optional().describe('Optional parent folder id; omit to create at the collection root'),
      name: z.string(),
      description: z.string().optional(),
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  async ({ collectionId, parentFolderId, name, description }) => {
    try {
      const body = { name, ...(description ? { description } : {}) };
      const qs = parentFolderId ? `?folder=${encodeURIComponent(parentFolderId)}` : '';
      const res = await postman(`/collections/${encodeURIComponent(collectionId)}/folders${qs}`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      return ok({ created: true, folderId: res?.data?.id, name: res?.data?.name, collection: collectionId });
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  'update_request',
  {
    title: 'Update request in Postman collection',
    description:
      'Replace an existing request in a Postman collection. This is a full replace, not a merge — provide the complete desired state (name, method, url, headers, body); anything omitted is not preserved from the existing request. Use get_collection first to find the requestId.',
    inputSchema: {
      collectionId: z.string(),
      requestId: z.string().describe('Request id from get_collection'),
      name: z.string(),
      method: z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']),
      url: z.string().describe('Full URL. Postman variables like {{baseUrl}}/tickets/{{id}} are allowed'),
      description: z.string().optional(),
      headers: z
        .array(z.object({ key: z.string(), value: z.string() }))
        .optional()
        .describe('Request headers'),
      jsonBody: z.string().optional().describe('Raw JSON request body as a string (for POST/PUT/PATCH)'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  async ({ collectionId, requestId, name, method, url, description, headers, jsonBody }) => {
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
      const res = await postman(
        `/collections/${encodeURIComponent(collectionId)}/requests/${encodeURIComponent(requestId)}`,
        { method: 'PUT', body: JSON.stringify(body) },
      );
      return ok({
        updated: true,
        requestId: res?.data?.id ?? requestId,
        name: res?.data?.name ?? name,
        collection: collectionId,
      });
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  'delete_request',
  {
    title: 'Delete request from Postman collection',
    description: 'Permanently delete a request from a collection. Requires confirm: true.',
    inputSchema: {
      collectionId: z.string(),
      requestId: z.string().describe('Request id from get_collection'),
      confirm: z.boolean().default(false).describe('Must be true to actually delete. Safety guard against accidental data loss.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  async ({ collectionId, requestId, confirm }) => {
    try {
      requireConfirm(confirm, `delete request ${requestId}`);
      await postman(
        `/collections/${encodeURIComponent(collectionId)}/requests/${encodeURIComponent(requestId)}`,
        { method: 'DELETE' },
      );
      return ok({ deleted: true, requestId, collection: collectionId });
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  'delete_folder',
  {
    title: 'Delete folder from Postman collection',
    description:
      'Permanently delete a folder from a collection, including all nested requests and subfolders. Requires confirm: true.',
    inputSchema: {
      collectionId: z.string(),
      folderId: z.string().describe('Folder id from get_collection'),
      confirm: z.boolean().default(false).describe('Must be true to actually delete. Safety guard against accidental data loss.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  async ({ collectionId, folderId, confirm }) => {
    try {
      requireConfirm(confirm, `delete folder ${folderId}`);
      await postman(
        `/collections/${encodeURIComponent(collectionId)}/folders/${encodeURIComponent(folderId)}`,
        { method: 'DELETE' },
      );
      return ok({ deleted: true, folderId, collection: collectionId });
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  'delete_collection',
  {
    title: 'Delete Postman collection',
    description: 'Permanently delete an entire collection and everything in it. This is irreversible. Requires confirm: true.',
    inputSchema: {
      collectionId: z.string().describe('Collection id from list_collections'),
      confirm: z.boolean().default(false).describe('Must be true to actually delete. Safety guard against accidental data loss.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  async ({ collectionId, confirm }) => {
    try {
      requireConfirm(confirm, `delete collection ${collectionId}`);
      await postman(`/collections/${encodeURIComponent(collectionId)}`, { method: 'DELETE' });
      return ok({ deleted: true, collectionId });
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  'list_environments',
  {
    title: 'List Postman environments',
    description: 'List Postman environments (id, uid, name). Call this first to find the environment id.',
    inputSchema: {
      workspaceId: z.string().optional().describe('Limit results to this workspace id'),
      nameContains: z.string().optional().describe('Case-insensitive filter on environment name'),
    },
    annotations: { readOnlyHint: true },
  },
  async ({ workspaceId, nameContains }) => {
    try {
      const qs = workspaceId ? `?workspace=${encodeURIComponent(workspaceId)}` : '';
      const { environments = [] } = await postman(`/environments${qs}`);
      const needle = nameContains?.toLowerCase();
      const rows = environments
        .filter((e) => !needle || e.name?.toLowerCase().includes(needle))
        .map((e) => ({ id: e.id, uid: e.uid, name: e.name }));
      return ok(rows);
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  'get_environment',
  {
    title: 'Get Postman environment variables',
    description: 'Fetch an environment and return its name and variables. Use list_environments first to find the environment id.',
    inputSchema: {
      environmentId: z.string().describe('Environment id from list_environments'),
    },
    annotations: { readOnlyHint: true },
  },
  async ({ environmentId }) => {
    try {
      const { environment } = await postman(`/environments/${encodeURIComponent(environmentId)}`);
      return ok({ id: environment.id, name: environment.name, variables: environment.values ?? [] });
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  'update_environment',
  {
    title: 'Update Postman environment variables',
    description:
      'Upsert variables into an existing environment by key (variables not mentioned are left unchanged) and optionally rename it. Use list_environments first to find the environment id.',
    inputSchema: {
      environmentId: z.string().describe('Environment id from list_environments'),
      name: z.string().optional().describe('Rename the environment'),
      variables: z
        .array(
          z.object({
            key: z.string(),
            value: z.string().default(''),
            type: z.enum(['default', 'secret']).default('default'),
          }),
        )
        .optional()
        .describe('Upserted by key; existing variables not mentioned here are left unchanged'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  async ({ environmentId, name, variables }) => {
    try {
      const { environment } = await postman(`/environments/${encodeURIComponent(environmentId)}`);
      if (variables?.length) {
        const values = environment.values ?? [];
        for (const v of variables) {
          const existing = values.find((x) => x.key === v.key);
          if (existing) {
            existing.value = v.value;
            existing.type = v.type;
          } else {
            values.push({ ...v, enabled: true });
          }
        }
        environment.values = values;
      }
      if (name) environment.name = name;
      await postman(`/environments/${encodeURIComponent(environmentId)}`, {
        method: 'PUT',
        body: JSON.stringify({ environment: { name: environment.name, values: environment.values } }),
      });
      return ok({ updated: true, id: environmentId, name: environment.name, variables: environment.values });
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  'delete_environment',
  {
    title: 'Delete Postman environment',
    description: 'Permanently delete an environment. Requires confirm: true.',
    inputSchema: {
      environmentId: z.string().describe('Environment id from list_environments'),
      confirm: z.boolean().default(false).describe('Must be true to actually delete. Safety guard against accidental data loss.'),
    },
    annotations: { readOnlyHint: false, destructiveHint: true },
  },
  async ({ environmentId, confirm }) => {
    try {
      requireConfirm(confirm, `delete environment ${environmentId}`);
      await postman(`/environments/${encodeURIComponent(environmentId)}`, { method: 'DELETE' });
      return ok({ deleted: true, environmentId });
    } catch (err) {
      return fail(err);
    }
  },
);

server.registerTool(
  'rewrite_collection_urls',
  {
    title: 'Rewrite a variable in all request URLs of a collection',
    description:
      'Replace every occurrence of one string (default "{{baseUrl}}") with another (e.g. "{{operationsUrl}}") throughout a collection, so each request URL uses the service variable directly. Bodies, headers and everything else are preserved.',
    inputSchema: {
      collectionId: z.string(),
      to: z.string().describe('Replacement, e.g. "{{operationsUrl}}"'),
      from: z.string().default('{{baseUrl}}'),
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
  },
  async ({ collectionId, to, from }) => {
    try {
      const { collection } = await postman(`/collections/${encodeURIComponent(collectionId)}`);
      const json = JSON.stringify(collection);
      const count = json.split(from).length - 1;
      const updated = JSON.parse(json.split(from).join(to));
      await postman(`/collections/${encodeURIComponent(collectionId)}`, {
        method: 'PUT',
        body: JSON.stringify({ collection: updated }),
      });
      return ok({ updated: true, collectionId, replaced: count, from, to });
    } catch (err) {
      return fail(err);
    }
  },
);

const transport = new StdioServerTransport();
await server.connect(transport);
console.error('postman-collection-server running on stdio');