import { CurrencyCode, PriceListEntryType } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../api/common/request-context';
import { RequestContextCacheService } from '../../cache/request-context-cache.service';
import { PriceListEntry } from '../../entity/price-list/price-list-entry.entity';
import { PriceListTarget } from '../../entity/price-list/price-list-target.entity';
import { PriceList } from '../../entity/price-list/price-list.entity';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';
import { PriceListEntryEvent } from '../../event-bus/events/price-list-entry-event';

import { PriceListService } from './price-list.service';

interface HarnessOptions {
    scalarCustomFieldNames?: string[];
    relationCustomFieldDbNames?: string[];
    existingEntries?: Array<Partial<PriceListEntry>>;
    variantIds?: ID[];
    ownerStoreId?: ID | null;
    isBase?: boolean;
}

function createHarness(options: HarnessOptions = {}) {
    const ownerStoreId = options.ownerStoreId !== undefined ? options.ownerStoreId : 1;
    const list = new PriceList({
        id: 10,
        code: 'summer',
        name: 'Summer',
        currencyCode: CurrencyCode.USD,
        isBase: options.isBase ?? false,
        ownerStoreId,
        ownerSellerId: null,
        markets: [],
        targets: [],
    });

    const scalarCustomFieldNames = options.scalarCustomFieldNames ?? [];
    const relationCustomFieldDbNames = options.relationCustomFieldDbNames ?? [];

    // In-memory store simulating the price_list_entry table keyed by (priceListId, productVariantId, minQuantity)
    const table = new Map<string, PriceListEntry>();
    let nextId = 1;
    for (const row of options.existingEntries ?? []) {
        const entry = new PriceListEntry({
            id: row.id ?? nextId++,
            priceListId: row.priceListId ?? list.id,
            productVariantId: row.productVariantId ?? 0,
            minQuantity: row.minQuantity ?? 1,
            type: row.type ?? PriceListEntryType.FIXED_PRICE,
            price: row.price ?? null,
            percentage: row.percentage ?? null,
            customFields: row.customFields ? { ...row.customFields } : {},
        });
        table.set(`${String(entry.productVariantId)}:${entry.minQuantity}`, entry);
    }

    const upsertCalls: Array<{ rows: any[]; conflictPaths: string[] }> = [];
    const findEntryCalls: Array<{ variantIds: ID[] }> = [];
    const updateCalls: Array<{ criteria: any; values: any }> = [];
    const saveSpy = vi.fn();

    const priceListEntryRepo = {
        metadata: {
            columns: [
                ...scalarCustomFieldNames.map(name => ({
                    propertyName: name,
                    databaseName: `customFields${name[0].toUpperCase()}${name.slice(1)}`,
                    embeddedMetadata: { propertyName: 'customFields' },
                })),
                ...relationCustomFieldDbNames.map(dbName => ({
                    propertyName: dbName.replace(/^customFields/, '').replace(/^./, c => c.toLowerCase()),
                    databaseName: dbName,
                    embeddedMetadata: { propertyName: 'customFields' },
                })),
            ],
            relations: relationCustomFieldDbNames.map(dbName => ({
                propertyPath: `customFields.${dbName}`,
                joinColumns: [{ databaseName: dbName }],
            })),
        },
        save: saveSpy,
        upsert: vi.fn((rows: any[], conflictPaths: string[]) => {
            upsertCalls.push({ rows, conflictPaths });
            for (const row of rows) {
                const key = `${String(row.productVariantId)}:${row.minQuantity}`;
                const existing = table.get(key);
                if (existing) {
                    existing.type = row.type;
                    existing.price = row.price;
                    existing.percentage = row.percentage;
                    existing.updatedAt = row.updatedAt;
                    if (row.customFields !== undefined) {
                        existing.customFields = { ...existing.customFields, ...row.customFields };
                    }
                } else {
                    table.set(
                        key,
                        new PriceListEntry({
                            id: nextId++,
                            priceListId: row.priceListId,
                            productVariantId: row.productVariantId,
                            minQuantity: row.minQuantity,
                            type: row.type,
                            price: row.price,
                            percentage: row.percentage,
                            updatedAt: row.updatedAt,
                            customFields: row.customFields ? { ...row.customFields } : {},
                        }),
                    );
                }
            }
            return Promise.resolve({ identifiers: [], generatedMaps: [], raw: [] });
        }),
        update: vi.fn((criteria: any, values: any) => {
            updateCalls.push({ criteria, values });
            return Promise.resolve({ affected: 1, raw: [], generatedMaps: [] });
        }),
        find: vi.fn((findOptions: any) => {
            const ids: ID[] = findOptions?.where?.productVariantId?.value ?? [];
            findEntryCalls.push({ variantIds: ids });
            const idSet = new Set(ids.map(String));
            return Promise.resolve(
                Array.from(table.values())
                    .filter(e => idSet.has(String(e.productVariantId)))
                    .map(e => new PriceListEntry({ ...e, customFields: { ...e.customFields } })),
            );
        }),
    };

    const priceListRepo = {
        findOne: vi.fn(() => Promise.resolve(list)),
    };

    const allowedVariantIds = new Set((options.variantIds ?? []).map(String));
    const variantQueryChunks: ID[][] = [];
    const productVariantRepo = {
        createQueryBuilder: vi.fn(() => {
            let chunkIds: ID[] = [];
            const qb: any = {
                innerJoin: vi.fn(() => qb),
                select: vi.fn(() => qb),
                addSelect: vi.fn(() => qb),
                where: vi.fn((_clause: string, params: { ids: ID[] }) => {
                    chunkIds = params.ids;
                    variantQueryChunks.push(params.ids);
                    return qb;
                }),
                andWhere: vi.fn(() => qb),
                getRawMany: vi.fn(() =>
                    Promise.resolve(
                        chunkIds
                            .filter(id => allowedVariantIds.size === 0 || allowedVariantIds.has(String(id)))
                            .map(id => ({ id, ownerStoreId, ownerSellerId: null })),
                    ),
                ),
            };
            return qb;
        }),
    };

    const connection = {
        getRepository: vi.fn((_ctx: RequestContext, entity: unknown) => {
            if (entity === PriceList) {
                return priceListRepo;
            }
            if (entity === PriceListEntry) {
                return priceListEntryRepo;
            }
            if (entity === ProductVariant) {
                return productVariantRepo;
            }
            throw new Error(`Unexpected repository requested: ${String(entity)}`);
        }),
    };

    const ownerAccessChecker = {
        assertCanEdit: vi.fn(() => Promise.resolve(undefined)),
    };

    const customFieldRelationService = {
        updateRelations: vi.fn(() => Promise.resolve(undefined)),
    };

    const publishedEvents: PriceListEntryEvent[] = [];
    const eventBus = {
        publish: vi.fn((event: PriceListEntryEvent) => {
            publishedEvents.push(event);
            return Promise.resolve();
        }),
    };

    const productVariantService = {
        findByIds: vi.fn((_ctx: RequestContext, ids: ID[]) =>
            Promise.resolve(ids.map(id => ({ id, sku: `SKU-${String(id)}` }) as unknown as ProductVariant)),
        ),
    };

    const service = new PriceListService(
        {} as any,
        connection as any,
        {} as any,
        ownerAccessChecker as any,
        customFieldRelationService as any,
        eventBus as any,
        productVariantService as any,
        {} as any,
        new RequestContextCacheService(),
        {
            customFields: {
                PriceListEntry: relationCustomFieldDbNames.map(dbName => ({
                    name: dbName
                        .replace(/^customFields/, '')
                        .replace(/Id$/, '')
                        .replace(/^./, c => c.toLowerCase()),
                    type: 'relation',
                })),
            },
        } as any,
    );

    const ctx = {
        apiType: 'admin',
        channelId: ownerStoreId ?? 1,
        storeId: ownerStoreId ?? undefined,
        store: ownerStoreId != null ? { id: ownerStoreId } : undefined,
        isGlobal: ownerStoreId == null,
        isSellerContext: false,
    } as unknown as RequestContext;

    return {
        service,
        ctx,
        list,
        upsertCalls,
        findEntryCalls,
        updateCalls,
        saveSpy,
        variantQueryChunks,
        customFieldRelationService,
        publishedEvents,
        productVariantService,
    };
}

