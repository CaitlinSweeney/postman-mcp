# Design: `sync_openapi` tool

**Status:** Approved (2026-12-03)

## Intent and why

Our company has no Postman workspace to download. The team builds the workspace from the repo's Swagger and OpenAPI specs. Today `import_openapi` creates a new collection on every run, so re-importing after a spec change leaves duplicates. We need a tool that imports specs from the repo and keeps each collection up to date in place.

## Goals

- Import one or more spec files into a workspace, creating a collection for each on the first run.
- On later runs, update the same collection in place so its id stays the same.
- Accept Swagger 2.0 files, converting them to OpenAPI 3 before import.
- Stay under the import endpoint's rate limit (10 requests per 10 seconds).

## Non-goals

- Creating collections without a spec.
- Syncing in the other direction (Postman to repo).
- Preserving manual edits made in Postman to a synced collection.

## Anti-goals

- Leaving duplicate collections behind after a sync, including when a sync fails partway through.
- Overwriting collection variables or auth that were set with `configure_collection`.

## Constraints

- The Postman import endpoint documents OpenAPI 3.0, 3.1, and 3.2 only. Swagger 2.0 must be converted first.
- The import endpoint is rate-limited to 10 requests per 10 seconds.
- `index.js` connects to stdio on import, so sync logic must live in a separate module to be testable.

## Approaches considered

1. **Update in place (chosen).** Each run imports the spec into a temporary collection, copies its request tree into the existing collection with a PUT, then deletes the temporary collection. The collection id stays the same. Trade-off: manual edits in Postman to that collection get overwritten, and request ids change on every sync.
2. **Create a new collection each run.** Simplest, but old copies pile up. Rejected.
3. **Ask before each sync.** Safer, but adds a round-trip to every run. Rejected by the user.

## Decisions

- **Mapping file.** A JSON file (default `postman-sync.json` in the working directory, overridable with `mapFile`) maps each spec path to its Postman collection uid. The first run creates the collection and records it.
- **Converter.** Swagger 2.0 files are converted with the `swagger2openapi` npm package. The user chose automatic conversion, which adds one dependency.
- **Updated contents.** On update, only the request tree (`item`) is copied from the new import. The existing collection's name, variables, auth, and scripts are kept.
- **Pacing.** Calls to the import endpoint are spaced at least 1.1 seconds apart.
- **Cleanup.** The temporary collection is deleted in a `finally` block, so a failed copy doesn't leave it behind.
- **Tests.** Node's built-in `node:test` runner, so no new test framework.

## Left to the builder

- Verifying that a PUT to `/collections/{id}` with a new `item` tree behaves as expected. This has not been confirmed against the live API and needs a manual check against a test workspace.
