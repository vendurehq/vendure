import type { StoreMergePreview } from '@vendure/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { runCommandInHarness } from '../../../command-host/__tests__/command-harness.js';
import { consentDigest } from '../../../command-host/digest.js';

import { storeMergeDefinition } from './store-merge.command.js';
import { mergeFailed } from './store-merge.errors.js';
import { formatStoreMerge } from './store-merge.render.js';
import { output } from './store-merge.schema.js';

const previewStoreMergeOfDatabase = vi.hoisted(() => vi.fn());
const mergeStoresOfDatabase = vi.hoisted(() => vi.fn());
const projectConfig = vi.hoisted(() => ({ dbConnectionOptions: { type: 'sqljs' } }));

vi.mock('../../migrate/migration-project.js', () => ({
    openMigrationProject: () =>
        Promise.resolve({ config: projectConfig, configPath: '/project/vendure-config.ts' }),
    describeDatabase: () => ({ type: 'sqljs' }),
}));

vi.mock('../../../shared/project-core.js', () => ({
    requireProjectCore: () => ({ previewStoreMergeOfDatabase, mergeStoresOfDatabase }),
    withCoreRunningInCli: (fn: () => Promise<unknown>) => fn(),
}));

const preview: StoreMergePreview = {
    mode: 'markets',
    target: 'de',
    sources: ['at'],
    applied: false,
    blocking: [],
    roleAssignments: {
        moved: 1,
        duplicates: 1,
        widened: [{ user: 'API key "integration"', role: 'integration', from: 'at' }],
    },
    markets: [{ code: 'at', from: 'at', currencyCode: 'EUR' }],
    salesChannels: [
        { code: 'de', token: 'de-token', from: 'de', defaultMarket: 'de', allowedMarkets: ['de'] },
        { code: 'at', token: 'at-token', from: 'at', defaultMarket: 'at', allowedMarkets: ['at'] },
    ],
    catalog: {
        globalCatalog: 'ALL_EXCEPT',
        rows: { moved: 2, duplicates: 1, written: 0, changed: 0 },
        exclusions: {
            marketProducts: 1,
            marketVariants: 0,
            salesChannelProducts: 0,
            salesChannelVariants: 0,
        },
        widenedCollections: ['sale'],
    },
    priceLists: [
        {
            code: 'base-eur',
            from: 'at',
            currencyCode: 'EUR',
            action: 'market-limited',
            movedAs: 'at-base-eur',
            markets: ['at'],
        },
    ],
    promotions: [{ name: 'welcome', couponCode: 'WELCOME', stores: ['de', 'at'], removed: 1 }],
    shippingMethods: [{ code: 'at-shipping', from: 'at', action: 'moved' }],
    paymentMethods: [{ code: 'at-payment', from: 'at', action: 'limited-to-markets', markets: ['at'] }],
    stockLocations: [{ market: 'at', locations: ['EU Warehouse'] }],
    customers: { moved: 1, duplicates: 0 },
    orders: { at: 2 },
    settings: { moved: 0, conflicts: [{ key: 'theme', scope: 'channel:3' }] },
    storeSettingDifferences: [{ store: 'at', field: 'outOfStockThreshold', value: 2, target: 0 }],
    rowsChanged: { market: 1 },
    removedStores: ['at'],
    notes: ['Restart the servers and workers, which cache the Stores and their SalesChannels.'],
};

const input = { into: 'de', store: ['at'], as: 'markets' };

/** The preview the run asks for consent to */
const consented = (merge: StoreMergePreview) =>
    consentDigest('mergeStores', {
        action: 'Merge the Stores',
        config: '/project/vendure-config.ts',
        database: { type: 'sqljs' },
        merge,
    });