describe('PriceListService.upsertEntries()', () => {
    it('batches writes via repository.upsert() in chunks of 200 without calling save()', async () => {
        const { service, ctx, upsertCalls, saveSpy, publishedEvents } = createHarness();
        const inputs = Array.from({ length: 450 }, (_, i) => ({
            productVariantId: i + 1,
            type: PriceListEntryType.FIXED_PRICE,
            price: 1000 + i,
        }));

        const result = await service.upsertEntries(ctx, 10, inputs);

        expect(saveSpy).not.toHaveBeenCalled();
        expect(upsertCalls.map(c => c.rows.length)).toEqual([200, 200, 50]);
        expect(upsertCalls[0].conflictPaths).toEqual(['priceListId', 'productVariantId', 'minQuantity']);
        expect(result).toHaveLength(450);
        expect(result[0]).toMatchObject({ productVariantId: 1, price: 1000, minQuantity: 1 });
        expect(result[449]).toMatchObject({ productVariantId: 450, price: 1449, minQuantity: 1 });
        expect(publishedEvents).toHaveLength(1);
        expect(publishedEvents[0]).toBeInstanceOf(PriceListEntryEvent);
        expect(publishedEvents[0].type).toBe('upserted');
        expect(publishedEvents[0].entries).toHaveLength(450);
    });

    it('reduces upsert chunk size when many scalar custom fields are present to stay within parameter limits', async () => {
        const scalarCustomFieldNames = Array.from({ length: 43 }, (_, i) => `field${i}`);
        // 7 core columns + 43 custom field columns = 50 columns/row -> floor(2000 / 50) = 40 rows/chunk
        const { service, ctx, upsertCalls } = createHarness({ scalarCustomFieldNames });
        const inputs = Array.from({ length: 95 }, (_, i) => ({
            productVariantId: i + 1,
            type: PriceListEntryType.FIXED_PRICE,
            price: 500,
            customFields: { field0: `val-${i}` },
        }));

        await service.upsertEntries(ctx, 10, inputs);

        expect(upsertCalls.map(c => c.rows.length)).toEqual([40, 40, 15]);
    });

    it('skips pre-loading existing rows when no customFields are provided', async () => {
        const { service, ctx, findEntryCalls, customFieldRelationService } = createHarness({
            scalarCustomFieldNames: ['note'],
        });

        await service.upsertEntries(ctx, 10, [
            { productVariantId: 1, type: PriceListEntryType.FIXED_PRICE, price: 900 },
            { productVariantId: 2, type: PriceListEntryType.PERCENTAGE_DISCOUNT, percentage: 15 },
        ]);

        // Only the post-upsert read-back SELECT should run (no pre-SELECT)
        expect(findEntryCalls).toHaveLength(1);
        expect(customFieldRelationService.updateRelations).not.toHaveBeenCalled();
    });

    it('merges partial scalar custom fields, preserves untouched entries in mixed batches, and excludes relation join columns from upsert payloads', async () => {
        const { service, ctx, upsertCalls, findEntryCalls, updateCalls, customFieldRelationService } =
            createHarness({
                scalarCustomFieldNames: ['note', 'erpCode'],
                relationCustomFieldDbNames: ['customFieldsTagId'],
                existingEntries: [
                    {
                        id: 100,
                        productVariantId: 1,
                        minQuantity: 1,
                        type: PriceListEntryType.FIXED_PRICE,
                        price: 500,
                        customFields: { note: 'keep-note', erpCode: 'OLD-1', tagId: 7 },
                    },
                    {
                        id: 101,
                        productVariantId: 2,
                        minQuantity: 1,
                        type: PriceListEntryType.FIXED_PRICE,
                        price: 600,
                        customFields: { note: 'untouched-note', erpCode: 'OLD-2', tagId: 8 },
                    },
                ],
            });

        const result = await service.upsertEntries(ctx, 10, [
            // Partial update + explicit relation customField input
            {
                productVariantId: 1,
                type: PriceListEntryType.FIXED_PRICE,
                price: 550,
                customFields: { erpCode: 'NEW-1', tagId: 9 },
            },
            // No customFields in input, in the same batch as an entry that has customFields
            {
                productVariantId: 2,
                type: PriceListEntryType.FIXED_PRICE,
                price: 650,
            },
            // Explicit null clears a scalar custom field
            {
                productVariantId: 3,
                type: PriceListEntryType.FIXED_PRICE,
                price: 700,
                customFields: { note: null },
            },
        ]);

        // Pre-SELECT + post-upsert read-back SELECT
        expect(findEntryCalls).toHaveLength(2);
        expect(upsertCalls).toHaveLength(1);
        expect(upsertCalls[0].rows[0].customFields).toEqual({ note: 'keep-note', erpCode: 'NEW-1' });
        expect(upsertCalls[0].rows[0].customFields).not.toHaveProperty('tagId');
        expect(upsertCalls[0].rows[1].customFields).toEqual({ note: 'untouched-note', erpCode: 'OLD-2' });
        expect(upsertCalls[0].rows[2].customFields).toEqual({ note: null });

        // updateRelations is only called for inputs that carry customFields (entries 1 and 3)
        expect(customFieldRelationService.updateRelations).toHaveBeenCalledTimes(2);
        expect(result.map(e => e.productVariantId)).toEqual([1, 2, 3]);
        // Saving a relation sets updatedAt again, so only entry 1, which sets one, gets the
        // upsert's updatedAt back
        expect(updateCalls).toEqual([
            { criteria: { id: result[0].id }, values: { updatedAt: result[0].updatedAt } },
        ]);
        expect(result[0].updatedAt).toBeInstanceOf(Date);
    });

    it('deduplicates and chunks variant checks and loads for > 500 variants', async () => {
        const { service, ctx, variantQueryChunks, productVariantService } = createHarness();
        const inputs = [
            // Duplicate variant across two minQuantity tiers
            { productVariantId: 1, minQuantity: 1, type: PriceListEntryType.FIXED_PRICE, price: 100 },
            { productVariantId: 1, minQuantity: 10, type: PriceListEntryType.FIXED_PRICE, price: 90 },
            ...Array.from({ length: 550 }, (_, i) => ({
                productVariantId: i + 2,
                type: PriceListEntryType.FIXED_PRICE,
                price: 100 + i,
            })),
        ];

        await service.upsertEntries(ctx, 10, inputs);

        // 551 unique variants -> 2 chunks (500 + 51)
        expect(variantQueryChunks.map(c => c.length)).toEqual([500, 51]);
        expect(productVariantService.findByIds).toHaveBeenCalledTimes(2);
    });

    it('publishes an empty PriceListEntryEvent and skips DB writes when inputs is empty', async () => {
        const { service, ctx, upsertCalls, findEntryCalls, publishedEvents } = createHarness();

        const result = await service.upsertEntries(ctx, 10, []);

        expect(result).toEqual([]);
        expect(upsertCalls).toHaveLength(0);
        expect(findEntryCalls).toHaveLength(0);
        expect(publishedEvents).toHaveLength(1);
        expect(publishedEvents[0].entries).toEqual([]);
    });
});

