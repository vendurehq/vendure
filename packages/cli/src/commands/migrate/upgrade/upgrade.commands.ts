import type { CommandDefinition } from '@vendure/common/lib/command';

import { upgradeFinishDefinition } from './finish/upgrade-finish.command.js';
import { upgradeGenerateDefinition } from './generate/upgrade-generate.command.js';
import { upgradePreviewDefinition } from './preview/upgrade-preview.command.js';
import { upgradeRehearseDefinition } from './rehearse/upgrade-rehearse.command.js';
import { upgradeRunDefinition } from './run/upgrade-run.command.js';
import { upgradeStatusDefinition } from './status/upgrade-status.command.js';
import { upgradeVerifyDefinition } from './verify/upgrade-verify.command.js';

/**
 * The phases of `vendure migrate upgrade`, which takes a v3 database to v4, in the order they run.
 * Each phase is its own command, with the shared input of `upgrade-input.ts`.
 */
export const migrateUpgradeDefinitions: CommandDefinition[] = [
    upgradeStatusDefinition,
    upgradePreviewDefinition,
    upgradeGenerateDefinition,
    upgradeRunDefinition,
    upgradeVerifyDefinition,
    upgradeFinishDefinition,
    upgradeRehearseDefinition,
];
