import { z } from 'zod';

export const input = z.object({
    config: z.string().optional().describe('The path to a custom Vendure config file'),
    into: z
        .string()
        .min(1)
        .describe('The code of the Store which receives the others. It keeps its settings'),
    store: z
        .array(z.string().min(1))
        .min(1)
        .describe('The code of a Store to merge into the target. Repeat the flag for more Stores'),
    as: z
        .enum(['markets', 'sales-channels'])
        .describe(
            'What the Stores become: markets (each keeps its currencies, countries and tax settings, as for a ' +
                'Store per region), or sales-channels (each Market folds into the target Market of its currency, ' +
                'as for a web and an app Store with the same prices)',
        ),
    apply: z
        .boolean()
        .optional()
        .describe(
            'Merge, after consent to the preview. Without it the command only previews, and writes nothing',
        ),
});

export const output = z
    .object({
        mode: z.enum(['markets', 'salesChannels']),
        target: z.string(),
        sources: z.array(z.string()),
        applied: z.boolean().describe('False for a preview'),
        blocking: z
            .array(z.object({ code: z.string(), message: z.string() }))
            .describe('Why the Stores cannot be merged. Nothing is merged while there is one'),
        roleAssignments: z
            .object({
                moved: z.number(),
                duplicates: z.number(),
                widened: z
                    .array(z.object({ user: z.string(), role: z.string(), from: z.string() }))
                    .describe('Assignments which now see the data of every merged Store'),
            })
            .describe('The role assignments of the source Stores, which now apply in the target Store'),
        markets: z.array(
            z.object({
                code: z.string(),
                from: z.string(),
                currencyCode: z.string(),
                movedAs: z.string().optional(),
                mergedInto: z.string().optional(),
            }),
        ),
        salesChannels: z
            .array(
                z.object({
                    code: z.string(),
                    token: z.string(),
                    from: z.string(),
                    movedAs: z.string().optional(),
                    defaultMarket: z.string().nullable(),
                    allowedMarkets: z.array(z.string()).optional(),
                }),
            )
            .describe(
                'The SalesChannels which move with their tokens, and those limited to the Markets of their old Store',
            ),
        catalog: z.object({
            globalCatalog: z.string(),
            rows: z.object({
                moved: z.number(),
                duplicates: z.number(),
                written: z.number(),
                changed: z.number(),
            }),
            exclusions: z.object({
                marketProducts: z.number(),
                marketVariants: z.number(),
                salesChannelProducts: z.number(),
                salesChannelVariants: z.number(),
            }),
            widenedCollections: z.array(z.string()),
        }),
        priceLists: z.array(
            z.object({
                code: z.string(),
                from: z.string(),
                currencyCode: z.string(),
                action: z.enum([
                    'base',
                    'market-limited',
                    'limited-to-markets',
                    'disabled',
                    'entries-merged',
                    'widened',
                    'moved',
                ]),
                movedAs: z.string().optional(),
                markets: z.array(z.string()).optional(),
                entries: z.number().optional(),
            }),
        ),
        promotions: z.array(
            z.object({
                name: z.string(),
                couponCode: z.string().nullable(),
                stores: z.array(z.string()),
                removed: z.number(),
                usagesMoved: z.number().optional(),
                limitedToSalesChannels: z.array(z.string()).optional(),
            }),
        ),
        shippingMethods: z.array(
            z.object({
                code: z.string(),
                from: z.string(),
                action: z.enum(['moved', 'removed-duplicate', 'renamed', 'widened']),
                movedAs: z.string().optional(),
                widened: z.boolean().optional(),
            }),
        ),
        paymentMethods: z.array(
            z.object({
                code: z.string(),
                from: z.string(),
                action: z.enum([
                    'moved',
                    'removed-duplicate',
                    'limited-to-markets',
                    'limited-to-sales-channels',
                ]),
                markets: z.array(z.string()).optional(),
                salesChannels: z.array(z.string()).optional(),
                referencesMoved: z.number().optional(),
            }),
        ),
        stockLocations: z.array(
            z.object({
                market: z.string().optional(),
                salesChannel: z.string().optional(),
                locations: z.array(z.string()),
            }),
        ),
        customers: z.object({ moved: z.number(), duplicates: z.number() }),
        orders: z.record(z.string(), z.number()).describe('The Orders which move, by source Store'),
        settings: z.object({
            moved: z.number(),
            conflicts: z
                .array(z.object({ key: z.string(), scope: z.string() }))
                .describe('Settings the target has too. Its value is kept'),
        }),
        storeSettingDifferences: z.array(
            z.object({ store: z.string(), field: z.string(), value: z.unknown(), target: z.unknown() }),
        ),
        rowsChanged: z
            .record(z.string(), z.number())
            .describe('By table, including those of plugin entities'),
        removedStores: z.array(z.string()),
        notes: z.array(z.string()),
    })
    .describe('What the merge does, or did with --apply');
