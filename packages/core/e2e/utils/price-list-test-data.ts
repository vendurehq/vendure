import { CurrencyCode, LanguageCode, PriceListEntryType } from '@vendure/common/lib/generated-types';
import { ID, Market, PriceList, PriceListEntry, PriceListTarget } from '@vendure/core';
import { E2E_DEFAULT_CHANNEL_TOKEN, SimpleGraphQLClient } from '@vendure/testing';
import { DataSource } from 'typeorm';

import { createChannelDocument } from '../graphql/shared-definitions';

/**
 * Creates a Channel, and so its Store, Market, SalesChannel and base lists, and returns its id as
 * the database holds it.
 */
export async function createPriceTestChannel(
    adminClient: SimpleGraphQLClient,
    code: string,
    currencies: CurrencyCode[] = [CurrencyCode.EUR],
): Promise<string> {
    adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
    const { createChannel: channel } = await adminClient.query(createChannelDocument, {
        input: {
            code,
            token: code,
            defaultLanguageCode: LanguageCode.en,
            defaultCurrencyCode: currencies[0],
            availableCurrencyCodes: currencies,
            pricesIncludeTax: false,
            defaultShippingZoneId: 'T_1',
            defaultTaxZoneId: 'T_1',
        },
    });
    if (!('id' in channel)) {
        throw new Error('Could not create the Channel');
    }
    return channel.id.replace(/^T_/, '');
}

/**
 * Adds a Market to the Store. Under the Channel shim a Market is only written with its Channel, so
 * this creates a Channel and moves its Market to the Store.
 */
export async function addPriceTestMarket(
    adminClient: SimpleGraphQLClient,
    dataSource: DataSource,
    storeId: string,
    code: string,
    currencyCode = CurrencyCode.EUR,
): Promise<string> {
    const id = await createPriceTestChannel(adminClient, code);
    await dataSource.getRepository(Market).update(id, { storeId, currencyCode });
    return id;
}

/** Saves a list straight to the database, public and enabled unless the fields say otherwise. */
export function savePriceList(
    dataSource: DataSource,
    fields: Partial<PriceList> & { marketIds?: string[]; targets?: PriceListTarget[] },
): Promise<PriceList> {
    const { marketIds = [], ...rest } = fields;
    return dataSource.getRepository(PriceList).save(
        new PriceList({
            name: rest.code,
            ownerSellerId: null,
            pricesIncludeTax: rest.ownerStoreId == null ? true : null,
            priority: 0,
            validFrom: null,
            validUntil: null,
            enabled: true,
            isBase: false,
            percentageAdjustment: null,
            targets: [new PriceListTarget({ type: 'public', targetId: '' })],
            ...rest,
            markets: marketIds.map(id => ({ id }) as Market),
        }),
    );
}

export function findBaseList(
    dataSource: DataSource,
    storeId: string,
    currencyCode = CurrencyCode.EUR,
): Promise<PriceList> {
    return dataSource
        .getRepository(PriceList)
        .findOneOrFail({ where: { ownerStoreId: storeId, isBase: true, currencyCode } });
}

export interface PriceTestEntry {
    priceListId: ID;
    variantId: ID;
    price?: number;
    percentage?: number;
    minQuantity?: number;
}

/** Inserts the entries in chunks: a `percentage` makes a PERCENTAGE_DISCOUNT entry. */
export async function insertPriceListEntries(
    dataSource: DataSource,
    entries: PriceTestEntry[],
): Promise<void> {
    const rows = entries.map(e => ({
        priceListId: e.priceListId,
        productVariantId: e.variantId,
        type: e.percentage != null ? PriceListEntryType.PERCENTAGE_DISCOUNT : PriceListEntryType.FIXED_PRICE,
        price: e.percentage != null ? null : (e.price ?? null),
        percentage: e.percentage ?? null,
        minQuantity: e.minQuantity ?? 1,
    }));
    for (let i = 0; i < rows.length; i += 1000) {
        await dataSource
            .createQueryBuilder()
            .insert()
            .into(PriceListEntry)
            .values(rows.slice(i, i + 1000))
            .updateEntity(false)
            .execute();
    }
}
