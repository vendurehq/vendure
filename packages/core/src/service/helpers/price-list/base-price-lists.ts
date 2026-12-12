import { CurrencyCode } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import { EntityManager, In, IsNull } from 'typeorm';

import { PUBLIC_BUYER_TARGET_TYPE } from '../../../common/constants';
import { idsAreEqual } from '../../../common/utils';
import { Logger } from '../../../config/logger/vendure-logger';
import { Market } from '../../../entity/market/market.entity';
import { PriceListTarget } from '../../../entity/price-list/price-list-target.entity';
import { PriceList } from '../../../entity/price-list/price-list.entity';
import { Store } from '../../../entity/store/store.entity';
import { globalDefaultPriceListCode, storeBaseListCode } from '../price-list/global-default-price-list';

/**
 * The base list a Store needs in one currency: the tax basis comes from the Store's Markets in that
 * currency.
 */
/** @internal */
export interface NeededBaseList {
    storeId: ID;
    storeCode: string;
    currencyCode: CurrencyCode;
    pricesIncludeTax: boolean;
}

/**
 * A base list that a Store lacks, or whose `pricesIncludeTax` differs from its Markets'.
 *
 * @internal
 */
export interface BaseListDrift {
    storeId: ID;
    storeCode: string;
    currencyCode: CurrencyCode;
    kind: 'missing' | 'different';
}

/**
 * The base lists the Stores need: one per currency of their Markets. Two Markets in one currency
 * (Germany and Austria in EUR) share the base list. Its `pricesIncludeTax` is the setting of the
 * Store's default Market if that is in the currency, and otherwise of its first Market in the
 * currency, by id.
 */
async function loadNeededBaseLists(manager: EntityManager, storeIds: ID[]): Promise<NeededBaseList[]> {
    if (!storeIds.length) {
        return [];
    }
    const stores = await manager.getRepository(Store).find({
        where: { id: In(storeIds) },
        select: { id: true, code: true, defaultMarketId: true },
    });
    const markets = await manager.getRepository(Market).find({
        where: { storeId: In(storeIds) },
        select: { id: true, storeId: true, currencyCode: true, pricesIncludeTax: true },
        order: { id: 'ASC' },
    });
    const needed: NeededBaseList[] = [];
    for (const store of stores) {
        const own = markets.filter(m => idsAreEqual(m.storeId, store.id));
        for (const currencyCode of unique(own.map(m => m.currencyCode))) {
            const inCurrency = own.filter(m => m.currencyCode === currencyCode);
            const decides = inCurrency.find(m => idsAreEqual(m.id, store.defaultMarketId)) ?? inCurrency[0];
            needed.push({
                storeId: store.id,
                storeCode: store.code,
                currencyCode,
                pricesIncludeTax: Boolean(decides.pricesIncludeTax),
            });
        }
    }
    return needed;
}

/**
 * @description
 * A new global default list of the currency: public, priority 0, with no Markets and no validity
 * dates.
 *
 * @internal
 */
export function newGlobalDefaultPriceList(currencyCode: CurrencyCode, pricesIncludeTax: boolean): PriceList {
    return new PriceList({
        ownerStoreId: null,
        ownerSellerId: null,
        name: `Default prices (${currencyCode})`,
        code: globalDefaultPriceListCode(currencyCode),
        currencyCode,
        pricesIncludeTax,
        priority: 0,
        validFrom: null,
        validUntil: null,
        enabled: true,
        isBase: false,
        percentageAdjustment: null,
        markets: [],
        targets: [new PriceListTarget({ type: PUBLIC_BUYER_TARGET_TYPE, targetId: '' })],
    });
}

/**
 * Compares the base lists of the Stores with what their Markets need: one public base list per
 * currency, with the `pricesIncludeTax` of the Markets.
 *
 * @internal
 */