describe('vendure store merge', () => {
    beforeEach(() => {
        previewStoreMergeOfDatabase.mockReset().mockResolvedValue(preview);
        mergeStoresOfDatabase.mockReset().mockResolvedValue({ ...preview, applied: true });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('previews by default, and writes nothing', async () => {
        const { envelope, exitCode } = await runCommandInHarness(storeMergeDefinition, input);
        expect(exitCode).toBe(0);
        expect(envelope.status).toBe('ok');
        expect(output.parse(envelope.output)).toEqual(preview);
        expect(previewStoreMergeOfDatabase).toHaveBeenCalledWith(projectConfig, {
            target: 'de',
            sources: ['at'],
            mode: 'markets',
        });
        expect(mergeStoresOfDatabase).not.toHaveBeenCalled();
    });

    it('passes --as sales-channels as the salesChannels mode', async () => {
        await runCommandInHarness(storeMergeDefinition, { ...input, as: 'sales-channels' });
        expect(previewStoreMergeOfDatabase).toHaveBeenCalledWith(projectConfig, {
            target: 'de',
            sources: ['at'],
            mode: 'salesChannels',
        });
    });

    it('asks for consent to the preview before it merges', async () => {
        const { envelope } = await runCommandInHarness(storeMergeDefinition, { ...input, apply: true });
        expect(envelope.status).toBe('incomplete');
        expect(envelope.needs).toEqual([
            expect.objectContaining({
                kind: 'consent',
                consent: 'mergeStores',
                digest: consented(preview),
            }),
        ]);
        expect(mergeStoresOfDatabase).not.toHaveBeenCalled();
    });

    it('merges with the consent, and tells the core which preview it was given for', async () => {
        const { envelope, exitCode } = await runCommandInHarness(storeMergeDefinition, {
            ...input,
            apply: true,
            mergeStores: consented(preview),
        });
        expect(exitCode).toBe(0);
        expect(envelope.output).toEqual({ ...preview, applied: true });
        expect(mergeStoresOfDatabase).toHaveBeenCalledWith(projectConfig, {
            target: 'de',
            sources: ['at'],
            mode: 'markets',
            expectedPreview: preview,
        });
    });

    it('previews once, and commits the preview which the consent was given to', async () => {
        const later = { ...preview, orders: { at: 1 } };
        previewStoreMergeOfDatabase.mockResolvedValueOnce(preview).mockResolvedValue(later);
        await runCommandInHarness(storeMergeDefinition, {
            ...input,
            apply: true,
            mergeStores: consented(preview),
        });
        expect(previewStoreMergeOfDatabase).toHaveBeenCalledTimes(1);
        expect(mergeStoresOfDatabase).toHaveBeenCalledWith(
            projectConfig,
            expect.objectContaining({ expectedPreview: preview }),
        );
    });

    it('asks again when the preview changed since the consent', async () => {
        const stale = consented({ ...preview, orders: { at: 1 } });
        const { envelope } = await runCommandInHarness(storeMergeDefinition, {
            ...input,
            apply: true,
            mergeStores: stale,
        });
        expect(envelope.status).toBe('incomplete');
        expect(mergeStoresOfDatabase).not.toHaveBeenCalled();
    });

    it('fails with the blockers, and never merges', async () => {
        const blocked = {
            ...preview,
            blocking: [{ code: 'pool-differs', message: 'The Store "at" is on another CustomerPool' }],
        };
        previewStoreMergeOfDatabase.mockResolvedValue(blocked);
        const { envelope, exitCode } = await runCommandInHarness(storeMergeDefinition, {
            ...input,
            apply: true,
        });
        expect(envelope.status).toBe('failed');
        expect(exitCode).not.toBe(0);
        expect(envelope.output).toEqual(blocked);
        expect(mergeStoresOfDatabase).not.toHaveBeenCalled();
        expect(formatStoreMerge(blocked)).toEqual([
            'Merge at into the Markets of de',
            'It cannot be merged:',
            '  The Store "at" is on another CustomerPool',
        ]);
    });

    it('reports a failed merge', async () => {
        mergeStoresOfDatabase.mockRejectedValue(new Error('the data changed'));
        const { envelope, exitCode } = await runCommandInHarness(storeMergeDefinition, {
            ...input,
            apply: true,
            mergeStores: consented(preview),
        });
        expect(envelope.error?.code).toBe(mergeFailed.code);
        expect(envelope.error?.message).toContain('the data changed');
        expect(exitCode).toBe(mergeFailed.exit);
    });

    it('requires the target, a source and the mode', async () => {
        const { envelope } = await runCommandInHarness(storeMergeDefinition, {});
        expect(envelope.status).toBe('incomplete');
        expect(envelope.needs?.map(n => n.kind)).toContain('input');
        expect(previewStoreMergeOfDatabase).not.toHaveBeenCalled();
    });

    it('renders the preview as lists', () => {
        expect(formatStoreMerge(preview)).toEqual([
            'Merge at into the Markets of de',
            'Role assignments which widen (they see every merged Store):',
            '  API key "integration": integration, from at',
            '  1 moved, 1 dropped as the target has them',
            'Markets:',
            '  at (at, EUR): moved',
            'Tokens (every one opens the target Store):',
            '  de-token: SalesChannel de from de, default Market de, limited to de',
            '  at-token: SalesChannel at from at, default Market at, limited to at',
            'Catalog:',
            '  The target Store becomes ALL_EXCEPT',
            '  Rows: 2 moved, 1 dropped, 0 written, 0 changed',
            '  Exclusion rows: 1 for Markets, 0 for SalesChannels',
            '  Collections which only some of the Stores listed, now listed in every Market:',
            '    sale',
            'Price lists:',
            '  base-eur (at, EUR), as at-base-eur: a list limited to its Markets (at), priority 1',
            'Promotions:',
            '  welcome (WELCOME) of de, at: 1 duplicate(s) removed',
            'Shipping methods:',
            '  at-shipping (at): moved',
            'Payment methods:',
            '  at-payment (at): limited-to-markets (at)',
            'Stock locations given to a Market or SalesChannel:',
            '  at: EU Warehouse',
            'Customers: 1 links moved, 0 the target had',
            'Orders which move:',
            '  at: 2',
            'Settings: 0 moved',
            '  Kept with the target value:',
            '    theme (channel:3)',
            'Store settings which differ (the target value applies):',
            '  at.outOfStockThreshold: 2, target 0',
            'Removed Stores: at',
            'Restart the servers and workers, which cache the Stores and their SalesChannels.',
        ]);
    });

    it('is destructive, and needs consent to apply', () => {
        expect(storeMergeDefinition.behavior).toBe('destructive');
        expect(Object.keys(storeMergeDefinition.consents ?? {})).toEqual(['mergeStores']);
    });
});
