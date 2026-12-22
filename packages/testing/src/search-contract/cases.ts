import gql from 'graphql-tag';

import { ContractChecks } from './checks';
import { SEARCH_CONTRACT_CATALOG } from './fixture';
import { SearchContractCase, SearchContractEnvironment, SearchContractFixture } from './types';

interface Price {
    value?: number;
    min?: number;
    max?: number;
}

interface SearchItem {
    productId: string;
    productName: string;
    sku: string;
    currencyCode: string;
    price: Price | null;
    priceWithTax?: Price | null;
    purchasable?: { isPurchasable: boolean };
    offerPriceRange?: { min: number; max: number } | null;
}

interface SearchResult {
    totalItems: number;
    items: SearchItem[];
    facetValues: Array<{ count: number; facetValue: { id: string } }>;
    collections: Array<{ count: number; collection: { id: string } }>;
    prices?: { range: { min: number; max: number } | null };
}

/** Where a search is made: the Shop API with a SalesChannel token, in a Market and a language */
interface Where {
    token: string;
    storeId?: string;
    marketCode?: string;
    languageCode?: string;
    /** Search the Admin API instead, in the token's Store */
    admin?: boolean;
}

/** Fields of the planned search API, selected only by the cases that need them */
interface Extra {
    item?: string;
    response?: string;
}

const PRICE_FIELDS = `
    ... on SinglePrice {
        value
    }
    ... on PriceRange {
        min
        max
    }
`;

function searchDocument(extra: Extra) {
    return gql(`
        query SearchContract($input: SearchInput!) {
            search(input: $input) {
                totalItems
                items {
                    productId
                    productName
                    sku
                    currencyCode
                    price {
                        ${PRICE_FIELDS}
                    }
                    ${extra.item ?? ''}
                }
                facetValues {
                    count
                    facetValue {
                        id
                    }
                }
                collections {
                    count
                    collection {
                        id
                    }
                }
                ${extra.response ?? ''}
            }
        }
    `);
}

async function search(
    env: SearchContractEnvironment,
    where: Where,
    input: Record<string, unknown>,
    extra: Extra = {},
): Promise<SearchResult> {
    const client = where.admin ? env.adminClient : env.shopClient;
    const startToken = client.getSalesChannelToken();
    const startStoreHeader = client.getStoreHeader();
    const startMarketCode = client.getMarketCode();
    if (where.admin && where.storeId) {
        client.setSalesChannelToken(null);
        client.setStoreHeader(where.storeId);
    } else {
        client.setSalesChannelToken(where.token);
    }
    client.setMarketCode(where.marketCode ?? null);
    try {
        const result = await client.query<{ search: SearchResult }>(
            searchDocument(extra),
            { input: { take: 100, ...input } },
            where.languageCode ? { languageCode: where.languageCode } : undefined,
        );
        return result.search;
    } finally {
        client.setMarketCode(startMarketCode);
        client.setStoreHeader(startStoreHeader);
        client.setSalesChannelToken(startToken);
    }
}

const storeAUsd = (f: SearchContractFixture): Where => ({
    token: f.storeA.token,
    storeId: f.storeA.storeId,
    marketCode: f.marketsA.usd.code,
});
const storeAGbp = (f: SearchContractFixture): Where => ({
    token: f.storeA.token,
    storeId: f.storeA.storeId,
    marketCode: f.marketsA.gbp.code,
});
const storeB = (f: SearchContractFixture): Where => ({
    token: f.storeB.token,
    storeId: f.storeB.storeId,
    marketCode: f.marketB.code,
});

function productIds(f: SearchContractFixture, ...names: Array<keyof SearchContractFixture['products']>) {
    return names.map(name => f.products[name].productId);
}

/** The counts of the fixture's two colours, with 0 for a colour the response leaves out */
function colourCounts(f: SearchContractFixture, result: SearchResult) {
    const count = (id: string) => result.facetValues.find(fv => fv.facetValue.id === id)?.count ?? 0;
    return { red: count(f.facetValues.red), blue: count(f.facetValues.blue) };
}

