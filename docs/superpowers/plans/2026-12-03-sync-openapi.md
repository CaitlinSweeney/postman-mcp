# `sync_openapi` Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a `sync_openapi` MCP tool that imports repo spec files into a Postman workspace and updates each collection in place on later runs.

**Architecture:** Sync logic lives in new modules (`sync.js`, `convert.js`) that take the Postman request function as a parameter, so they can be tested without starting the stdio server. `index.js` only registers the tool and passes in its existing `postman` helper.

**Tech Stack:** Node 18+ ESM, `@modelcontextprotocol/sdk`, `zod`, new dependency `swagger2openapi` (Swagger 2.0 conversion), built-in `node:test` for tests.

**Spec:** `docs/superpowers/specs/2026-12-03-sync-openapi-design.md`

## Global Constraints

- Tool name: `sync_openapi`. Mapping file default: `postman-sync.json`, resolved against the working directory.
- Only new runtime dependency: `swagger2openapi`. No test framework beyond `node:test`.
- Calls to `POST /import/openapi` must be at least 1100 ms apart.
- Never use `console.log` in any server module; stdout is the protocol channel. Use `console.error`.
- Collection update keeps the existing collection's `info`, `variable`, `auth`, and `event`; only `item` is replaced.
- Commit steps apply only if the repo is a git repository. Run `git status` once in Task 1; if it fails, skip every commit step.

## Review Focus

- Mapped collection was deleted in Postman. Expected: sync recreates it from the spec and updates the map entry, without crashing.
- Mapping file is missing. Expected: treated as empty and created on first save. Mapping file is corrupt JSON. Expected: error that names the file, and no overwrite of it.
- Spec path doesn't exist or can't be read. Expected: that spec reports an error and the other specs still sync.
- YAML Swagger 2.0 file. Expected: converted to OpenAPI 3 before import, not sent raw.
- Folder contains non-spec JSON or YAML (for example `package.json`). Expected: skipped, not imported.
- Temporary import fails to copy into the existing collection. Expected: temporary collection is deleted, the existing collection and map are unchanged, and the error is returned.

Each line above has its test in the task that owns it (noted in brackets).

---

## File Structure

- Create: `sync.js`. Mapping file I/O, spec sync (create and update), folder expansion, orchestrator.
- Create: `convert.js`. Turns raw spec text into an import-ready `{ type, input }`, converting Swagger 2.0.
- Modify: `index.js`. Registers `sync_openapi`, nothing else.
- Modify: `package.json`. Adds `swagger2openapi` and a `test` script.
- Modify: `README.md`. Documents the tool.
- Create: `tests/*.test.js` and `tests/fixtures/`.

---

### Task 1: Mapping file load and save

**Files:**
- Create: `sync.js`
- Test: `tests/sync-map.test.js`
- Modify: `package.json` (add `"test": "node --test tests/"` to scripts)

**Interfaces:**
- Produces:
  - `loadMap(mapFile: string) -> Promise<Record<string, { id: string, name: string }>>`. Keys are absolute spec paths. Missing file returns `{}`. Corrupt JSON throws an Error whose message contains `mapFile`.
  - `saveMap(mapFile: string, map: Record<string, { id: string, name: string }>) -> Promise<void>`. Writes pretty-printed JSON.

- [ ] **Step 1: Write the failing tests**

Tests (in `tests/sync-map.test.js`, using a temp directory from `os.tmpdir()`):
- `loadMap returns {} when the file does not exist`
- `saveMap then loadMap round-trips the entries`
- `loadMap throws an error naming the file when the JSON is corrupt [Review Focus: map file corrupt]`
- `loadMap returns {} when the file is missing, and saveMap creates it [Review Focus: map file missing]`

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test tests/sync-map.test.js`
Expected: FAIL with "Cannot find module" for `sync.js`.

- [ ] **Step 3: Implement `loadMap` and `saveMap` in `sync.js`**

Use `readFile`/`writeFile` from `node:fs/promises`. Treat `ENOENT` as an empty map. Wrap `JSON.parse` failures in an Error that names `mapFile`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test tests/sync-map.test.js`
Expected: PASS, 4 tests.

- [ ] **Step 5: Verify repo state and commit (if git repo)**

Run: `git status` then, if a repository, `git add sync.js tests/sync-map.test.js package.json && git commit -m "feat: add sync map storage"`.

---

### Task 2: Convert raw spec text to an import-ready body

**Files:**
- Create: `convert.js`
- Create: `tests/fixtures/petstore-v2.json` (a minimal Swagger 2.0 document with one path and one definition)
- Create: `tests/fixtures/petstore-v2.yaml` (same content as YAML)
- Test: `tests/convert.test.js`
- Modify: `package.json` (dependency)

