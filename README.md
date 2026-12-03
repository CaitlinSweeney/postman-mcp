# Postman Collection MCP Server

A [Model Context Protocol](https://modelcontextprotocol.io) (MCP) server that lets AI assistants (Cursor, Claude Desktop, Claude Code, etc.) manage your Postman workspaces, collections, requests, and environments through the [Postman API](https://www.postman.com/postman/postman-public-workspace/documentation/i2uqzpp/postman-api).

Instead of clicking through Postman, you can ask your assistant things like:

- "Import `./openapi.yaml` into my *Payments* workspace."
- "Add a `POST /tickets` request to the *Support API* collection."
- "Create a `staging` environment with `baseUrl` and a secret `token`."
- "Replace `{{baseUrl}}` with `{{operationsUrl}}` in every request of this collection."

## Features

The server runs over **stdio** and exposes 19 tools.

### Workspaces

| Tool | Description |
|------|-------------|
| `list_workspaces` | List workspaces (id, name, type), optionally filtered by name. |
| `create_workspace` | Create a `personal` or `team` workspace. |

### Collections

| Tool | Description |
|------|-------------|
| `list_collections` | List collections, optionally filtered by workspace or name. Use this first to find a collection id. |
| `get_collection` | Return a simplified folder/request tree (ids, names, methods, URLs). Use it to find `requestId` / `folderId` values. |
| `import_openapi` | Import one or more local OpenAPI/Swagger files (JSON or YAML) into a workspace; each becomes a collection. Paths must be absolute. |
| `configure_collection` | Set or overwrite collection-level variables and optionally set Bearer auth (e.g. `{{token}}`). Other content is untouched. |
| `rewrite_collection_urls` | Replace a string (default `{{baseUrl}}`) with another across all request URLs in a collection. |
| `delete_collection` | Permanently delete a collection. **Requires `confirm: true`.** |

### Folders and requests

| Tool | Description |
|------|-------------|
| `create_folder` | Create a folder at the collection root or nested inside another folder. |
| `add_request_to_collection` | Add an HTTP request (method, URL, headers, JSON body) to a collection or folder. |
| `update_request` | Fully replace an existing request. This is a replace, not a merge, so send the complete desired state. |
| `delete_request` | Permanently delete a request. **Requires `confirm: true`.** |
| `delete_folder` | Permanently delete a folder and everything in it. **Requires `confirm: true`.** |

### Environments

| Tool | Description |
|------|-------------|
| `list_environments` | List environments, optionally filtered by workspace or name. |
| `get_environment` | Return an environment's name and variables. |
| `create_environment` | Create an environment with variables (`default` or `secret`). |
| `update_environment` | Upsert variables by key and optionally rename. Variables not mentioned are left unchanged. |
| `delete_environment` | Permanently delete an environment. **Requires `confirm: true`.** |

### Syncing from specs

| Tool | Description |
|------|-------------|
| `sync_openapi` | Import spec files (or every spec in a folder) into a workspace. The first run creates one collection per spec. Later runs update that collection in place, so its id stays the same. Swagger 2.0 files are converted automatically. |

`sync_openapi` takes a `workspaceId`, absolute `paths` to spec files or folders, and an optional `mapFile`. Folders are scanned for `.json`, `.yaml` and `.yml` files that are OpenAPI or Swagger specs; other files are skipped. Calls to the Postman import endpoint are spaced 1.1 seconds apart to stay under its rate limit.

**Updating replaces the collection's request tree.** Manual edits made in Postman to a synced collection are overwritten by the next sync. Collection variables, auth and scripts are kept.

### Safety

- All destructive tools (`delete_*`) refuse to run unless `confirm: true` is passed, and are annotated `destructiveHint: true` so MCP clients can prompt you.
- `sync_openapi` does not require `confirm`, but it is annotated `destructiveHint: true` because updating replaces request trees.
- Read-only tools are annotated `readOnlyHint: true`.
- Postman API errors are returned as tool errors (not crashes) so the assistant can read them and adjust.

## Requirements

- Node.js 18+ (uses the built-in `fetch`; ES modules)
- A Postman API key. Create one at [Postman Settings → API keys](https://go.postman.co/settings/me/api-keys).

## Installation

```bash
git clone <this-repo-url>
cd postman-mcp
npm install
```

## Configuration

The server is configured with environment variables:

| Variable | Required | Description |
|----------|----------|-------------|
| `POSTMAN_API_KEY` | Yes | Your Postman API key. The server exits on startup if it is missing. |
| `POSTMAN_API_BASE` | No | API base URL. Defaults to `https://api.postman.com`. Use `https://api.eu.postman.com` for EU data region accounts. |

Pass these in your MCP client's `env` block (see below). Don't commit your API key. `.env` is already git-ignored.

### Sync map file

`sync_openapi` records which collection each spec maps to in a JSON file (default `postman-sync.json`). Keys are the workspace id plus the spec path relative to the map file (for example `ws-123::specs/payments.yaml`), and values are `{ id, name }`.

- The default location is the server's working directory, which MCP clients don't always set to your repo. Pass an absolute `mapFile` to be explicit.
- Commit this file to your repo, next to the specs, so every teammate's syncs update the same collections. Keep the map file at the same place in the repo as the specs it describes, because the keys are relative to it.

## Usage

### Add it to your MCP client

Add an entry like this to your client's MCP config, using the absolute path to `index.js`.

**Cursor** (`~/.cursor/mcp.json` or `.cursor/mcp.json`) and **Claude Desktop** (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "postman": {
      "command": "node",
      "args": ["/absolute/path/to/postman-mcp/index.js"],
      "env": {
        "POSTMAN_API_KEY": "PMAK-your-key-here"
      }
    }
  }
}
```

**Claude Code:**

```bash
claude mcp add postman --env POSTMAN_API_KEY=PMAK-your-key-here -- node /absolute/path/to/postman-mcp/index.js
```

Restart or reload the client, and the tools above will be available to the assistant.

### Typical workflows

**Import an API spec and set it up**

1. `list_workspaces` (or `create_workspace`) to get a workspace id.
2. `import_openapi` with the workspace id and absolute path(s) to your spec file(s).
3. `create_environment` with `baseUrl` and `token` variables.
4. `configure_collection` to set `baseUrl` and Bearer auth to `{{token}}`.

**Edit an existing collection**

1. `list_collections` to find the collection id.
2. `get_collection` to see folders/requests and their ids.
3. `create_folder`, `add_request_to_collection`, or `update_request` as needed.

**Keep collections in sync with repo specs**

1. `list_workspaces` to get the workspace id.
2. `sync_openapi` with the workspace id, the absolute path to your spec folder, and an absolute `mapFile` path.
3. After a spec changes, run `sync_openapi` again. The same collections are updated in place.

### Running manually

```bash
POSTMAN_API_KEY=PMAK-your-key-here npm start
```

The server communicates over stdio, so running it directly will just print `postman-collection-server running on stdio` to stderr and wait for MCP messages. To try it interactively, use the [MCP Inspector](https://github.com/modelcontextprotocol/inspector):

```bash
POSTMAN_API_KEY=PMAK-your-key-here npx @modelcontextprotocol/inspector node index.js
```

## Development notes

- `index.js` registers the tools. Sync logic lives in `sync.js` and `convert.js`, so it can be tested without starting the server.
- Tests use Node's built-in test runner: `npm test`.
- With stdio transport, **stdout is the protocol channel**. Never use `console.log()`; use `console.error()` for debugging.
- Built with [`@modelcontextprotocol/sdk`](https://www.npmjs.com/package/@modelcontextprotocol/sdk) and [`zod`](https://www.npmjs.com/package/zod) for input validation.
