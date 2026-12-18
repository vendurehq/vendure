import { z } from 'zod';

import { upgradeInputFields } from '../upgrade-input.js';

export const input = z.object({
    ...upgradeInputFields,
    defaultChannelAssignments: z
        .enum(['global', 'store'])
        .optional()
        .describe(
            'Where the role grants on the default Channel go, as you will pass it to migrateChannelsFromV3(): ' +
                'global (the default) or the default Store. Overrides the decisions file',
        ),
    seller: z
        .array(z.string())
        .optional()
        .describe(
            'A Channel code to migrate as a pure Seller, whatever detection finds, as the sellerChannels ' +
                "option of migrateChannelsFromV3() sets it with 'seller'. Repeat the flag for more Channels. " +
                'The flags replace the sellerChannels of the decisions file',
        ),
    sellerAndStore: z
        .array(z.string())
        .optional()
        .describe(
            "A Channel code to migrate as a Seller which keeps its Store ('seller-and-store'). Repeatable",
        ),
    store: z
        .array(z.string())
        .optional()
        .describe(
            "A Channel code to migrate as a Store ('store'), even if detection finds a Seller. Repeatable",
        ),
});

const sellerChannelKind = z.enum(['store', 'seller', 'seller-and-store']);

const nullableCount = z.number().nullable();

export const output = z.object({
    before: z
        .object({
            channels: z.number(),
            orders: z.number(),
            customers: z.number(),
            productAssignments: nullableCount,
            variantAssignments: nullableCount,
            collectionAssignments: nullableCount,
            prices: nullableCount,
        })
        .describe('What the v3 tables hold. A count is null when its table does not exist'),
    after: z
        .object({
            stores: z.number(),
            markets: z.number(),
            salesChannels: z.number(),
            ordersByStore: z.record(z.string(), z.number()).describe('By the code of the Channel'),
            sellerListings: nullableCount.describe(
                'The Listings of the Sellers. Null when the v3 ProductVariant assignments are gone',
            ),
        })
        .describe('What the migration writes. migrateChannelsFromV3() checks these counts'),
    channels: z.array(z.object({ code: z.string(), currencies: z.array(z.string()), pool: z.string() })),
    sellerChannels: z
        .array(
            z.object({
                code: z.string(),
                channelId: z.union([z.string(), z.number()]),
                sellerId: z.union([z.string(), z.number()]).nullable(),
                kind: sellerChannelKind,
                detectedKind: sellerChannelKind,
                signals: z
                    .object({
                        ownSeller: z.boolean(),
                        variants: z.number(),
                        twoChannelShape: z.boolean(),
                        sellerOrders: z.number(),
                        storefrontOrders: z.number(),
                        ownCustomers: z.number(),
                    })
                    .nullable(),
            }),
        )
        .describe(
            'What each Channel other than the default Channel becomes, and the signals it was detected from',
        ),
    pools: z.array(z.string()),
    roleAssignments: nullableCount.describe('The role assignments written, before API keys are narrowed'),
    report: z
        .object({
            patterns: z
                .array(
                    z.object({
                        kind: z.enum([
                            'regions',
                            'touchpoints',
                            'b2bSegments',
                            'b2bSegmentsWithOtherProducts',
                            'branches',
                            'tenants',
                            'marketplace',
                        ]),
                        channelCodes: z.array(z.string()),
                        signals: z.array(z.string()),
                        mergeInto: z.enum(['markets', 'salesChannels', 'priceLists']).nullable(),
                        suggestion: z.string(),
                    }),
                )
                .describe(
                    'The detected patterns, with a suggestion each. The migration changes nothing for them',
                ),
            review: z
                .object({
                    defaultChannelAdmins: z
                        .object({
                            defaultChannelAssignments: z.enum(['global', 'store']),
                            assignmentCount: z.number(),
                            users: z.array(
                                z.object({
                                    userId: z.string(),
                                    identifier: z.string(),
                                    roleCodes: z.array(z.string()),
                                }),
                            ),
                        })
                        .nullable()
                        .describe('The grants on the default Channel. Null when the v3 role tables are gone'),
                    storeRolesWithGlobalOnlyPermissions: z
                        .array(
                            z.object({
                                roleId: z.string(),
                                roleCode: z.string(),
                                channelCode: z.string(),
                                permissions: z.array(z.string()),
                            }),
                        )
                        .nullable(),
                    sharedStockLocations: z.array(
                        z.object({
                            id: z.string(),
                            name: z.string(),
                            ownerChannelCode: z.string(),
                            channelCodes: z.array(z.string()),
                        }),
                    ),
                    methodCopies: z.array(
                        z.object({
                            entity: z.enum(['Promotion', 'ShippingMethod', 'PaymentMethod']),
                            id: z.string(),
                            name: z.string(),
                            ownerChannelCode: z.string(),
                            copyChannelCodes: z.array(z.string()),
                        }),
                    ),
                    slugConflicts: z.array(
                        z.object({
                            entity: z.enum(['Product', 'Collection']),
                            isGlobal: z.boolean(),
                            channelCodes: z.array(z.string()),
                            languageCode: z.string(),
                            slug: z.string(),
                            entityIds: z.array(z.string()),
                        }),
                    ),
                    skuConflicts: z.array(
                        z.object({ owner: z.string(), sku: z.string(), variantIds: z.array(z.string()) }),
                    ),
                    poolConflicts: z
                        .array(z.object({ entity: z.string(), id: z.string(), pools: z.array(z.string()) }))
                        .nullable()
                        .describe(
                            'Null without poolForChannel, which the command cannot pass: every Store is then on the default pool',
                        ),
                })
                .describe('What to check before and after the migration'),
        })
        .describe('The report of the detected Channel patterns and the items to review'),
});