function collectionCount(f: SearchContractFixture, result: SearchResult) {
    return result.collections.find(c => c.collection.id === f.collectionA)?.count ?? 0;
}

function priceOf(item: SearchItem | undefined): number | null | undefined {
    if (!item) {
        return undefined;
    }
    return item.price?.value ?? item.price?.min ?? null;
}

function bySku(result: SearchResult, sku: string) {
    return result.items.find(item => item.sku === sku);
}

const PRICED_USD_SKUS = Object.keys(SEARCH_CONTRACT_CATALOG.prices.usd);

const groupedCounts: SearchContractCase = {
    id: 'grouped-counts',
    description: 'the total and every facet and collection count are exact product counts when grouped',
    async run(env, f) {
        const checks = new ContractChecks();
        const grouped = await search(env, storeAUsd(f), { groupByProduct: true });
        checks.sameMembers(
            'grouped products',
            grouped.items.map(i => i.productId),
            productIds(f, 'kettle', 'toaster', 'mug', 'lamp'),
        );
        checks.equal('grouped totalItems', grouped.totalItems, 4);
        checks.equal('grouped colour counts', colourCounts(f, grouped), { red: 2, blue: 2 });
        checks.equal('grouped collection count', collectionCount(f, grouped), 2);

        const page = await search(env, storeAUsd(f), { groupByProduct: true, take: 1 });
        checks.equal('grouped totalItems with take 1', page.totalItems, 4);
        checks.equal('grouped items with take 1', page.items.length, 1);
        checks.equal('grouped colour counts with take 1', colourCounts(f, page), { red: 2, blue: 2 });

        const variants = await search(env, storeAUsd(f), { groupByProduct: false });
        checks.sameMembers(
            'variants',
            variants.items.map(i => i.sku),
            PRICED_USD_SKUS,
        );
        checks.equal('ungrouped totalItems', variants.totalItems, 6);
        checks.equal('ungrouped colour counts', colourCounts(f, variants), { red: 2, blue: 3 });
        checks.equal('ungrouped collection count', collectionCount(f, variants), 3);
        return checks.failures;
    },
};

const filtersBeforeGrouping: SearchContractCase = {
    id: 'filters-before-grouping',
    description: 'filters run before grouping, facet counts and collection counts',
    async run(env, f) {
        const checks = new ContractChecks();
        const red = await search(env, storeAUsd(f), {
            groupByProduct: true,
            facetValueFilters: [{ and: f.facetValues.red }],
        });
        checks.sameMembers(
            'red products',
            red.items.map(i => i.productId),
            productIds(f, 'kettle', 'toaster'),
        );
        checks.equal('red totalItems', red.totalItems, 2);
        checks.equal('red colour counts', colourCounts(f, red), { red: 2, blue: 0 });
        checks.equal('red collection count', collectionCount(f, red), 2);
        const kettle = red.items.find(i => i.productId === f.products.kettle.productId);
        checks.equal('the red Kettle price range covers only the red variant', kettle?.price, {
            min: SEARCH_CONTRACT_CATALOG.prices.usd['KETTLE-RED'],
            max: SEARCH_CONTRACT_CATALOG.prices.usd['KETTLE-RED'],
        });

        const inCollection = await search(env, storeAUsd(f), {
            groupByProduct: true,
            collectionId: f.collectionA,
        });
        checks.equal('collection totalItems', inCollection.totalItems, 2);
        checks.equal('collection colour counts', colourCounts(f, inCollection), { red: 2, blue: 1 });

        const term = await search(env, storeAUsd(f), { groupByProduct: true, term: 'Kettle' });
        checks.sameMembers(
            'term products',
            term.items.map(i => i.productId),
            productIds(f, 'kettle'),
        );
        checks.equal('term totalItems', term.totalItems, 1);
        checks.equal('term colour counts', colourCounts(f, term), { red: 1, blue: 1 });
        checks.equal('term collection count', collectionCount(f, term), 1);
        return checks.failures;
    },
};

