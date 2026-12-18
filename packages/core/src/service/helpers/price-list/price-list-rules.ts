import { PriceListEntryType } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { PUBLIC_BUYER_TARGET_TYPE } from '../../../common/constants';
import { UserInputError } from '../../../common/error/errors';

/** The largest increase a `percentageAdjustment` may make: -1000 is ten times the base price added. */
const MIN_PERCENTAGE_ADJUSTMENT = -1000;

/**
 * The fields of a PriceList which its rules read, as they will be after a create or an update.
 *
 * @internal
 */
export interface PriceListRuleInput {
    /** The registered buyer target types. */
    targetTypes: string[];
    isGlobal: boolean;
    isBase: boolean;
    isGlobalDefault?: boolean;
    marketCount: number;
    pricesIncludeTax: boolean | null;
    priority: number;
    validFrom: Date | null;
    validUntil: Date | null;
    enabled: boolean;
    percentageAdjustment: number | null;
    targets: Array<{ type: string; targetId: string }>;
}

/**
 * An entry of a PriceList, as its rules read it.
 *
 * @internal
 */
export interface PriceListEntryRuleInput {
    productVariantId: ID;
    type: PriceListEntryType;
    price?: number | null;
    percentage?: number | null;
    minQuantity: number;
}

/**
 * @description
 * Throws a `UserInputError` for the first rule which the list breaks:
 *
 * - Every list has at least one target, and a public list has no other target. Each target has
 *   a known type, and an id unless it is public.
 * - A base list is public, enabled, has no validity dates, no named Markets, priority 0, no
 *   percentage adjustment, and sets `pricesIncludeTax`. A base list that expired or was disabled
 *   would leave its variants with no price.
 * - A global list is public, has no percentage adjustment, and sets `pricesIncludeTax`. All the
 *   global lists of a currency together are the base of a global variant, so a percentage there
 *   would be relative to itself.
 * - A validity ends after it starts, and a percentage adjustment is at most 100 (free) and at
 *   least -1000.
 *
 * @internal
 */
export function assertPriceListRules(list: PriceListRuleInput): void {
    assertTargets(list.targets, list.targetTypes);
    const isPublic = list.targets.every(t => t.type === PUBLIC_BUYER_TARGET_TYPE);
    if (list.isBase) {
        if (!isPublic) {
            throw new UserInputError('error.price-list-base-must-be-public');
        }
        if (list.validFrom || list.validUntil || !list.enabled) {
            throw new UserInputError('error.price-list-base-always-applies');
        }
        if (list.marketCount > 0) {
            throw new UserInputError('error.price-list-base-has-no-markets');
        }
        if (list.priority !== 0) {
            throw new UserInputError('error.price-list-base-priority');
        }
        if (list.percentageAdjustment != null) {
            throw new UserInputError('error.price-list-base-has-no-percentage');
        }
        if (list.pricesIncludeTax == null) {
            throw new UserInputError('error.price-list-must-set-prices-include-tax');
        }
    }
    if (list.isGlobal) {
        if (!isPublic) {
            throw new UserInputError('error.price-list-global-must-be-public');
        }
        if (list.percentageAdjustment != null) {
            throw new UserInputError('error.price-list-global-has-no-percentage');
        }
        if (list.pricesIncludeTax == null) {
            throw new UserInputError('error.price-list-must-set-prices-include-tax');
        }
    }
    if (list.isGlobalDefault) {
        if (list.validFrom || list.validUntil || !list.enabled) {
            throw new UserInputError('error.price-list-global-default-always-applies');
        }
        if (list.marketCount > 0) {
            throw new UserInputError('error.price-list-global-default-has-no-markets');
        }
    }
    if (list.validFrom && list.validUntil && list.validUntil.getTime() <= list.validFrom.getTime()) {
        throw new UserInputError('error.price-list-validity-ends-before-start');
    }
    const adjustment = list.percentageAdjustment;
    if (adjustment != null && (adjustment > 100 || adjustment < MIN_PERCENTAGE_ADJUSTMENT)) {
        throw new UserInputError('error.price-list-percentage-adjustment-out-of-range', {
            min: MIN_PERCENTAGE_ADJUSTMENT,
        });
    }
}

/**
 * @description
 * Throws a `UserInputError` for the first rule which an entry breaks:
 *
 * - `minQuantity` is a positive integer.
 * - A `FIXED_PRICE` entry has a non-negative integer `price` and no `percentage`.
 * - A `PERCENTAGE_DISCOUNT` entry has a `percentage` above 0 and at most 100, and no `price`. A
 *   base list or a global list has none, because it sets the base price that a percentage
 *   applies to.
 * - The entries do not repeat a (variant, `minQuantity`) pair, so a quantity always finds one.
 *
 * @internal
 */
export function assertPriceListEntryRules(
    list: { isGlobal: boolean; isBase: boolean },
    entries: PriceListEntryRuleInput[],
): void {
    const seen = new Set<string>();
    for (const entry of entries) {
        if (!Number.isInteger(entry.minQuantity) || entry.minQuantity < 1) {
            throw new UserInputError('error.price-list-entry-min-quantity');
        }
        if (entry.type === PriceListEntryType.FIXED_PRICE) {
            if (entry.price == null || !Number.isInteger(entry.price) || entry.price < 0) {
                throw new UserInputError('error.price-list-entry-fixed-price');
            }
            if (entry.percentage != null) {
                throw new UserInputError('error.price-list-entry-fixed-price');
            }
        } else {
            if (list.isBase || list.isGlobal) {
                throw new UserInputError('error.price-list-entry-no-percentage-in-base');
            }
            const p = entry.percentage;
            if (p == null || p <= 0 || p > 100 || entry.price != null) {
                throw new UserInputError('error.price-list-entry-percentage');
            }
        }
        const key = `${String(entry.productVariantId)}:${entry.minQuantity}`;
        if (seen.has(key)) {
            throw new UserInputError('error.price-list-entry-duplicate', {
                productVariantId: entry.productVariantId,
                minQuantity: entry.minQuantity,
            });
        }
        seen.add(key);
    }
}

function assertTargets(targets: Array<{ type: string; targetId: string }>, targetTypes: string[]): void {
    if (!targets.length) {
        throw new UserInputError('error.price-list-needs-a-target');
    }
    const keys = new Set<string>();
    for (const target of targets) {
        if (!targetTypes.includes(target.type)) {
            throw new UserInputError('error.price-list-unknown-target-type', { type: target.type });
        }
        const isPublic = target.type === PUBLIC_BUYER_TARGET_TYPE;
        if (isPublic ? target.targetId !== '' : target.targetId === '') {
            throw new UserInputError('error.price-list-target-id', { type: target.type });
        }
        keys.add(`${target.type}:${target.targetId}`);
    }
    if (keys.size !== targets.length) {
        throw new UserInputError('error.price-list-duplicate-target');
    }
    if (targets.length > 1 && targets.some(t => t.type === PUBLIC_BUYER_TARGET_TYPE)) {
        throw new UserInputError('error.price-list-public-target-alone');
    }
}