export async function findBaseListDrift(manager: EntityManager, storeIds: ID[]): Promise<BaseListDrift[]> {
    return compareBaseLists(
        await loadBaseLists(manager, storeIds),
        await loadNeededBaseLists(manager, storeIds),
    );
}

function compareBaseLists(existing: Map<string, PriceList>, needed: NeededBaseList[]): BaseListDrift[] {
    const drift: BaseListDrift[] = [];
    for (const n of needed) {
        const list = existing.get(key(n.storeId, n.currencyCode));
        const { storeId, storeCode, currencyCode } = n;
        if (!list) {
            drift.push({ storeId, storeCode, currencyCode, kind: 'missing' });
        } else if (Boolean(list.pricesIncludeTax) !== n.pricesIncludeTax) {
            drift.push({ storeId, storeCode, currencyCode, kind: 'different' });
        }
    }
    return drift;
}

/**
 * Writes the base lists of the Stores: each Store gets a public base list for each currency of its
 * Markets, owned by the Store, with priority 0 and the Markets' `pricesIncludeTax`. An existing
 * base list whose `pricesIncludeTax` differs is updated. A base list for a currency which no Market
 * of the Store has any more is kept, with its entries.
 *
 * The Stores and their Markets must exist. No events are published. `extra` names base lists to
 * write besides those of the Markets, for the v3 migration, whose prices may be in a currency
 * which no Market has.
 *
 * @internal
 */
export async function writeBaseLists(
    manager: EntityManager,
    storeIds: ID[],
    extra: NeededBaseList[] = [],
): Promise<{ created: number; updated: number }> {
    const needed = await loadNeededBaseLists(manager, storeIds);
    for (const n of extra) {
        if (!needed.some(m => idsAreEqual(m.storeId, n.storeId) && m.currencyCode === n.currencyCode)) {
            needed.push(n);
        }
    }
    await syncGlobalDefaultLists(manager, storeIds);
    const existing = await loadBaseLists(manager, storeIds);
    const drift = compareBaseLists(existing, needed);
    if (!drift.length) {
        return { created: 0, updated: 0 };
    }
    const repository = manager.getRepository(PriceList);
    const takenCodes = await loadCodes(
        manager,
        drift.filter(d => d.kind === 'missing').map(d => d.storeId),
    );
    let created = 0;
    let updated = 0;
    for (const d of drift) {
        const { pricesIncludeTax } = needed.find(
            n => idsAreEqual(n.storeId, d.storeId) && n.currencyCode === d.currencyCode,
        ) as NeededBaseList;
        if (d.kind === 'different') {
            const list = existing.get(key(d.storeId, d.currencyCode)) as PriceList;
            await repository.update(list.id, { pricesIncludeTax });
            updated++;
            continue;
        }
        const code = freeCode(takenCodes, d.storeId, storeBaseListCode(d.currencyCode));
        await repository.save(
            new PriceList({
                ownerStoreId: d.storeId,
                ownerSellerId: null,
                name: `Base prices (${d.currencyCode})`,
                code,
                currencyCode: d.currencyCode,
                pricesIncludeTax,
                priority: 0,
                validFrom: null,
                validUntil: null,
                enabled: true,
                isBase: true,
                percentageAdjustment: null,
                markets: [],
                targets: [new PriceListTarget({ type: PUBLIC_BUYER_TARGET_TYPE, targetId: '' })],
            }),
        );
        created++;
    }
    return { created, updated };
}

/**
 * Each global default list takes the `pricesIncludeTax` of the oldest Market which sells in its
 * currency, as each Store's base lists take their Markets', so that a plain price entered in a
 * global context keeps its meaning when the setting changes. Nothing is done unless a Market of
 * one of the given Stores is the oldest in the currency of a global default list.
 */