const PRICE_STATS = 'prices { range { min max } }';

const priceRangeFilter: SearchContractCase = {
    id: 'price-range-filter',
    description:
        'a price range filter is exact, also after grouped, faceted searches (the engine check of the search plugin contract)',
    async run(env, f) {
        const checks = new ContractChecks();
        const plainRange = async (label: string) => {
            const result = await search(env, storeAUsd(f), {
                groupByProduct: false,
                priceRange: { min: 900, max: 2100 },
            });
            checks.sameMembers(
                `${label}: skus in range`,
                result.items.map(i => i.sku),
                ['MUG-SMALL', 'MUG-LARGE', 'LAMP'],
            );
            checks.equal(`${label}: totalItems in range`, result.totalItems, 3);
        };
        await plainRange('before grouped searches');
        for (const [index, facetValue] of [
            f.facetValues.red,
            f.facetValues.blue,
            f.facetValues.red,
        ].entries()) {
            const grouped = await search(env, storeAUsd(f), {
                groupByProduct: true,
                facetValueFilters: [{ and: facetValue }],
                priceRange: { min: 2500, max: 3200 },
            });
            if (facetValue === f.facetValues.red) {
                checks.sameMembers(
                    `search ${index}: grouped red in range`,
                    grouped.items.map(i => i.productId),
                    productIds(f, 'kettle'),
                );
                checks.equal(`search ${index}: grouped red in range: Kettle price`, grouped.items[0]?.price, {
                    min: 3000,
                    max: 3000,
                });
                checks.equal(
                    `search ${index}: grouped red in range: colour counts`,
                    colourCounts(f, grouped),
                    {
                        red: 1,
                        blue: 0,
                    },
                );
            } else {
                checks.equal(`search ${index}: grouped blue in range: totalItems`, grouped.totalItems, 0);
            }
        }
        await plainRange('after grouped searches');
        return checks.failures;
    },
};

const storeIsolation: SearchContractCase = {
    id: 'store-isolation',
    description: 'a Store sees only its own items: the shared catalogue it lists, and the products it owns',
    async run(env, f) {
        const checks = new ContractChecks();
        const inB = await search(env, storeB(f), { groupByProduct: true });
        checks.sameMembers(
            'Store B products',
            inB.items.map(i => i.productId),
            productIds(f, 'kettle', 'toaster', 'mug', 'lamp', 'blender'),
        );
        checks.equal('Store B totalItems', inB.totalItems, 5);
        checks.equal('Store B colour counts', colourCounts(f, inB), { red: 3, blue: 2 });
        checks.equal('Store B sees no collection of Store A', collectionCount(f, inB), 0);

        for (const [label, where] of [
            ['Shop', storeAUsd(f)],
            ['Admin', { token: f.storeA.token, storeId: f.storeA.storeId, admin: true }],
        ] as const) {
            const blender = await search(env, where, { term: 'Blender' });
            checks.equal(`${label} search of Store A finds no product of Store B`, blender.totalItems, 0);
        }
        const adminB = await search(
            env,
            { token: f.storeB.token, storeId: f.storeB.storeId, admin: true },
            { term: 'Blender' },
        );
        checks.equal('Admin search of Store B finds its own product', adminB.totalItems, 1);
        return checks.failures;
    },
};

