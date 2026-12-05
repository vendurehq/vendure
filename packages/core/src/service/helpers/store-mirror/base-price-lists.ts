import { CurrencyCode } from '@vendure/common/lib/generated-types';
import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import { ID } from '@vendure/common/lib/shared-types';
import { EntityManager, In, IsNull } from 'typeorm';

import { PUBLIC_BUYER_TARGET_TYPE } from '../../../common/constants';
import { Logger } from '../../../config/logger/vendure-logger';
import { PriceListTarget } from '../../../entity/price-list/price-list-target.entity';
import { PriceList } from '../../../entity/price-list/price-list.entity';
import { globalDefaultPriceListCode, storeBaseListCode } from '../price-list/global-default-price-list';

/**
 * The fields of a Channel which decide its Store's base lists.
 *
 * @internal
 */
export interface BaseListChannel {
    id: ID;
    code: string;
    defaultCurrencyCode: CurrencyCode;
    availableCurrencyCodes: CurrencyCode[];
    pricesIncludeTax: boolean;
}

/**
 * A base list that a Store lacks, or whose `pricesIncludeTax` differs from its Channel's.
 *
 * @internal
 */
export interface BaseListDrift {
    storeId: ID;
    channelCode: string;
    currencyCode: CurrencyCode;
    kind: 'missing' | 'different';
}

/**
 * The currencies a mirrored Store sells in: its Channel's default currency and its available ones.
 */
// TODO(v4-channels P3-1): the currencies come from the Store's Markets once a multi-currency Channel becomes one Market per currency.
function currenciesOf(channel: BaseListChannel): CurrencyCode[] {
    return Array.from(new Set([channel.defaultCurrencyCode, ...(channel.availableCurrencyCodes ?? [])]));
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
 * Compares the base lists of the Channels' Stores with what the Channels need: one public base
 * list per currency, with the Channel's `pricesIncludeTax`.
 *
 * @internal
 */
export async function findBaseListDrift(
    manager: EntityManager,
    channels: BaseListChannel[],
): Promise<BaseListDrift[]> {
    return compareBaseLists(await loadBaseLists(manager, channels), channels);
}

function compareBaseLists(existing: Map<string, PriceList>, channels: BaseListChannel[]): BaseListDrift[] {
    const drift: BaseListDrift[] = [];
    for (const channel of channels) {
        for (const currencyCode of currenciesOf(channel)) {
            const list = existing.get(key(channel.id, currencyCode));
            if (!list) {
                drift.push({ storeId: channel.id, channelCode: channel.code, currencyCode, kind: 'missing' });
            } else if (Boolean(list.pricesIncludeTax) !== Boolean(channel.pricesIncludeTax)) {
                drift.push({
                    storeId: channel.id,
                    channelCode: channel.code,
                    currencyCode,
                    kind: 'different',
                });
            }
        }
    }
    return drift;
}

/**
 * Writes the base lists of the Channels' Stores: each Store gets a public base list for each
 * currency of its Channel, owned by the Store, with priority 0 and the Channel's
 * `pricesIncludeTax`. An existing base list whose `pricesIncludeTax` differs is updated. A base
 * list for a currency the Channel no longer has is kept, with its entries.
 *
 * The Stores must exist. No events are published.
 *
 * @internal
 */
export async function writeBaseLists(
    manager: EntityManager,
    channels: BaseListChannel[],
): Promise<{ created: number; updated: number }> {
    const defaultChannel = channels.find(c => c.code === DEFAULT_CHANNEL_CODE);
    if (defaultChannel) {
        await syncGlobalDefaultLists(manager, defaultChannel.pricesIncludeTax);
    }
    const existing = await loadBaseLists(manager, channels);
    const drift = compareBaseLists(existing, channels);
    if (!drift.length) {
        return { created: 0, updated: 0 };
    }
    const channelById = new Map(channels.map(c => [String(c.id), c]));
    const repository = manager.getRepository(PriceList);
    const takenCodes = await loadCodes(
        manager,
        drift.filter(d => d.kind === 'missing').map(d => d.storeId),
    );
    let created = 0;
    let updated = 0;
    for (const d of drift) {
        const channel = channelById.get(String(d.storeId)) as BaseListChannel;
        if (d.kind === 'different') {
            const list = existing.get(key(d.storeId, d.currencyCode)) as PriceList;
            await repository.update(list.id, { pricesIncludeTax: channel.pricesIncludeTax });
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
                pricesIncludeTax: channel.pricesIncludeTax,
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
 * The global default lists take the `pricesIncludeTax` of the default Channel, as each Store's base
 * lists take their Channel's, so that a plain price entered in a global context keeps its meaning
 * when the setting changes.
 */
// TODO(v4-channels P3-1): the global default lists follow the default Channel until pricesIncludeTax moves to the Market.
async function syncGlobalDefaultLists(manager: EntityManager, pricesIncludeTax: boolean): Promise<void> {
    const lists = await manager.getRepository(PriceList).find({
        where: { ownerStoreId: IsNull(), ownerSellerId: IsNull(), isBase: false },
        select: { id: true, code: true, currencyCode: true, pricesIncludeTax: true },
    });
    const outdated = lists.filter(
        list =>
            list.code === globalDefaultPriceListCode(list.currencyCode) &&
            Boolean(list.pricesIncludeTax) !== Boolean(pricesIncludeTax),
    );
    if (outdated.length) {
        await manager
            .getRepository(PriceList)
            .update({ id: In(outdated.map(l => l.id)) }, { pricesIncludeTax });
    }
}

/**
 * Moves a Store's base prices to its Channel's new default currency: its base list in the old
 * currency becomes the base list of the new one, unless the Store already has a base list there, and
 * then both are kept. The list's code follows the currency if that code is free. The global default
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
 * Deletes every PriceList which the Stores own, with their entries. A Store's lists go with the
 * Store, as a Channel's prices went with the Channel.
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

async function loadBaseLists(
    manager: EntityManager,
    channels: BaseListChannel[],
): Promise<Map<string, PriceList>> {
    if (!channels.length) {
        return new Map();
    }
    const lists = await manager.getRepository(PriceList).find({
        where: { isBase: true, ownerStoreId: In(channels.map(c => c.id)) },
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
