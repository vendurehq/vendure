import {
    DEFAULT_CHANNEL_ASSIGNMENTS,
    SELLER_CHANNEL_KINDS,
    UPGRADE_STEP_PHASES,
} from '@vendure/common/lib/upgrade-steps';
import { z } from 'zod';

import { pluginEntitiesSchema } from '../plugin-entities.js';
import { findingSchema } from '../preflight.js';
import { upgradeInputFields } from '../upgrade-input.js';

/**
 * The sections of the preview, by the names of the `--only` flag, and the name of each in the
 * result of `runUpgradePreviews()` of `@vendure/core`.
 */
export const PREVIEW_SECTIONS = {
    channels: 'channels',
    'role-assignments': 'roleAssignments',
    'slug-conflicts': 'slugConflicts',
    timestamptz: 'timestamptz',
    'order-pricing': 'orderPricing',
    'stock-settings': 'stockSettings',
} as const;

/**
 * A section of the preview: one of {@link PREVIEW_SECTIONS}, or `plugin-steps`, the previews of the
 * upgrade steps that the plugins declare.
 */
export type PreviewSection = keyof typeof PREVIEW_SECTIONS | 'plugin-steps';

const sectionNames: [PreviewSection, ...PreviewSection[]] = [
    'plugin-steps',
    ...(Object.keys(PREVIEW_SECTIONS) as Array<keyof typeof PREVIEW_SECTIONS>),
];

export const input = z.object({
    ...upgradeInputFields,
    only: z
        .array(z.enum(sectionNames))
        .optional()
        .describe(
            'Run only this section of the preview. Repeat the flag for more sections. Default: every section',
        ),
    out: z
        .string()
        .optional()
        .describe(
            'Also write the preview as JSON to this file, to compare a later preview with it (--compare). ' +
                'It is the only file the command writes',
        ),
    compare: z
        .string()
        .optional()
        .describe(
            'A preview saved with --out (or the --json output of the command). The command fails when a ' +
                'count of a section that both previews ran differs',
        ),
    defaultChannelAssignments: z
        .enum(DEFAULT_CHANNEL_ASSIGNMENTS)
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

export type UpgradePreviewInput = z.infer<typeof input>;

const sellerChannelKind = z.enum(SELLER_CHANNEL_KINDS);

const nullableCount = z.number().nullable();

const roleRef = z.object({ roleId: z.string(), roleCode: z.string(), holderCount: z.number() });

export const channelsSection = z.object({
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
                            defaultChannelAssignments: z.enum(DEFAULT_CHANNEL_ASSIGNMENTS),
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
                    entityRowsInNoChannel: z
                        .array(
                            z.object({
                                entity: z.string(),
                                shape: z.enum(['StoreAware', 'StoreRecord', 'Owned', 'PoolScoped']),
                                rows: z
                                    .number()
                                    .nullable()
                                    .describe('Null when the table of the entity could not be found'),
                                sampleIds: z.array(z.string()),
                            }),
                        )
                        .describe('The plugin entities with rows that are in no v3 Channel'),
                })
                .describe('What to check before and after the migration'),
        })
        .describe('The report of the detected Channel patterns and the items to review'),
});

export const roleAssignmentsSection = z.object({
    migration: z
        .object({ userCount: z.number(), assignmentCount: z.number() })
        .describe('What migrateRoleAssignmentData() writes in total'),
    administrators: z.object({
        userCount: z.number(),
        superAdminCount: z.number(),
        assignmentCount: z.number(),
    }),
    customersWithRoles: z.object({
        userCount: z.number(),
        assignmentCount: z.number(),
        roles: z.array(roleRef),
    }),
    customersLosingAccess: z.number(),
    customerChannelChanges: z.array(
        z.object({
            channelId: z.string(),
            channelCode: z.string(),
            customersLosingAccess: z.number(),
            customersGainingAccess: z.number(),
        }),
    ),
    customerRoleDroppedPermissions: z.array(z.string()),
    rolesWithoutChannels: z.array(roleRef),
    rolesBecomingGlobal: z.array(
        z.object({ roleId: z.string(), roleCode: z.string(), channelCodes: z.array(z.string()) }),
    ),
    defaultChannelGrants: z.object({
        defaultChannelAssignments: z.enum(DEFAULT_CHANNEL_ASSIGNMENTS),
        assignmentCount: z.number(),
        users: z.array(
            z.object({ userId: z.string(), identifier: z.string(), roleCodes: z.array(z.string()) }),
        ),
    }),
    storeRolesWithGlobalOnlyPermissions: z.array(
        z.object({
            roleId: z.string(),
            roleCode: z.string(),
            channelCode: z.string(),
            permissions: z.array(z.string()),
        }),
    ),
});

const slugConflict = z.object({
    entity: z.enum(['Product', 'Collection']),
    isGlobal: z.boolean(),
    channelCodes: z.array(z.string()),
    languageCode: z.string(),
    slug: z.string(),
    entityIds: z.array(z.string()),
});