const marketPrices: SearchContractCase = {
    id: 'market-prices',
    description: "each Market returns its own currency's prices, and sorts by them",
    async run(env, f) {
        const checks = new ContractChecks();
        const markets = [
            ['Store A, USD', storeAUsd(f), 'USD', SEARCH_CONTRACT_CATALOG.prices.usd],
            ['Store A, GBP', storeAGbp(f), 'GBP', SEARCH_CONTRACT_CATALOG.prices.gbp],
            ['Store B, USD', storeB(f), 'USD', SEARCH_CONTRACT_CATALOG.prices.usd],
        ] as const;
        for (const [label, where, currencyCode, prices] of markets) {
            const result = await search(env, where, { groupByProduct: false, sort: { price: 'ASC' } });
            for (const [sku, price] of Object.entries(prices)) {
                const item = bySku(result, sku);
                checks.equal(`${label}: ${sku} price`, priceOf(item), price);
                checks.equal(`${label}: ${sku} currency`, item?.currencyCode, currencyCode);
            }
            const sortedSkus = Object.entries(prices)
                .sort(([, a], [, b]) => a - b)
                .map(([sku]) => sku);
            checks.equal(
                `${label}: sorted by price`,
                result.items.map(i => i.sku).filter(sku => sku in prices),
                sortedSkus,
            );
        }
        return checks.failures;
    },
};

const marketAssortment: SearchContractCase = {
    id: 'market-assortment',
    description:
        "a variant on a Market's assortment list is hidden in that Market, and not in the Store's other Market",
    async run(env, f) {
        const checks = new ContractChecks();
        const gbp = await search(env, storeAGbp(f), { groupByProduct: true });
        checks.isTrue(
            'GBP leaves out the excluded Mug',
            !gbp.items.some(i => i.productId === f.products.mug.productId),
        );
        checks.equal('GBP totalItems counts what it returns', gbp.totalItems, gbp.items.length);
        checks.equal('GBP blue count leaves out the Mug', colourCounts(f, gbp).blue, 1);
        const usd = await search(env, storeAUsd(f), { groupByProduct: true });
        checks.isTrue(
            'USD returns the Mug',
            usd.items.some(i => i.productId === f.products.mug.productId),
        );
        return checks.failures;
    },
};

const unpricedLast: SearchContractCase = {
    id: 'unpriced-sorted-last',
    description:
        'a listed variant with no price in the Market is returned with a null price and price with tax, and sorted last',
    async run(env, f) {
        const checks = new ContractChecks();
        const extra = { item: `priceWithTax { ${PRICE_FIELDS} }` };
        for (const groupByProduct of [false, true]) {
            for (const order of ['ASC', 'DESC']) {
                const label = `GBP, ${groupByProduct ? 'grouped' : 'ungrouped'}, price ${order}`;
                const result = await search(
                    env,
                    storeAGbp(f),
                    { groupByProduct, sort: { price: order } },
                    extra,
                );
                const last = result.items[result.items.length - 1];
                checks.equal(`${label}: the Lamp is last`, last?.productId, f.products.lamp.productId);
                checks.equal(`${label}: the Lamp has no price`, last?.price, null);
                checks.equal(`${label}: the Lamp has no price with tax`, last?.priceWithTax, null);
                checks.isTrue(
                    `${label}: every other item has a price and a price with tax`,
                    result.items.slice(0, -1).every(i => i.price !== null && i.priceWithTax !== null),
                );
            }
        }
        // Without a price sort, the Lamp is still returned and counted
        const grouped = await search(env, storeAGbp(f), { groupByProduct: true });
        checks.sameMembers(
            'GBP products include the unpriced Lamp',
            grouped.items.map(i => i.productId),
            productIds(f, 'kettle', 'toaster', 'lamp'),
        );
        checks.equal('GBP totalItems counts the unpriced Lamp', grouped.totalItems, 3);
        const term = await search(env, storeAGbp(f), { groupByProduct: true, term: 'Lamp' });
        checks.equal('a term search finds the unpriced Lamp', term.totalItems, 1);
        return checks.failures;
    },
};

const unpricedOutOfPriceFilters: SearchContractCase = {
    id: 'unpriced-out-of-price-filters',
    description: 'a price range filter leaves out variants with no price, however wide the range',
    async run(env, f) {
        const checks = new ContractChecks();
        for (const groupByProduct of [false, true]) {
            const label = `GBP, ${groupByProduct ? 'grouped' : 'ungrouped'}`;
            const result = await search(env, storeAGbp(f), {
                groupByProduct,
                priceRange: { min: 0, max: 1_000_000_000 },
            });
            checks.isTrue(
                `${label}: the unpriced Lamp is left out`,
                !result.items.some(i => i.productId === f.products.lamp.productId),
            );
            checks.equal(
                `${label}: totalItems`,
                result.totalItems,
                groupByProduct ? 2 : Object.keys(SEARCH_CONTRACT_CATALOG.prices.gbp).length,
            );
        }
        return checks.failures;
    },
};

