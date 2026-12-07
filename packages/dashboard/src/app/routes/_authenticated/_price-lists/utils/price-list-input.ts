/**
 * Pure helpers of the price list editor: the target types, the create input of a copy in another
 * currency, and the entry input. No React, so they are unit-tested.
 */

export type OwnerKind = 'GLOBAL' | 'STORE' | 'SELLER';

export interface PriceListOwner {
    kind: OwnerKind;
    storeId?: string | null;
    sellerId?: string | null;
}

export interface PriceListTargetValue {
    type: string;
    targetId?: string | null;
}

/** The target types of the built-in BuyerTargetStrategies. */
export const BUILT_IN_TARGET_TYPES = ['public', 'customerGroup', 'customer', 'salesChannel'] as const;

export type BuiltInTargetType = (typeof BUILT_IN_TARGET_TYPES)[number];

export function isBuiltInTargetType(type: string): type is BuiltInTargetType {
    return (BUILT_IN_TARGET_TYPES as readonly string[]).includes(type);
}

/**
 * The target types to offer: the built-in ones, then those which extensions registered, then any
 * other type the list already has (from a plugin without a Dashboard input).
 */
export function targetTypeOptions(registeredTypes: string[], currentTypes: string[] = []): string[] {
    const types: string[] = [...BUILT_IN_TARGET_TYPES];
    for (const type of [...registeredTypes, ...currentTypes]) {
        if (type && !types.includes(type)) {
            types.push(type);
        }
    }
    return types;
}

/** Targets as the API takes them: `public` has no targetId, and incomplete targets are dropped. */
export function toTargetInputs(targets: PriceListTargetValue[] | undefined | null) {
    return (targets ?? [])
        .filter(target => target.type === 'public' || !!target.targetId)
        .map(target => ({
            type: target.type,
            targetId: target.type === 'public' ? null : target.targetId,
        }));
}

/** The owner as `CreatePriceListInput.owner` takes it. */
export function toOwnerInput(owner: PriceListOwner) {
    return {
        kind: owner.kind,
        ...(owner.kind === 'STORE' ? { storeId: owner.storeId } : {}),
        ...(owner.kind === 'SELLER' ? { sellerId: owner.sellerId } : {}),
    };
}

export interface DuplicatableList {
    name: string;
    code: string;
    currencyCode: string;
    marketIds: string[];
    pricesIncludeTax?: boolean | null;
    priority: number;
    validFrom?: string | null;
    validUntil?: string | null;
    enabled: boolean;
    percentageAdjustment?: number | null;
    owner?: PriceListOwner | null;
    targets: PriceListTargetValue[];
}

export interface DuplicateMarket {
    id: string;
    currencyCode: string;
}

/**
 * The create input of a copy of a list in another currency, for a contract which a buyer has in
 * several currencies. It copies the owner, targets, priority, validity and settings, but no
 * entries. A list which names Markets names the owner's Markets in the new currency; a list which
 * names none applies in every Market of its currency, and so does the copy.
 */
export function duplicateInCurrencyInput(
    list: DuplicatableList,
    currencyCode: string,
    ownerMarkets: DuplicateMarket[],
) {
    const suffix = currencyCode.toLowerCase();
    return {
        name: `${list.name} (${currencyCode})`,
        code: `${list.code}-${suffix}`,
        currencyCode,
        marketIds: list.marketIds.length
            ? ownerMarkets.filter(m => m.currencyCode === currencyCode).map(m => m.id)
            : [],
        pricesIncludeTax: list.pricesIncludeTax ?? null,
        priority: list.priority,
        validFrom: list.validFrom ?? null,
        validUntil: list.validUntil ?? null,
        enabled: list.enabled,
        percentageAdjustment: list.percentageAdjustment ?? null,
        targets: toTargetInputs(list.targets),
        ...(list.owner ? { owner: toOwnerInput(list.owner) } : {}),
    };
}

/** The currencies a list can be copied to: those of the owner's Markets, but its own. */
export function duplicateCurrencies(currentCurrency: string, ownerMarkets: DuplicateMarket[]): string[] {
    return Array.from(new Set(ownerMarkets.map(m => m.currencyCode)))
        .filter(code => code !== currentCurrency)
        .sort();
}

export type PriceListEntryType = 'FIXED_PRICE' | 'PERCENTAGE_DISCOUNT';

export interface PriceListEntryFormValue {
    productVariantId: string;
    type: PriceListEntryType;
    price?: number | null;
    percentage?: number | null;
    minQuantity?: number | null;
}

/** The entry as `upsertPriceListEntries` takes it: only the amount its type uses. */
export function toEntryInput(entry: PriceListEntryFormValue) {
    return {
        productVariantId: entry.productVariantId,
        type: entry.type,
        ...(entry.type === 'FIXED_PRICE'
            ? { price: entry.price ?? 0 }
            : { percentage: entry.percentage ?? 0 }),
        minQuantity: entry.minQuantity || 1,
    };
}