async function syncGlobalDefaultLists(manager: EntityManager, storeIds: ID[]): Promise<void> {
    const lists = (
        await manager.getRepository(PriceList).find({
            where: { ownerStoreId: IsNull(), ownerSellerId: IsNull(), isBase: false },
            select: { id: true, code: true, currencyCode: true, pricesIncludeTax: true },
        })
    ).filter(list => list.code === globalDefaultPriceListCode(list.currencyCode));
    if (!lists.length) {
        return;
    }
    const markets = await manager.getRepository(Market).find({
        where: { currencyCode: In(unique(lists.map(list => list.currencyCode))) },
        order: { createdAt: 'ASC', id: 'ASC' },
        select: { id: true, storeId: true, currencyCode: true, pricesIncludeTax: true },
    });
    const outdated: Array<{ id: ID; pricesIncludeTax: boolean }> = [];
    for (const list of lists) {
        const oldest = markets.find(market => market.currencyCode === list.currencyCode);
        if (
            oldest &&
            storeIds.some(id => idsAreEqual(id, oldest.storeId)) &&
            Boolean(list.pricesIncludeTax) !== Boolean(oldest.pricesIncludeTax)
        ) {
            outdated.push({ id: list.id, pricesIncludeTax: Boolean(oldest.pricesIncludeTax) });
        }
    }
    const idsOf = (pricesIncludeTax: boolean) =>
        outdated.filter(l => l.pricesIncludeTax === pricesIncludeTax).map(l => l.id);
    const withTax = idsOf(true);
    const withoutTax = idsOf(false);
    if (withTax.length) {
        await manager.getRepository(PriceList).update({ id: In(withTax) }, { pricesIncludeTax: true });
    }
    if (withoutTax.length) {
        await manager.getRepository(PriceList).update({ id: In(withoutTax) }, { pricesIncludeTax: false });
    }
}

/**
 * Moves a Store's base prices to its new default currency, which is the currency of the
 * Store's default Market: its base list in the old currency becomes the base list of the new one,
 * unless the Store already has a base list there, or another Market of the Store keeps the old
 * currency, and then both are kept. The list's code follows the currency if that code is free. The global default
 * lists are left alone, as other Stores may still sell in the old currency.
 *
 * @internal
 */
export async function relabelBasePriceLists(
    manager: EntityManager,
    change: { storeId: ID; oldCurrencyCode: CurrencyCode; newCurrencyCode: CurrencyCode },
): Promise<void> {
    const { storeId, oldCurrencyCode, newCurrencyCode } = change;
    const repository = manager.getRepository(PriceList);
    const findBaseList = (currencyCode: CurrencyCode) =>
        repository.findOne({ where: { ownerStoreId: storeId, isBase: true, currencyCode } });
    const list = await findBaseList(oldCurrencyCode);
    if (!list || (await findBaseList(newCurrencyCode))) {
        return;
    }
    // Another Market of the Store which keeps the old currency keeps its base list too
    const marketsInOldCurrency = await manager
        .getRepository(Market)
        .count({ where: { storeId, currencyCode: oldCurrencyCode } });
    if (1 < marketsInOldCurrency) {
        return;
    }
    const codeTaken = await repository.exists({
        where: { ownerStoreId: storeId, ownerSellerId: IsNull(), code: storeBaseListCode(newCurrencyCode) },
    });
    list.currencyCode = newCurrencyCode;
    if (list.code === storeBaseListCode(oldCurrencyCode) && !codeTaken) {
        list.code = storeBaseListCode(newCurrencyCode);
    }
    await repository.save(list);
}

/**
 * Removes Markets from the PriceLists which name them, before the Markets are deleted or change
 * their currency, so that no list is widened: a list which names no Markets applies in every
 * Market of its currency. A list whose last named Market is removed is disabled, with a warning.
 *
 * - `deleted`: Markets about to be deleted. The lists of `exceptOwnerStoreIds` are skipped,
 *   because they are deleted with their Stores.
 * - `currencyChanged`: Markets which now have another currency. Only lists in another currency
 *   lose them.
 *
 * @internal
 */
