/**
 * Pure helpers of the price list editor: the target types, the create input of a copy in another
 * currency, and the entry input. No React, so they are unit-tested.
 */

export type OwnerKind = 'GLOBAL' | 'STORE' | 'SELLER';

/** The most changes one `savePriceListEntryChanges` takes. The server rejects more. */
export const MAX_ENTRY_CHANGES = 50;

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
        .sort((a, b) => a.localeCompare(b));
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

/** The code prefix of the global default lists, which no other global list may take. */
export const GLOBAL_DEFAULT_CODE_PREFIX = 'default-';

/** The code of the shared default list of a currency. */
export function sharedDefaultCode(currencyCode: string) {
    return GLOBAL_DEFAULT_CODE_PREFIX + currencyCode.toLowerCase();
}

/**
 * What the server lets a list set, by its kind. A base list (a Store's or a Seller's) always
 * applies: public, enabled, no Markets, no validity, priority 0 and no percentage. A global list
 * targets the public only, sets pricesIncludeTax and has no percentage. Neither has percentage
 * entries, because they set the base prices that a percentage applies to.
 */
export interface PriceListFieldRules {
    markets: boolean;
    validity: boolean;
    enabled: boolean;
    priority: boolean;
    percentageAdjustment: boolean;
    /** False when the list targets the public only. */
    targets: boolean;
    /** False when the value follows the Store's Markets. */
    pricesIncludeTax: boolean;
    /** True when pricesIncludeTax can't be left to the Market. */
    requiresPricesIncludeTax: boolean;
    /** The code of a global default list is fixed. */
    code: boolean;
    percentageEntries: boolean;
    /** A copy in another currency would be a global default list, or a second base list. */
    duplicate: boolean;
}

export function priceListFieldRules(list: {
    ownerKind: OwnerKind | undefined;
    isBase: boolean;
    code?: string;
}): PriceListFieldRules {
    const isGlobal = list.ownerKind === 'GLOBAL';
    const isGlobalDefault = isGlobal && !list.isBase && !!list.code?.startsWith(GLOBAL_DEFAULT_CODE_PREFIX);
    const fixed = list.isBase;
    return {
        markets: !fixed,
        validity: !fixed,
        enabled: !fixed,
        priority: !fixed,
        percentageAdjustment: !fixed && !isGlobal,
        targets: !fixed && !isGlobal,
        pricesIncludeTax: !(fixed && list.ownerKind === 'STORE'),
        requiresPricesIncludeTax: fixed || isGlobal,
        code: !isGlobalDefault,
        percentageEntries: !fixed && !isGlobal,
        duplicate: !fixed && !isGlobalDefault,
    };
}

/**
 * The changes a new list's form needs so the server accepts it for the owner: the public target
 * and no percentage adjustment for a global list, pricesIncludeTax set where it is required, and a
 * currency the owner's Markets have. Returns only the fields to change.
 */
export function newListFormPatch(
    values: {
        currencyCode?: string;
        pricesIncludeTax?: boolean | null;
        percentageAdjustment?: number | null;
        targets?: PriceListTargetValue[] | null;
    },
    rules: PriceListFieldRules,
    currencies: string[],
): Partial<typeof values> {
    const patch: Partial<typeof values> = {};
    if (currencies.length && !currencies.includes(values.currencyCode ?? '')) {
        patch.currencyCode = currencies[0];
    }
    if (rules.requiresPricesIncludeTax && values.pricesIncludeTax == null) {
        patch.pricesIncludeTax = false;
    }
    if (!rules.percentageAdjustment && values.percentageAdjustment != null) {
        patch.percentageAdjustment = null;
    }
    const targets = values.targets ?? [];
    if (!rules.targets && !(targets.length === 1 && targets[0].type === 'public')) {
        patch.targets = [{ type: 'public', targetId: null }];
    }
    return patch;
}

/**
 * Whether the active scope may edit a list, as the server decides it: a Seller scope edits only
 * its Seller's lists, a Store scope its Store's lists, and an administrator with a global role
 * assignment any list.
 */
export function canEditPriceList(
    owner: PriceListOwner | null | undefined,
    scope: { kind: OwnerKind; storeId?: string; sellerId?: string } | undefined,
    canUseGlobal: boolean,
): boolean {
    if (!owner || !scope) {
        return false;
    }
    if (scope.kind === 'SELLER') {
        return owner.kind === 'SELLER' && owner.sellerId === scope.sellerId;
    }
    if (owner.kind === 'STORE' && scope.kind === 'STORE' && owner.storeId === scope.storeId) {
        return true;
    }
    return canUseGlobal;
}
