import { VendurePlugin } from '@vendure/core';

/** E2E-only plugin that adds a source of live results to the ⌘K command palette. */
@VendurePlugin({
    dashboard: './command-palette-test-dashboard/index.tsx',
})
export class CommandPaletteTestPlugin {}