const priceStats: SearchContractCase = {
    id: 'price-stats',
    description:
        'the price range of the response covers the filtered variants, and leaves out variants with no price',
    async run(env, f) {
        const checks = new ContractChecks();
        const extra = { response: PRICE_STATS };
        const usd = await search(env, storeAUsd(f), { groupByProduct: true }, extra);
        checks.equal('USD price range', usd.prices?.range, { min: 1000, max: 5000 });
        const red = await search(
            env,
            storeAUsd(f),
            { groupByProduct: true, facetValueFilters: [{ and: f.facetValues.red }] },
            extra,
        );
        checks.equal('USD red price range', red.prices?.range, { min: 3000, max: 5000 });
        // The Lamp has no GBP price, and the Mug is excluded from the GBP Market
        const gbp = await search(env, storeAGbp(f), { groupByProduct: false }, extra);
        checks.equal('GBP price range leaves out unpriced variants', gbp.prices?.range, {
            min: 2500,
            max: 4200,
        });
        return checks.failures;
    },
};

const buyerVisibility: SearchContractCase = {
    id: 'buyer-visibility',
    description:
        'a restricted buyer finds only the variants it may see, and the total, the counts and the price range cover only those',
    async run(env, f) {
        const checks = new ContractChecks();
        const v = (product: keyof SearchContractFixture['products'], sku: string) =>
            f.products[product].variantIds[sku];
        const end = await env.restrictShopBuyer([
            v('kettle', 'KETTLE-RED'),
            v('mug', 'MUG-SMALL'),
            v('lamp', 'LAMP'),
        ]);
        try {
            const extra = { response: PRICE_STATS };
            const grouped = await search(env, storeAUsd(f), { groupByProduct: true }, extra);
            checks.sameMembers(
                'grouped products',
                grouped.items.map(i => i.productId),
                productIds(f, 'kettle', 'mug', 'lamp'),
            );
            checks.equal('grouped totalItems', grouped.totalItems, 3);
            checks.equal('grouped colour counts', colourCounts(f, grouped), { red: 1, blue: 1 });
            checks.equal('grouped collection count', collectionCount(f, grouped), 1);
            checks.equal('grouped price range', grouped.prices?.range, { min: 1000, max: 3000 });
            const kettle = grouped.items.find(i => i.productId === f.products.kettle.productId);
            checks.equal('the Kettle price range covers only the visible variant', kettle?.price, {
                min: SEARCH_CONTRACT_CATALOG.prices.usd['KETTLE-RED'],
                max: SEARCH_CONTRACT_CATALOG.prices.usd['KETTLE-RED'],
            });

            const page = await search(env, storeAUsd(f), { groupByProduct: true, take: 1 });
            checks.equal('grouped totalItems with take 1', page.totalItems, 3);

            const variants = await search(env, storeAUsd(f), { groupByProduct: false }, extra);
            checks.sameMembers(
                'variants',
                variants.items.map(i => i.sku),
                ['KETTLE-RED', 'MUG-SMALL', 'LAMP'],
            );
            checks.equal('ungrouped totalItems', variants.totalItems, 3);
            checks.equal('ungrouped colour counts', colourCounts(f, variants), { red: 1, blue: 1 });
            checks.equal('ungrouped collection count', collectionCount(f, variants), 1);
            checks.equal('ungrouped price range', variants.prices?.range, { min: 1000, max: 3000 });

            const term = await search(env, storeAUsd(f), { groupByProduct: true, term: 'Kettle' });
            checks.equal('term totalItems', term.totalItems, 1);
            checks.equal('term colour counts', colourCounts(f, term), { red: 1, blue: 0 });

            // Buyer visibility never applies to the Admin API
            const admin = await search(env, { ...storeAUsd(f), admin: true }, { groupByProduct: true });
            checks.equal('Admin grouped totalItems', admin.totalItems, 4);
        } finally {
            await end();
        }
        const guest = await search(env, storeAUsd(f), { groupByProduct: true });
        checks.equal('guest grouped totalItems after the restriction ends', guest.totalItems, 4);

        // A buyer restricted to no variants (keys: []) finds nothing
        const endEmpty = await env.restrictShopBuyer([]);
        try {
            const none = await search(env, storeAUsd(f), { groupByProduct: true });
            checks.equal('items of a buyer who may see nothing', none.items, []);
            checks.equal('totalItems of a buyer who may see nothing', none.totalItems, 0);
            checks.equal('colour counts of a buyer who may see nothing', colourCounts(f, none), {
                red: 0,
                blue: 0,
            });
            const noneUngrouped = await search(env, storeAUsd(f), { groupByProduct: false });
            checks.equal('ungrouped totalItems of a buyer who may see nothing', noneUngrouped.totalItems, 0);
        } finally {
            await endEmpty();
        }
        return checks.failures;
    },
};