**Interfaces:**
- Consumes: nothing from earlier tasks.
- Produces: `prepareSpec(raw: string) -> Promise<{ type: 'json' | 'string', input: object | string }>`.
  - Swagger 2.0 (JSON or YAML) returns `type: 'json'` with an OpenAPI 3 object as `input`.
  - OpenAPI 3.x JSON returns `type: 'json'` with the parsed object, unchanged.
  - OpenAPI 3.x YAML returns `type: 'string'` with the raw text, unchanged.
- Also produces: `isSpecText(raw: string) -> boolean`. True when JSON has a top-level `openapi` or `swagger` key, or YAML text matches `/^(openapi|swagger):/m`. [Review Focus: non-spec JSON skipped]

- [ ] **Step 1: Install the converter**

Run: `npm install swagger2openapi`
Then run: `node -e "import('swagger2openapi').then(m => console.log(Object.keys(m)))"`
Expected: output includes `convertObj` and `convertYaml`. If not, look at the installed package's README and use the functions it actually exports; the rest of this task only depends on "convert Swagger 2 JSON object" and "convert Swagger 2 YAML string" behaviors.

- [ ] **Step 2: Write the failing tests**

- `prepareSpec converts a Swagger 2.0 JSON file to OpenAPI 3 (input.openapi starts with "3.")`
- `prepareSpec converts a Swagger 2.0 YAML file to OpenAPI 3 [Review Focus: YAML Swagger 2.0]`
- `prepareSpec passes OpenAPI 3.x JSON through as type json`
- `prepareSpec passes OpenAPI 3.x YAML through as type string`
- `isSpecText is false for a package.json-style object [Review Focus: non-spec JSON]`
- `isSpecText is true for OpenAPI 3 YAML`

- [ ] **Step 3: Run tests to verify they fail**

Run: `node --test tests/convert.test.js`
Expected: FAIL with "Cannot find module" for `convert.js`.

- [ ] **Step 4: Implement `convert.js`**

Try `JSON.parse` first. If it parses and `swagger === "2.0"`, call the JSON converter. If it doesn't parse and `/^swagger:\s*['"]?2\.0/m` matches, call the YAML converter. Use the converter's output `openapi` field as the object. Anything else passes through unchanged.

- [ ] **Step 5: Run tests to verify they pass**

Run: `node --test tests/convert.test.js`
Expected: PASS, 6 tests.

- [ ] **Step 6: Commit (if git repo)**

`git add convert.js tests/ package.json package-lock.json && git commit -m "feat: convert Swagger 2.0 specs before import"`

---

### Task 3: Create path (first sync of a spec)

**Files:**
- Modify: `sync.js`
- Test: `tests/sync-create.test.js`

**Interfaces:**
- Consumes: `prepareSpec` from Task 2; `loadMap`/`saveMap` from Task 1.
- Produces: `syncSpec({ postman, workspaceId, specPath, raw, map, pace }) -> Promise<{ specPath, ok: true, action: 'created' | 'updated', id } | { specPath, ok: false, error }>`.
  - `postman` is the injected `(path, init) => Promise<json>` function from `index.js`.
  - `pace` is `() => Promise<void>`, called before each import call.
  - Creating means: `POST /import/openapi?workspace={workspaceId}` with body `{ type, input, options: { parametersResolution: 'Example' } }`, then store `{ id, name }` in `map[specPath]`.
- Still to do in Task 4: the update branch. Task 3 only handles specs with no map entry.

- [ ] **Step 1: Write the failing tests** (fake `postman` that records calls, and a no-op `pace`)

- `syncSpec creates a collection and records it in the map when the spec is new`
- `syncSpec calls pace before the import request`
- `syncSpec returns ok: false with the error message when the import fails, and does not change the map`

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test tests/sync-create.test.js`
Expected: FAIL, `syncSpec` is not exported.

- [ ] **Step 3: Implement `syncSpec` for the create path**

Call `prepareSpec(raw)`, then `pace()`, then the import. Take the first entry of `res.collections`. Store `{ id, name }` on success only.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test tests/sync-create.test.js`
Expected: PASS, 3 tests.

- [ ] **Step 5: Commit (if git repo)**

`git add sync.js tests/sync-create.test.js && git commit -m "feat: create collections from specs on first sync"`

---

### Task 4: Update path (re-sync in place)

**Files:**
- Modify: `sync.js` (extend `syncSpec`)
- Test: `tests/sync-update.test.js`

**Interfaces:**
- Consumes: `syncSpec` from Task 3.
- Produces: `syncSpec` now also handles a spec whose `specPath` already exists in `map`:
  1. `pace()`, then import into a temporary collection and note its id (`tmpId`).
  2. `GET /collections/{tmpId}` and take its `collection.item`.
  3. `GET /collections/{existingId}` and take its full `collection`.
  4. `PUT /collections/{existingId}` with `{ collection: { ...existing, item: newItems } }`.
  5. `DELETE /collections/{tmpId}` in a `finally` block.
  - If step 3 returns 404 (`err.message` starts with `Postman API 404`), keep `tmpId` as the new collection: set `map[specPath] = { id: tmpId, name }`, skip steps 4 and 5, and report `action: 'created'`.
  - If step 4 fails, the map is unchanged and the error is returned with `ok: false`.

