# Workspace fixtures

`workspace-stream.vot` has 125 deterministic sky sources and five columns, derived from the lightweight catalog fixture. Its row count crosses CARTA's 50-row initial preview and later chunks so Workspace tests can check loaded-row persistence and plots that depend on hidden columns.

Regenerate with:

```sh
node test_data/workspaces/generate.mjs
```

Use it with `catalogs/catalog-image.fits`. Names are unique (`Source-0` through `Source-124`), Flux is 1 through 125, Size is 4, and every source is at RA 180.001 degrees, Dec -30.001 degrees. Workspace JSON fixtures and online responses are constructed per test in `tests/Workspace.spec.ts` so they cannot change an existing user's saved workspace. The selection-limit test generates its 100,001 rows in memory and does not store a large fixture on disk.