const salesChannelAssortment: SearchContractCase = {
    id: 'sales-channel-assortment',
    description: 'an ONLY SalesChannel returns only its assortment, and its counts agree with it',
    async run(env, f) {
        const checks = new ContractChecks();
        const where = { token: f.onlyChannelA.token };
        const grouped = await search(env, where, { groupByProduct: true });
        checks.sameMembers(
            'assortment products',
            grouped.items.map(i => i.productId),
            productIds(f, 'kettle', 'mug'),
        );
        checks.equal('assortment totalItems', grouped.totalItems, 2);
        checks.equal('assortment colour counts', colourCounts(f, grouped), { red: 1, blue: 2 });
        checks.equal('assortment collection count', collectionCount(f, grouped), 1);
        const variants = await search(env, where, { groupByProduct: false });
        checks.equal('assortment ungrouped totalItems', variants.totalItems, 4);

        // An ALL_EXCEPT SalesChannel leaves out what it names
        const except = { token: f.exceptChannelA.token };
        const allBut = await search(env, except, { groupByProduct: true });
        checks.sameMembers(
            'ALL_EXCEPT assortment products',
            allBut.items.map(i => i.productId),
            productIds(f, 'kettle', 'mug', 'lamp'),
        );
        checks.equal('ALL_EXCEPT assortment totalItems', allBut.totalItems, 3);
        checks.equal('ALL_EXCEPT assortment colour counts', colourCounts(f, allBut), { red: 1, blue: 2 });
        return checks.failures;
    },
};

const purchasable: SearchContractCase = {
    id: 'purchasable',
    description: 'purchasable means listed, priced and in stock, as a field and as a filter',
    async run(env, f) {
        const checks = new ContractChecks();
        const extra = { item: 'purchasable { isPurchasable }' };
        const usd = await search(env, storeAUsd(f), { groupByProduct: false, purchasable: true }, extra);
        checks.sameMembers(
            'USD purchasable skus leave out the out-of-stock Toaster and large Mug',
            usd.items.map(i => i.sku),
            PRICED_USD_SKUS.filter(sku => sku !== 'TOASTER' && sku !== 'MUG-LARGE'),
        );
        // A product can be bought when one of its variants can, also as a filter
        const groupedFlags = async (value: boolean) => {
            const result = await search(
                env,
                storeAUsd(f),
                { groupByProduct: true, purchasable: value },
                extra,
            );
            return result.items.map(i => [i.productId, i.purchasable?.isPurchasable]);
        };
        checks.sameMembers(
            'USD grouped purchasable products include the Mug, which has one variant in stock',
            (await groupedFlags(true)).map(([id, flag]) => `${String(id)}:${String(flag)}`),
            productIds(f, 'kettle', 'mug', 'lamp').map(id => `${id}:true`),
        );
        checks.sameMembers(
            'USD grouped non-purchasable products are those with no variant to buy',
            (await groupedFlags(false)).map(([id, flag]) => `${String(id)}:${String(flag)}`),
            productIds(f, 'toaster').map(id => `${id}:false`),
        );
        const gbp = await search(env, storeAGbp(f), { groupByProduct: false, purchasable: true }, extra);
        checks.sameMembers(
            'GBP purchasable skus leave out the unpriced Lamp',
            gbp.items.map(i => i.sku),
            ['KETTLE-RED', 'KETTLE-BLUE'],
        );
        const all = await search(env, storeAGbp(f), { groupByProduct: false }, extra);
        const flags = Object.fromEntries(all.items.map(i => [i.sku, i.purchasable?.isPurchasable]));
        checks.equal('GBP purchasable fields', flags, {
            'KETTLE-RED': true,
            'KETTLE-BLUE': true,
            TOASTER: false,
            LAMP: false,
        });
        return checks.failures;
    },
};

