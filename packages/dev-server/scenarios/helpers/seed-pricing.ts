import {
    CreatePriceListEntryInput,
    CurrencyCode,
    OwnerInput,
    PriceListEntryType,
    PriceListTargetInput,
} from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { PriceList, PriceListService, RequestContext, TransactionalConnection } from '@vendure/core';

import { ScenarioContext } from '../types';

export function basePriceOf(price: number | null | undefined, fallback = 2500): number {
    return price != null && price > 0 ? price : fallback;
}

export interface PriceListEntrySeed {
    productVariantId: ID;
    type?: PriceListEntryType;
    price?: number;
    percentage?: number;
    minQuantity?: number;
}

/** The most changes which `PriceListService.saveEntryChanges()` takes at once. */
const MAX_ENTRY_CHANGES = 50;

/** Creates or replaces entries of a list, in as many saves as the change limit needs. */
async function saveEntries(
    priceListService: PriceListService,
    ctx: RequestContext,
    priceListId: ID,
    entries: CreatePriceListEntryInput[],
): Promise<void> {
    for (let i = 0; i < entries.length; i += MAX_ENTRY_CHANGES) {
        const result = await priceListService.saveEntryChanges(ctx, {
            upserts: entries.slice(i, i + MAX_ENTRY_CHANGES).map(entry => ({ priceListId, entry })),
        });
        if (!result.saved) {
            throw new Error(result.failures.map(failure => failure.message).join('; '));
        }
    }
}

export async function createAndPopulatePriceList(
    scenario: ScenarioContext,
    input: {
        name: string;
        code: string;
        currencyCode: CurrencyCode;
        owner?: OwnerInput;
        marketIds?: ID[];
        pricesIncludeTax?: boolean | null;
        priority?: number;
        validFrom?: Date;
        validUntil?: Date;
        enabled?: boolean;
        isBase?: boolean;
        percentageAdjustment?: number;
        targets?: PriceListTargetInput[];
        entries?: PriceListEntrySeed[];
    },
    ctx?: RequestContext,
): Promise<PriceList> {
    const priceListService = scenario.app.get(PriceListService);
    const activeCtx = ctx ?? scenario.globalCtx;
    const list = await priceListService.create(activeCtx, {
        name: input.name,
        code: input.code,
        currencyCode: input.currencyCode,
        owner: input.owner,
        marketIds: input.marketIds,
        pricesIncludeTax: input.pricesIncludeTax ?? undefined,
        priority: input.priority,
        validFrom: input.validFrom,
        validUntil: input.validUntil,
        enabled: input.enabled,
        isBase: input.isBase,
        percentageAdjustment: input.percentageAdjustment,
        targets: input.targets,
    });
    if (input.entries?.length) {
        await saveEntries(
            priceListService,
            activeCtx,
            list.id,
            input.entries.map(e => ({
                productVariantId: e.productVariantId,
                type: e.type ?? PriceListEntryType.FIXED_PRICE,
                price: e.price,
                percentage: e.percentage,
                minQuantity: e.minQuantity ?? 1,
            })),
        );
    }
    return list;
}

export async function setStoreBasePrices(
    scenario: ScenarioContext,
    storeId: ID,
    currencyCode: CurrencyCode,
    entries: Array<{ productVariantId: ID; price: number }>,
): Promise<PriceList> {
    const connection = scenario.app.get(TransactionalConnection);
    const priceListService = scenario.app.get(PriceListService);
    const storeCtx = await scenario.createAdminCtx({ storeId });

    const baseList = await connection.getRepository(scenario.globalCtx, PriceList).findOneOrFail({
        where: { ownerStoreId: storeId, isBase: true, currencyCode },
    });

    await saveEntries(
        priceListService,
        storeCtx,
        baseList.id,
        entries.map(e => ({
            productVariantId: e.productVariantId,
            type: PriceListEntryType.FIXED_PRICE,
            price: e.price,
            minQuantity: 1,
        })),
    );
    return baseList;
}
