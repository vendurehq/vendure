import type { CommandDefinition } from '@vendure/common/lib/command';

import { addDefinition } from '../commands/add/add.command.js';
import { addApiExtensionDefinition } from '../commands/add/api-extension/add-api-extension.command.js';
import { addCodegenDefinition } from '../commands/add/codegen/add-codegen.command.js';
import { addDashboardDefinition } from '../commands/add/dashboard/add-dashboard.command.js';
import { addEntityDefinition } from '../commands/add/entity/add-entity.command.js';
import { addJobQueueDefinition } from '../commands/add/job-queue/add-job-queue.command.js';
import { addPluginDefinition } from '../commands/add/plugin/create-new-plugin.command.js';
import { addServiceDefinition } from '../commands/add/service/add-service.command.js';
import { apiDefinition } from '../commands/api/api.command.js';
import { authDefinitions } from '../commands/auth/auth.command.js';
import { buildDefinition } from '../commands/build/build.command.js';
import { codemodDefinition } from '../commands/codemod/codemod.command.js';
import { commandsDefinition } from '../commands/commands/commands.command.js';
import { consoleDefinitions } from '../commands/console/console.command.js';
import { devDefinition } from '../commands/dev/dev.command.js';
import { devServerDefinitions } from '../commands/devserver/devserver.command.js';
import { doctorDefinition } from '../commands/doctor/doctor.command.js';
import { explainDefinition } from '../commands/explain/explain.command.js';
import { guideDefinition } from '../commands/guide/guide.command.js';
import { mcpInstallDefinition } from '../commands/mcp/install/mcp-install.command.js';
import { generateMigrationDefinition } from '../commands/migrate/generate-migration/generate-migration.command.js';
import { migrateDefinition } from '../commands/migrate/migrate.command.js';
import { revertMigrationDefinition } from '../commands/migrate/revert-migration/revert-migration.command.js';
import { runMigrationDefinition } from '../commands/migrate/run-migration/run-migration.command.js';
import { migrateUpgradeDefinitions } from '../commands/migrate/upgrade/upgrade.commands.js';
import { pluginsDefinitions } from '../commands/plugins/plugins.command.js';
import { schemaDefinition } from '../commands/schema/schema.command.js';
import { seedDefinition } from '../commands/seed/seed.command.js';
import { startDefinition } from '../commands/start/start.command.js';
import { storeCheckDefinition } from '../commands/store/check/store-check.command.js';
import { storeMergeDefinition } from '../commands/store/merge/store-merge.command.js';
import { superadminRestoreDefinition } from '../commands/superadmin/restore/superadmin-restore.command.js';

/**
 * The commands of `@vendure/cli` that are declared with `defineCommand`. The manifest build
 * writes them to `dist/vendure-commands.json`. The host loads this list only when a command runs.
 */
export const coreCommandDefinitions: CommandDefinition[] = [
    addDefinition,
    addApiExtensionDefinition,
    addCodegenDefinition,
    addDashboardDefinition,
    addEntityDefinition,
    addJobQueueDefinition,
    addPluginDefinition,
    addServiceDefinition,
    apiDefinition,
    ...authDefinitions,
    buildDefinition,
    codemodDefinition,
    commandsDefinition,
    ...consoleDefinitions,
    devDefinition,
    ...devServerDefinitions,
    doctorDefinition,
    explainDefinition,
    guideDefinition,
    mcpInstallDefinition,
    migrateDefinition,
    generateMigrationDefinition,
    revertMigrationDefinition,
    runMigrationDefinition,
    ...migrateUpgradeDefinitions,
    ...pluginsDefinitions,
    schemaDefinition,
    seedDefinition,
    startDefinition,
    storeCheckDefinition,
    storeMergeDefinition,
    superadminRestoreDefinition,
];