const buyBoxAndOffers: SearchContractCase = {
    id: 'buy-box-and-offers',
    description: 'the price is the buy box, and the offer price range spans every offer',
    async run(env, f) {
        const checks = new ContractChecks();
        const extra = { item: 'offerPriceRange { min max }' };
        const { usd, sellerKettleRed } = SEARCH_CONTRACT_CATALOG.prices;
        const inA = await search(env, storeAUsd(f), { groupByProduct: false }, extra);
        checks.equal(
            "Store A: the red Kettle's price is the buy box",
            priceOf(bySku(inA, 'KETTLE-RED')),
            usd['KETTLE-RED'],
        );
        checks.equal("Store A: the red Kettle's offers", bySku(inA, 'KETTLE-RED')?.offerPriceRange, {
            min: usd['KETTLE-RED'],
            max: sellerKettleRed,
        });
        checks.equal("Store A: the blue Kettle's offers", bySku(inA, 'KETTLE-BLUE')?.offerPriceRange, {
            min: usd['KETTLE-BLUE'],
            max: usd['KETTLE-BLUE'],
        });
        const inB = await search(env, storeB(f), { groupByProduct: false }, extra);
        checks.equal(
            "Store B: the Seller's Listing in Store A is not an offer",
            bySku(inB, 'KETTLE-RED')?.offerPriceRange,
            {
                min: usd['KETTLE-RED'],
                max: usd['KETTLE-RED'],
            },
        );
        return checks.failures;
    },
};

const SHOP_CATALOG = gql`
    query SearchContractShopCatalog($productId: ID!, $slug: String!) {
        product(id: $productId) {
            id
            variants {
                sku
            }
        }
        bySlug: product(slug: $slug) {
            id
        }
        products(options: { take: 100 }) {
            items {
                id
            }
        }
    }
`;

const sellerOnlyCatalog: SearchContractCase = {
    id: 'seller-only-catalog',
    description:
        'the Shop API catalog of a Store has a variant that only a Seller sells there, so search must find it too',
    async run(env, f) {
        const checks = new ContractChecks();
        const { shopClient } = env;
        const startToken = shopClient.getSalesChannelToken();
        shopClient.setSalesChannelToken(f.storeC.token);
        try {
            const catalog = await shopClient.query<{
                product: { id: string; variants: Array<{ sku: string }> } | null;
                bySlug: { id: string } | null;
                products: { items: Array<{ id: string }> };
            }>(SHOP_CATALOG, {
                productId: f.products.lamp.productId,
                slug: SEARCH_CONTRACT_CATALOG.slugs.lamp,
            });
            checks.equal(
                "Store C's Lamp variants",
                catalog.product?.variants.map(v => v.sku),
                ['LAMP'],
            );
            checks.equal('the Lamp by slug', catalog.bySlug?.id, f.products.lamp.productId);
            checks.equal(
                "Store C's products",
                catalog.products.items.map(p => p.id),
                [f.products.lamp.productId],
            );
        } finally {
            shopClient.setSalesChannelToken(startToken);
        }
        return checks.failures;
    },
};

