import { z } from 'zod';

export const input = z.object({
    config: z.string().optional().describe('The path to a custom Vendure config file'),
    defaultChannelAssignments: z
        .enum(['global', 'store'])
        .optional()
        .describe(
            'Where the role grants on the default Channel go, as you will pass it to migrateChannelsFromV3(): ' +
                'global (the default) or the default Store',
        ),
});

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
        })
        .describe('What the migration writes. migrateChannelsFromV3() checks these counts'),
    channels: z.array(z.object({ code: z.string(), currencies: z.array(z.string()), pool: z.string() })),
    pools: z.array(z.string()),
    roleAssignments: nullableCount.describe('The role assignments written, before API keys are narrowed'),
});
