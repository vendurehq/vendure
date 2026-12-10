import { CommandPaletteContext } from '@/vdb/providers/command-palette-context.js';
import * as React from 'react';

/**
 * @description
 * Returns a function that opens the ⌘K command palette, or `null` outside a
 * {@link CommandPaletteProvider}. Use it to open the palette from your own component, such
 * as a toolbar item that replaces the built-in `search` item.
 *
 * @docsCategory extensions-api
 * @docsPage CommandPalette
 * @since 4.0.0
 */
export function useOpenCommandPalette() {
    return React.useContext(CommandPaletteContext);
}
