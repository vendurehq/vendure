import type { SeedPack } from '@vendure/core';

/** A seed pack that is part of the CLI. */
export interface CliSeedPack {
    name: string;
    /**
     * Loads the pack. It gets the project's `@vendure/core`, whose services it must use: the CLI
     * does not depend on that package.
     */
    load(core: typeof import('@vendure/core')): Promise<SeedPack> | SeedPack;
}

/**
 * The packs that a reference with the source `{type: 'cli'}` can name. None is available yet: every
 * pack comes from a package.
 */
export const CLI_SEED_PACKS: CliSeedPack[] = [];
