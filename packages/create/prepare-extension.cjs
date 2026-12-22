/**
 * Copies the files of a `CreateExtension` into create (see `src/create-extension.ts`). It is called
 * as `prepareExtension(createRoot, assetsDir)` when `assets/` is filled and before the sources are
 * compiled, so it can add files to `assets/` and to `src/extension/`. This build has no
 * implementation, so there is nothing to copy.
 */
module.exports = function prepareExtension() {};
