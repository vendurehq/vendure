import {
    registerCommandPaletteItem,
    registerCommandPaletteSource,
} from '../../command-palette/command-palette-extensions.js';
import {
    DashboardCommandPaletteItemDefinition,
    DashboardCommandPaletteSourceDefinition,
} from '../types/command-palette.js';

export function registerCommandPaletteExtensions(
    items?: DashboardCommandPaletteItemDefinition[],
    sources?: DashboardCommandPaletteSourceDefinition[],
) {
    for (const item of items ?? []) {
        registerCommandPaletteItem(item);
    }
    for (const source of sources ?? []) {
        registerCommandPaletteSource(source);
    }
}