export const timestamptzSection = z.object({
    sessionTimezone: z.string(),
    processTimezone: z
        .string()
        .describe('The timezone of this process, which the migration takes unless it is given another'),
    columns: z.array(
        z.object({
            schema: z.string(),
            table: z.string(),
            column: z.string(),
            filledByDatabase: z.boolean(),
            precision: z.number().optional(),
        }),
    ),
    offsetByMonth: z.array(
        z.object({ month: z.string(), hours: z.number(), orders: z.number(), conclusive: z.boolean() }),
    ),
    mismatches: z
        .array(
            z.object({
                month: z.string(),
                hours: z.number(),
                expectedHours: z.number(),
                orders: z.number(),
            }),
        )
        .describe('The months whose orders contradict the two timezones, for which the migration throws'),
    timezoneError: z.string().optional(),
    partitionKeyColumns: z
        .array(z.object({ schema: z.string(), table: z.string(), column: z.string() }))
        .describe('The date columns in a partition key, whose type the migration cannot change'),
});

export const orderPricingSection = z.object({
    orders: z.number().describe('The Orders, which the order pricing backfill converts'),
    detachedShippingLines: z
        .number()
        .describe('The shipping lines that belong to no Order, which the backfill also fills'),
    detachedOrderLines: z
        .number()
        .describe('The order lines that belong to no Order, which the backfill also fills'),
    detachedSurcharges: z
        .number()
        .describe('The surcharges that belong to no Order, which the backfill also fills'),
    v38: z.object({ ran: z.boolean(), rescaledLines: z.number() }),
    v39QuoteColumns: z.boolean(),
    upgradePlugin: z.object({
        layout: z.literal(1).optional(),
        missing: z.array(z.string()),
        stagedOrders: z.number(),
    }),
});

const stockSetting = <T extends z.ZodTypeAny>(value: T) =>
    z.object({
        globalValue: value.optional(),
        channelsToOverwrite: z.array(z.object({ code: z.string(), value })),
    });

export const output = z.object({
    database: z
        .object({
            type: z.string(),
            host: z.string().optional(),
            port: z.number().optional(),
            database: z.string().optional(),
            schema: z.string().optional(),
        })
        .describe('The database that was read, without credentials'),
    sections: z.array(z.enum(sectionNames)).describe('The sections that ran'),
    previews: z
        .object({
            channels: channelsSection.optional(),
            roleAssignments: roleAssignmentsSection.optional(),
            slugConflicts: z.array(slugConflict).optional(),
            timestamptz: timestamptzSection.optional(),
            orderPricing: orderPricingSection.optional(),
            stockSettings: z
                .object({
                    trackInventory: stockSetting(z.boolean()),
                    outOfStockThreshold: stockSetting(z.number()),
                })
                .optional(),
            pluginSteps: z
                .array(
                    z.object({
                        package: z.string(),
                        export: z.string(),
                        phase: z.enum(UPGRADE_STEP_PHASES),
                        description: z.string().optional(),
                        summary: z
                            .string()
                            .nullable()
                            .describe('What the step will change, from its preview. Null without a preview'),
                        findings: z.array(findingSchema),
                    }),
                )
                .optional()
                .describe('The upgrade steps that the plugins declare, with the result of their previews'),
        })
        .describe(
            'The result of each section that ran, as runUpgradePreviews() of @vendure/core returns it, and ' +
                'the previews of the upgrade steps of the plugins',
        ),
    findings: z
        .array(findingSchema)
        .describe(
            'The preflight findings and those of the preview. A decision that the decisions file does not ' +
                'answer is also a person need',
        ),
    counts: z
        .record(z.string(), z.number())
        .describe('The counts of the sections that ran, by name, which --compare compares'),
    comparison: z
        .object({
            file: z.string(),
            matches: z
                .boolean()
                .describe('True when the previews share a section, and no count of a shared section differs'),
            compared: z.number().describe('The counts of the sections that both previews ran'),
            differences: z
                .array(
                    z.object({
                        count: z.string(),
                        saved: z.number().nullable(),
                        current: z.number().nullable(),
                    }),
                )
                .describe('The counts that differ. Null when only one of the previews has the count'),
            notCompared: z
                .array(z.string())
                .describe('The counts of the sections that only one of the two previews ran'),
        })
        .optional()
        .describe('The comparison with the preview of --compare'),
    outputFile: z.string().optional().describe('The file that --out wrote'),
    pluginEntities: pluginEntitiesSchema,
    decisions: z
        .object({
            file: z.string(),
            exists: z.boolean(),
            entitiesSource: z.enum(['decisions', 'entities-file']).nullable(),
        })
        .describe(
            'The decisions file the preview read, and where the plugin entity mapping came from: the ' +
                'decisions file, vendure-v4-entities.json or nowhere',
        ),
});

export type UpgradePreviewOutput = z.infer<typeof output>;