const sellerOnlyOffers: SearchContractCase = {
    id: 'seller-only-offers',
    description: "a variant that only a Seller sells in the Store is found, at the Seller's price",
    async run(env, f) {
        const checks = new ContractChecks();
        const result = await search(env, { token: f.storeC.token }, { groupByProduct: false });
        checks.equal(
            'Store C skus',
            result.items.map(i => i.sku),
            ['LAMP'],
        );
        checks.equal('Store C totalItems', result.totalItems, 1);
        checks.equal(
            "the Lamp's price is the Seller's",
            priceOf(bySku(result, 'LAMP')),
            SEARCH_CONTRACT_CATALOG.prices.sellerLampInStoreC,
        );
        return checks.failures;
    },
};

const languages: SearchContractCase = {
    id: 'languages',
    description: 'each language returns its own text, and falls back to the default language',
    async run(env, f) {
        const checks = new ContractChecks();
        const { en, de } = SEARCH_CONTRACT_CATALOG.names;
        const where = { ...storeAUsd(f), languageCode: 'de' };
        const result = await search(env, where, { groupByProduct: true });
        const names = Object.fromEntries(result.items.map(i => [i.productId, i.productName]));
        checks.equal('German names, with the default language where there is no German', names, {
            [f.products.kettle.productId]: de.kettle,
            [f.products.toaster.productId]: en.toaster,
            [f.products.mug.productId]: de.mug,
            [f.products.lamp.productId]: de.lamp,
        });
        const term = await search(env, where, { groupByProduct: true, term: 'Wasserkocher' });
        checks.sameMembers(
            'German term',
            term.items.map(i => i.productId),
            productIds(f, 'kettle'),
        );
        const english = await search(env, storeAUsd(f), { groupByProduct: true, term: 'Wasserkocher' });
        checks.equal('the German term does not match in English', english.totalItems, 0);
        return checks.failures;
    },
};

/**
 * @description
 * The cases of the search plugin contract, which every search plugin must pass. Each case takes
 * the {@link SearchContractEnvironment} and the {@link SearchContractFixture}, and returns its
 * failures. Run them with any test runner, one at a time: a case sets the clients' SalesChannel
 * token and Market code while it searches, and restores them after.
 *
 * @example
 * ```ts
 * describe('search plugin contract', () => {
 *     const { server, adminClient, shopClient } = createTestEnvironment(config);
 *     const env: SearchContractEnvironment = {
 *         adminClient,
 *         shopClient,
 *         awaitIndexed: () => awaitRunningJobs(adminClient),
 *         // Log the Shop client in as a buyer who sees only these variants
 *         restrictShopBuyer: variantIds => restrictToVariants(shopClient, variantIds),
 *     };
 *     let fixture: SearchContractFixture;
 *
 *     beforeAll(async () => {
 *         await server.init({ initialData, customerCount: 0 });
 *         await adminClient.asSuperAdmin();
 *         fixture = await setUpSearchContractFixture(env);
 *     });
 *
 *     it.each(searchContractCases.map(c => [c.description, c]))('%s', async (_, contractCase) => {
 *         expect(await contractCase.run(env, fixture)).toEqual([]);
 *     });
 * });
 * ```
 *
 * @docsCategory testing
 * @docsPage Search plugin contract
 * @since 4.0.0
 */
export const searchContractCases: readonly SearchContractCase[] = [
    groupedCounts,
    filtersBeforeGrouping,
    priceRangeFilter,
    storeIsolation,
    marketPrices,
    marketAssortment,
    unpricedLast,
    unpricedOutOfPriceFilters,
    priceStats,
    buyerVisibility,
    salesChannelAssortment,
    purchasable,
    buyBoxAndOffers,
    sellerOnlyCatalog,
    sellerOnlyOffers,
    languages,
];
