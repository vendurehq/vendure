import { log, spinner } from '@clack/prompts';
import { SourceFile } from 'ts-morph';

import { FlagCollector } from '../shared/flag-collector.js';
import { findGraphqlFiles } from '../shared/graphql-templates.js';
import { LoadedProject, loadProject } from '../shared/load-project.js';
import { transformFiles } from '../shared/transform-files.js';

import { transformFindOptions } from './transforms/find-options.js';
import { transformGraphqlFile, transformGraphqlTemplates } from './transforms/graphql-documents.js';
import { flagRemovedUsages } from './transforms/removed-usages.js';
import {
    flagRoleAssignmentInputs,
    transformRoleAssignmentPairs,
} from './transforms/role-assignment-pairs.js';

export const FLAG_PREFIX = '// TODO(vendure-v4):';

/**
 * Updates a project for the v4 role assignment model, where `User.roles` and `Role.channels`
 * are replaced by `RoleAssignment` rows of (user, role, scope), the scope being global, a Store
 * or a Seller.
 *
 * Mechanical edits are applied:
 * - GraphQL documents (`.graphql` files, `gql` / `graphql` templates): `channels` is removed from
 *   Role selections and `channelIds` from inline `createRole` / `updateRole` inputs.
 * - TypeORM and Vendure `relations` options: `User.roles`, `Role.channels`, `Role.channel` and
 *   `RoleAssignment.channel` paths are removed.
 * - `RoleAssignmentPair` objects of the interim v4 shape, `{ roleId, channelId }`, become
 *   `{ roleId, scope: { storeId: channelId, sellerId: null } }`: the Store of a Channel has its id.
 *
 * Code whose replacement depends on intent, such as reading `user.roles`, is marked with a
 * `// TODO(vendure-v4):` comment naming the replacement. Running the codemod twice adds nothing.
 *
 * @param targetPath — Optional absolute path to the project directory.
 *                     If omitted, uses the current working directory.
 */
export async function roleAssignmentsMigration(targetPath?: string) {
    const s = spinner();
    s.start('Analyzing project...');

    let loaded: LoadedProject;
    try {
        loaded = loadProject(targetPath);
    } catch (e: unknown) {
        s.stop('Failed to initialize project');
        throw e;
    }
    const { project, projectDir, tsConfigPath, sourceFiles } = loaded;
    const graphqlFiles = await findGraphqlFiles(projectDir);
    s.stop(
        `Found ${sourceFiles.length} TypeScript and ${graphqlFiles.length} GraphQL files (using ${tsConfigPath})`,
    );

    let totalChanges = 0;
    let totalFlags = 0;
    let filesChanged = 0;

    for (const filePath of graphqlFiles) {
        try {
            const changes = await transformGraphqlFile(filePath);
            if (changes > 0) {
                totalChanges += changes;
                filesChanged++;
                log.info(`Updated: ${filePath} (${changes} changes)`);
            }
        } catch (e: unknown) {
            const message = e instanceof Error ? e.message : String(e);
            log.warn(`Error processing ${filePath}: ${message}`);
        }
    }

    // A file whose transform throws is restored, so a half-done transform is never saved
    for (const { sourceFile, result, error } of transformFiles(sourceFiles, transformSourceFile)) {
        const filePath = sourceFile.getFilePath();
        if (!result) {
            const message = error instanceof Error ? error.message : String(error);
            log.warn(`Error processing ${filePath}: ${message}. The file was left unchanged.`);
            continue;
        }
        const { changes, flagged } = result;
        if (changes + flagged > 0) {
            totalChanges += changes;
            totalFlags += flagged;
            filesChanged++;
            log.info(`Updated: ${filePath} (${changes} changes, ${flagged} flagged)`);
        }
    }

    if (totalChanges + totalFlags === 0) {
        log.info(
            'Nothing to change. Places flagged on an earlier run are marked "TODO(vendure-v4)" until updated by hand.',
        );
        return;
    }
    const saveSpinner = spinner();
    saveSpinner.start('Saving changes...');
    await project.save();
    saveSpinner.stop(`Done! ${totalChanges} changes across ${filesChanged} files`);
    if (totalFlags > 0) {
        log.warn(`${totalFlags} places need a manual update. Search for "TODO(vendure-v4)" to find them.`);
    }
}

/**
 * Runs the transforms on one file: edits first, then flags, so the flagged positions are final.
 */
export function transformSourceFile(sourceFile: SourceFile): { changes: number; flagged: number } {
    const flags = new FlagCollector(sourceFile, FLAG_PREFIX);
    let changes = transformGraphqlTemplates(sourceFile);
    changes += transformRoleAssignmentPairs(sourceFile);
    changes += transformFindOptions(sourceFile, flags);
    flagRemovedUsages(sourceFile, flags);
    flagRoleAssignmentInputs(sourceFile, flags);
    return { changes, flagged: flags.apply() };
}
