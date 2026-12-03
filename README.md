# Postman Collection MCP Server

A [Model Context Protocol](https://modelcontextprotocol.io) (MCP) server that lets AI assistants (Cursor, Claude Desktop, Claude Code, etc.) manage your Postman workspaces, collections, requests, and environments through the [Postman API](https://www.postman.com/postman/postman-public-workspace/documentation/i2uqzpp/postman-api).

Instead of clicking through Postman, you can ask your assistant things like:

- "Import `./openapi.yaml` into my *Payments* workspace."
- "Add a `POST /tickets` request to the *Support API* collection."
- "Create a `staging` environment with `baseUrl` and a secret `token`."
- "Replace `{{baseUrl}}` with `{{operationsUrl}}` in every request of this collection."

## Features

The server runs over **stdio** and exposes 17 tools.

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

### Safety

- All destructive tools (`delete_*`) refuse to run unless `confirm: true` is passed, and are annotated `destructiveHint: true` so MCP clients can prompt you.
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

### Running manually

```bash
POSTMAN_API_KEY=PMAK-your-key-here npm start
```

The server communicates over stdio, so running it directly will just print `postman-collection-server running on stdio` to stderr and wait for MCP messages. To try it interactively, use the [MCP Inspector](https://github.com/modelcontextprotocol/inspector):

```bash
POSTMAN_API_KEY=PMAK-your-key-here npx @modelcontextprotocol/inspector node index.js
```

## Development notes

- The entire server lives in `index.js`.
- With stdio transport, **stdout is the protocol channel**. Never use `console.log()`; use `console.error()` for debugging.
- Built with [`@modelcontextprotocol/sdk`](https://www.npmjs.com/package/@modelcontextprotocol/sdk) and [`zod`](https://www.npmjs.com/package/zod) for input validation.
