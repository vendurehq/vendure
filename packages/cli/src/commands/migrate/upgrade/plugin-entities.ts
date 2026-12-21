import { UPGRADE_ENTITY_SHAPES, UPGRADE_ENTITY_SKIP } from '@vendure/common/lib/upgrade-steps';
import { z } from 'zod';

import { MAPPING_FILE_NAME } from '../../codemod/channels/mapping-file.js';

import { DECISIONS_FILE_NAME } from './decisions-file.js';

/** The entities of the entity mapping of the upgrade, in the output of `status` and `preview`. */
export const pluginEntitiesSchema = z
    .array(
        z.object({
            entity: z.string().describe('The class name of the entity'),
            shape: z
                .enum([...UPGRADE_ENTITY_SHAPES, UPGRADE_ENTITY_SKIP])
                .describe(
                    `The v4 shape, or ${UPGRADE_ENTITY_SKIP}: the entity mapping of the project skips the entity, ` +
                        'and the upgrade leaves its join table and rows as they are',
                ),
            channelJoinTable: z
                .string()
                .describe('The v3 join table that the upgrade migrates, or leaves as it is when skipped'),
            source: z
                .enum(['project', 'package'])
                .describe(
                    `project: the entity mapping of the project (${DECISIONS_FILE_NAME} or ${MAPPING_FILE_NAME}). ` +
                        'package: "vendure.upgrade.entities" in the package.json of a dependency',
                ),
            package: z
                .string()
                .optional()
                .describe(
                    'The package that declares it. For a skipped entity, the package whose declaration is skipped',
                ),
            version: z.string().optional(),
        }),
    )
    .describe(
        'The plugin entities that the upgrade migrates from their v3 Channels join table, with their v4 shape ' +
            'and who declared it, and those that it skips. The entity mapping of the project wins over the packages',
    );

export type PluginEntitiesOutput = z.infer<typeof pluginEntitiesSchema>;

/** The plugin entities of the upgrade as lines, with who declared each. */
export function formatPluginEntities(entities: PluginEntitiesOutput): string[] {
    if (!entities.length) {
        return [];
    }
    return [
        'Plugin entities:',
        ...entities.map(e =>
            e.shape === UPGRADE_ENTITY_SKIP
                ? `  ${e.entity}: skipped by the entity mapping of the project, ${e.channelJoinTable} is left as it is` +
                  (e.package ? ` (declared by ${e.package})` : '')
                : `  ${e.entity}: ${e.shape} (${e.channelJoinTable}), ` +
                  (e.source === 'package'
                      ? `declared by ${e.package}`
                      : 'from the entity mapping of the project'),
        ),
    ];
}
