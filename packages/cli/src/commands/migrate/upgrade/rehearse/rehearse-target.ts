import { CommandContext, ErrorResult, fail, isErrorResult } from '@vendure/common/lib/command';

import { configOfTarget } from '../upgrade-core.js';
import { databaseIdentity } from '../upgrade-database.js';
import { openUpgradeTarget, UpgradeTarget } from '../upgrade-target.js';
import { databaseUnreadable, dbUrlInvalid } from '../upgrade.errors.js';

import { isSameDatabase } from './same-database.js';
import { rehearseSameDatabase } from './upgrade-rehearse.errors.js';
import type { UpgradeRehearseInput } from './upgrade-rehearse.schema.js';

/** The copy of a rehearsal, open and read-only, with the project's config. */
export type RehearsalTarget = UpgradeTarget & { project: NonNullable<UpgradeTarget['project']> };

/**
 * Opens the copy of `--db-url` read-only, with the config of the project, and refuses it when it
 * is the database of the config. It compares the connection that the phases run migrations on,
 * which is the one of the config with the location of the URL, with the connection of the config
 * itself, before any connection opens. Nothing but the copy is ever opened: the configured
 * database is only compared by its options. The caller closes the connection.
 */
export async function openRehearsalTarget(
    input: UpgradeRehearseInput,
    ctx: Pick<CommandContext, 'cwd' | 'signal'>,
): Promise<RehearsalTarget | ErrorResult> {
    const target = await openUpgradeTarget(input, ctx, {
        configWithDbUrl: true,
        // Before any connection opens: the database of the config is never connected to
        beforeConnect: ({ configured, options, project: loaded }) => {
            if (!input.dbUrl) {
                return fail(dbUrlInvalid, { message: 'a rehearsal needs the copy to run on' });
            }
            if (!configured || !loaded) {
                return fail(databaseUnreadable, { message: 'the config of the project has no database' });
            }
            const used = configOfTarget({ config: loaded, connectionOptions: options }).dbConnectionOptions;
            return used === configured || isSameDatabase(configured, used, ctx.cwd)
                ? fail(rehearseSameDatabase, { database: describe(configured) })
                : undefined;
        },
    });
    if (isErrorResult(target)) {
        return target;
    }
    const { project } = target;
    if (!project) {
        await target.connection.close();
        return fail(databaseUnreadable, { message: 'the config of the project was not loaded' });
    }
    return { ...target, project };
}

/** The database of the options, as a short text without credentials. */
function describe(options: Parameters<typeof databaseIdentity>[0]): string {
    const { type, host, port, database, schema } = databaseIdentity(options);
    const server = host ? `${host}${port ? `:${port}` : ''}` : undefined;
    return [type, server, database, schema && `schema ${schema}`].filter(Boolean).join(', ');
}
