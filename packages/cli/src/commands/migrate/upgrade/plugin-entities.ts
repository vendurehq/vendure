import { UPGRADE_ENTITY_SHAPES } from '@vendure/common/lib/upgrade-steps';
import { z } from 'zod';

import { MAPPING_FILE_NAME } from '../../codemod/channels/mapping-file.js';

import { DECISIONS_FILE_NAME } from './decisions-file.js';

/** The entities of the entity mapping of the upgrade, in the output of `status` and `preview`. */
export const pluginEntitiesSchema = z
    .array(
        z.object({
            entity: z.string().describe('The class name of the entity'),
            shape: z.enum(UPGRADE_ENTITY_SHAPES),
            channelJoinTable: z.string().describe('The v3 join table that the upgrade migrates'),
            source: z
                .enum(['project', 'package'])
                .describe(
                    `project: the entity mapping of the project (${DECISIONS_FILE_NAME} or ${MAPPING_FILE_NAME}). ` +
                        'package: "vendure.upgrade.entities" in the package.json of a dependency',
                ),
            package: z.string().optional().describe('The package that declares it'),
            version: z.string().optional(),
        }),
    )
    .describe(
        'The plugin entities that the upgrade migrates from their v3 Channels join table, with their v4 shape ' +
            'and who declared it. The entity mapping of the project wins over the packages',
    );

export type PluginEntitiesOutput = z.infer<typeof pluginEntitiesSchema>;

/** The plugin entities of the upgrade as lines, with who declared each. */
export function formatPluginEntities(entities: PluginEntitiesOutput): string[] {
    if (!entities.length) {
        return [];
    }
    return [
        'Plugin entities:',
        ...entities.map(
            e =>
                `  ${e.entity}: ${e.shape} (${e.channelJoinTable}), ` +
                (e.source === 'package'
                    ? `declared by ${e.package}`
                    : 'from the entity mapping of the project'),
        ),
    ];
}
