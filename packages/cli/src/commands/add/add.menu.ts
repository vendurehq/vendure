import type { CommandDefinition } from '@vendure/common/lib/command';

import { addApiExtensionDefinition } from './api-extension/add-api-extension.command.js';
import { addCodegenDefinition } from './codegen/add-codegen.command.js';
import { addDashboardDefinition } from './dashboard/add-dashboard.command.js';
import { addEntityDefinition } from './entity/add-entity.command.js';
import { addJobQueueDefinition } from './job-queue/add-job-queue.command.js';
import { addPluginDefinition } from './plugin/create-new-plugin.command.js';
import { addServiceDefinition } from './service/add-service.command.js';

export interface MenuFeature {
    category: string;
    definition: CommandDefinition;
}

export const pluginFeature: MenuFeature = { category: 'Plugin', definition: addPluginDefinition };

/** What a plugin can get once it exists, in the order the menus offer them. */
export const pluginFeatures: MenuFeature[] = [
    { category: 'Plugin: Entity', definition: addEntityDefinition },
    { category: 'Plugin: Service', definition: addServiceDefinition },
    { category: 'Plugin: API', definition: addApiExtensionDefinition },
    { category: 'Plugin: Job Queue', definition: addJobQueueDefinition },
    { category: 'Plugin: Dashboard', definition: addDashboardDefinition },
    { category: 'Project: Codegen', definition: addCodegenDefinition },
];

/** The `vendure add` commands the menu offers, the plugin first. */
export const menuFeatures: MenuFeature[] = [pluginFeature, ...pluginFeatures];