describe('PriceListService DataLoader batching & deleteEntries chunking', () => {
    it('batches getMarketIds, getTargets, getEntryVariant, and getEntryPriceList via DataLoader', async () => {
        const priceListFind = vi
            .fn()
            .mockResolvedValue([
                new PriceList({ id: 10, ownerStoreId: 1, markets: [{ id: 100 }] }),
                new PriceList({ id: 11, ownerStoreId: 1, markets: [{ id: 101 }, { id: 102 }] }),
            ]);
        const targetFind = vi
            .fn()
            .mockResolvedValue([
                new PriceListTarget({ priceListId: 10, type: 'public', targetId: '' }),
                new PriceListTarget({ priceListId: 11, type: 'customer', targetId: '5' }),
            ]);
        const connection = {
            getRepository: (_ctx: RequestContext, entity: unknown) => {
                if (entity === PriceList) return { find: priceListFind };
                if (entity === PriceListTarget) return { find: targetFind };
                throw new Error('unexpected entity');
            },
        };
        const productVariantService = {
            findByIds: vi.fn((_ctx: RequestContext, ids: ID[]) =>
                Promise.resolve(
                    ids.map(
                        id =>
                            new ProductVariant({
                                id,
                                deletedAt: String(id) === '203' ? new Date() : null,
                            }),
                    ),
                ),
            ),
        };
        const service = new PriceListService(
            {} as any,
            connection as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            productVariantService as any,
            {} as any,
            new RequestContextCacheService(),
            {} as any,
        );
        const ctx = {
            apiType: 'admin',
            storeId: 1,
            store: { id: 1 },
            isGlobal: false,
            isSellerContext: false,
        } as unknown as RequestContext;

        const [m1, m2, t1, t2, v1, v2, vDeleted, pl1, pl2] = await Promise.all([
            service.getMarketIds(ctx, new PriceList({ id: 10 })),
            service.getMarketIds(ctx, new PriceList({ id: 11 })),
            service.getTargets(ctx, new PriceList({ id: 10 })),
            service.getTargets(ctx, new PriceList({ id: 11 })),
            service.getEntryVariant(ctx, new PriceListEntry({ productVariantId: 201 })),
            service.getEntryVariant(ctx, new PriceListEntry({ productVariantId: 202 })),
            service.getEntryVariant(ctx, new PriceListEntry({ productVariantId: 203 })),
            service.getEntryPriceList(ctx, new PriceListEntry({ priceListId: 10 })),
            service.getEntryPriceList(ctx, new PriceListEntry({ priceListId: 11 })),
        ]);

        expect(m1).toEqual([100]);
        expect(m2).toEqual([101, 102]);
        expect(t1.map(t => t.type)).toEqual(['public']);
        expect(t2.map(t => t.type)).toEqual(['customer']);
        expect(v1?.id).toBe(201);
        expect(v2?.id).toBe(202);
        expect(vDeleted).toBeUndefined();
        expect(pl1?.id).toBe(10);
        expect(pl2?.id).toBe(11);
        expect(priceListFind).toHaveBeenCalledTimes(2); // 1 for marketIds, 1 for entryPriceList
        expect(targetFind).toHaveBeenCalledTimes(1);
        expect(productVariantService.findByIds).toHaveBeenCalledTimes(1);
    });

    it('chunks deleteEntries() find and remove calls to <= 500 IDs', async () => {
        const findChunks: number[] = [];
        const removeChunks: number[] = [];
        const list = new PriceList({ id: 10, ownerStoreId: 1, markets: [], targets: [] });
        const connection = {
            getRepository: (_ctx: RequestContext, entity: unknown) => {
                if (entity === PriceList) {
                    return { findOne: vi.fn().mockResolvedValue(list) };
                }
                if (entity === PriceListEntry) {
                    return {
                        find: vi.fn((opts: any) => {
                            const chunkIds: ID[] = opts.where.id._value;
                            findChunks.push(chunkIds.length);
                            return Promise.resolve(
                                chunkIds.map(id => new PriceListEntry({ id, priceListId: 10 })),
                            );
                        }),
                        remove: vi.fn((rows: PriceListEntry[]) => {
                            removeChunks.push(rows.length);
                            return Promise.resolve(rows);
                        }),
                    };
                }
                throw new Error('unexpected entity');
            },
        };
        const service = new PriceListService(
            {} as any,
            connection as any,
            {} as any,
            { assertCanEdit: vi.fn().mockResolvedValue(undefined) } as any,
            {} as any,
            { publish: vi.fn().mockResolvedValue(undefined) } as any,
            {} as any,
            {} as any,
            new RequestContextCacheService(),
            {} as any,
        );
        const ctx = {
            apiType: 'admin',
            storeId: 1,
            store: { id: 1 },
            isGlobal: false,
            isSellerContext: false,
            translate: (k: string) => k,
        } as unknown as RequestContext;

        const ids = Array.from({ length: 1150 }, (_, i) => i + 1);
        await service.deleteEntries(ctx, 10, ids);

        expect(findChunks).toEqual([500, 500, 150]);
        expect(removeChunks).toEqual([500, 500, 150]);
    });
});