- [ ] **Step 1: Write the failing tests**

- `syncSpec updates the mapped collection in place: PUT goes to the existing id, keeps variable and auth, replaces item, and deletes the temp collection`
- `syncSpec deletes the temp collection and leaves the map unchanged when the PUT fails [Review Focus: copy fails]`
- `syncSpec recreates the mapping when the mapped collection is gone (404) [Review Focus: mapped collection deleted]`

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test tests/sync-update.test.js`
Expected: FAIL, the update assertions fail (the current code creates a new collection).

- [ ] **Step 3: Implement the update branch in `syncSpec`**

Follow the numbered steps in this task's Interfaces block exactly.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test tests/sync-update.test.js`
Expected: PASS, 3 tests.

- [ ] **Step 5: Commit (if git repo)**

`git add sync.js tests/sync-update.test.js && git commit -m "feat: update synced collections in place"`

---

### Task 5: Orchestrator and the `sync_openapi` tool

**Files:**
- Modify: `sync.js` (add `syncOpenApi` and folder expansion)
- Modify: `index.js` (register the tool, placed after `import_openapi`)
- Test: `tests/sync-orchestrator.test.js`

**Interfaces:**
- Consumes: `syncSpec`, `loadMap`, `saveMap`, `isSpecText`.
- Produces: `syncOpenApi({ postman, workspaceId, paths, mapFile, readFile, pace }) -> Promise<Array<result>>`.
  - Each entry in `paths` is a file or a folder. A folder expands to its direct children ending in `.json`, `.yaml`, or `.yml`. Folder children that fail `isSpecText` are skipped. Explicit file paths are always attempted.
  - Reads each file, calls `syncSpec`, and calls `saveMap` after every successful sync. Read errors become `{ ok: false }` results for that path.
- Tool `sync_openapi` in `index.js`:
  - Input: `workspaceId: string`, `paths: string[]` (min 1, absolute), `mapFile?: string` (defaults to `postman-sync.json` in the working directory).
  - Annotations: `readOnlyHint: false`, `destructiveHint: true`. Updating a collection replaces its request tree, so MCP clients should prompt.
  - Returns the results array. `isError: true` if any result failed, the same as `import_openapi`.

- [ ] **Step 1: Write the failing tests**

- `syncOpenApi expands a folder and skips non-spec files [Review Focus: non-spec file]`
- `syncOpenApi reports a missing file as an error and still syncs the other specs [Review Focus: unreadable path]`
- `syncOpenApi saves the map after each successful spec, so a later failure keeps earlier results`

- [ ] **Step 2: Run tests to verify they fail**

Run: `node --test tests/sync-orchestrator.test.js`
Expected: FAIL, `syncOpenApi` is not exported.

- [ ] **Step 3: Implement `syncOpenApi` and register the tool in `index.js`**

`index.js` change: `import { syncOpenApi } from './sync.js';` and a `server.registerTool('sync_openapi', {...}, handler)` block. The handler passes `postman` and a `pace` that waits 1100 ms. Use `readFile` (already imported in `index.js`) as the `readFile` argument.

- [ ] **Step 4: Run tests to verify they pass**

Run: `node --test tests/`
Expected: PASS for all test files.

- [ ] **Step 5: Smoke-test that the server starts**

Run: `POSTMAN_API_KEY=test node index.js`
Expected: stderr shows `postman-collection-server running on stdio`. Stop it with Ctrl-C.

- [ ] **Step 6: Commit (if git repo)**

`git add sync.js index.js tests/sync-orchestrator.test.js && git commit -m "feat: add sync_openapi tool"`

---

### Task 6: README and manual verification against a live workspace

**Files:**
- Modify: `README.md`

**Interfaces:**
- Consumes: the tool from Task 5.
- Produces: documentation. Also a manual check, which only the user can run because it needs their API key and a test workspace.

- [ ] **Step 1: Update the README**

- Change "exposes 17 tools" to 18.
- Add `sync_openapi` to a "Syncing from specs" table, with its inputs, `mapFile`, and the destructive-update warning.
- Note that Swagger 2.0 files are converted automatically and that calls to the import endpoint are paced.
- Add `postman-sync.json` to Configuration, and recommend committing it.

- [ ] **Step 2: Manual check (user-run, against a test workspace)**

1. Run `sync_openapi` with a test workspace id and a repo spec folder. Expected: one collection per spec, `postman-sync.json` created.
2. Change one endpoint in a spec and run again. Expected: the same collection id in Postman, the new endpoint present, no duplicate collection.
3. Confirm the update in step 2 really works. This is the one unverified assumption: a PUT to `/collections/{id}` with a new `item` tree. If Postman rejects it or drops requests, stop and report back before going further.
4. Run once with a Swagger 2.0 file. Expected: it imports and the requests are present.

- [ ] **Step 3: Commit (if git repo)**

`git add README.md && git commit -m "docs: document sync_openapi"`