export async function removeMarketsFromPriceLists(
    manager: EntityManager,
    change:
        | { deleted: ID[]; exceptOwnerStoreIds?: ID[] }
        | { currencyChanged: Array<{ marketId: ID; currencyCode: CurrencyCode }> },
    warn: (message: string) => void = message => Logger.warn(message),
): Promise<void> {
    const removedFrom = (list: PriceList): Set<string> => {
        if ('deleted' in change) {
            return new Set(change.deleted.map(String));
        }
        return new Set(
            change.currencyChanged
                .filter(c => c.currencyCode !== list.currencyCode)
                .map(c => String(c.marketId)),
        );
    };
    const marketIds = 'deleted' in change ? change.deleted : change.currencyChanged.map(c => c.marketId);
    if (!marketIds.length) {
        return;
    }
    const repository = manager.getRepository(PriceList);
    const naming = await repository
        .createQueryBuilder('list')
        .innerJoin('list.markets', 'market')
        .select('list.id', 'id')
        .where('market.id IN (:...marketIds)', { marketIds })
        .distinct(true)
        .getRawMany<{ id: ID }>();
    if (!naming.length) {
        return;
    }
    const except = new Set(('deleted' in change ? (change.exceptOwnerStoreIds ?? []) : []).map(String));
    const lists = await repository.find({
        where: { id: In(naming.map(row => row.id)) },
        relations: { markets: true },
    });
    for (const list of lists) {
        if (list.ownerStoreId != null && except.has(String(list.ownerStoreId))) {
            continue;
        }
        const removed = removedFrom(list);
        const remaining = list.markets.filter(market => !removed.has(String(market.id)));
        if (remaining.length === list.markets.length) {
            continue;
        }
        list.markets = remaining;
        if (!remaining.length && list.enabled) {
            list.enabled = false;
            warn(
                `Disabled the PriceList ${String(list.id)} ("${list.code}"): its last Market was ` +
                    ('deleted' in change
                        ? 'deleted'
                        : `changed to another currency than ${list.currencyCode}`) +
                    ', and with no Markets it would apply in every Market of its currency.',
            );
        }
        await repository.save(list);
    }
}

/**
 * Deletes every PriceList which the Stores own, with their entries.
 *
 * @internal
 */
export async function deletePriceListsOfStores(manager: EntityManager, storeIds: ID[]): Promise<void> {
    if (storeIds.length) {
        await manager.getRepository(PriceList).delete({ ownerStoreId: In(storeIds) });
    }
}

function key(storeId: ID, currencyCode: string): string {
    return `${String(storeId)}:${currencyCode}`;
}

async function loadBaseLists(manager: EntityManager, storeIds: ID[]): Promise<Map<string, PriceList>> {
    if (!storeIds.length) {
        return new Map();
    }
    const lists = await manager.getRepository(PriceList).find({
        where: { isBase: true, ownerStoreId: In(storeIds) },
        select: { id: true, ownerStoreId: true, currencyCode: true, pricesIncludeTax: true },
    });
    return new Map(lists.map(list => [key(list.ownerStoreId as ID, list.currencyCode), list]));
}

async function loadCodes(manager: EntityManager, storeIds: ID[]): Promise<Set<string>> {
    if (!storeIds.length) {
        return new Set();
    }
    const lists = await manager.getRepository(PriceList).find({
        where: { ownerStoreId: In(storeIds) },
        select: { ownerStoreId: true, code: true },
    });
    return new Set(lists.map(list => key(list.ownerStoreId as ID, list.code)));
}

/** The code, or the code with the first free numeric suffix, if a list of the Store already uses it. */
function freeCode(taken: Set<string>, storeId: ID, code: string): string {
    let candidate = code;
    for (let suffix = 2; taken.has(key(storeId, candidate)); suffix++) {
        candidate = `${code}-${suffix}`;
    }
    taken.add(key(storeId, candidate));
    return candidate;
}
