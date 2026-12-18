import { QueryFailedError } from 'typeorm';

export const CHANNELS_MIGRATION_HINT =
    'On an upgrade from v3, call migrateChannelsFromV3() from the v4 migration: it runs every ' +
    'Channel data-migration helper in order. Preview it with "npx vendure migrate upgrade preview".';

/**
 * Runs a startup check of the Channel data migrations, and adds to its refusal to start the one
 * call which runs every Channel data-migration helper, and the command which previews it. A
 * failed query is not a refusal, so it is thrown as it is.
 *
 * @internal
 */
export async function withChannelsMigrationHint(check: () => Promise<void>): Promise<void> {
    try {
        await check();
    } catch (e: unknown) {
        if (
            e instanceof Error &&
            !(e instanceof QueryFailedError) &&
            !e.message.includes(CHANNELS_MIGRATION_HINT)
        ) {
            e.message += `\n${CHANNELS_MIGRATION_HINT}`;
        }
        throw e;
    }
}
