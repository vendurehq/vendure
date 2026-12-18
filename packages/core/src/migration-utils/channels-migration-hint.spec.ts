import { QueryFailedError } from 'typeorm';
import { describe, expect, it } from 'vitest';

import { CHANNELS_MIGRATION_HINT, withChannelsMigrationHint } from './channels-migration-hint';

describe('withChannelsMigrationHint()', () => {
    it('adds the hint to a refusal to start', async () => {
        const refusal = withChannelsMigrationHint(() => Promise.reject(new Error('Run the helper first.')));
        await expect(refusal).rejects.toThrow(`Run the helper first.\n${CHANNELS_MIGRATION_HINT}`);
    });

    it('leaves a failed query as it is', async () => {
        const failure = new QueryFailedError('SELECT 1', [], new Error('connection lost'));
        const check = withChannelsMigrationHint(() => Promise.reject(failure));
        await expect(check).rejects.toBe(failure);
        expect(failure.message).not.toContain(CHANNELS_MIGRATION_HINT);
    });

    it('adds the hint once', async () => {
        const refusal = new Error(`Run the helper first.\n${CHANNELS_MIGRATION_HINT}`);
        await expect(withChannelsMigrationHint(() => Promise.reject(refusal))).rejects.toBe(refusal);
        expect(refusal.message.split(CHANNELS_MIGRATION_HINT)).toHaveLength(2);
    });

    it('resolves when the check passes', async () => {
        await expect(withChannelsMigrationHint(() => Promise.resolve())).resolves.toBeUndefined();
    });
});
