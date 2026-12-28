import { DEFAULT_APIKEY_HEADER_KEY } from '@vendure/common/lib/shared-constants';
import { DocumentNode } from 'graphql';
import gql from 'graphql-tag';

import { SimpleGraphQLClient } from '../simple-graphql-client';

import {
    BehaviourProbe,
    BehaviourSnapshot,
    OrderDestination,
    RehearsalClients,
    RehearsalPlan,
    StorefrontSnapshot,
} from './types';

const FORBIDDEN = 'forbidden';
const PAGE = 100;

interface PagedList<T> {
    items: T[];
    totalItems: number;
}

/**
 * Reads every page of the list `field` of the query, which takes `$skip` and `$take` and sorts by
 * id, so that a list longer than one page is neither cut short nor read in a different order.
 */
async function readAll<T>(
    client: SimpleGraphQLClient,
    document: DocumentNode,
    field: string,
    variables: Record<string, unknown> = {},
): Promise<T[]> {
    const items: T[] = [];
    let totalItems = Number.POSITIVE_INFINITY;
    while (items.length < totalItems) {
        const result = await client.query<Record<string, PagedList<T>>>(document, {
            ...variables,
            skip: items.length,
            take: PAGE,
        });
        const page = result[field];
        totalItems = page.totalItems;
        if (page.items.length === 0 && items.length < totalItems) {
            throw new Error(`${field}: an empty page after ${items.length} of ${totalItems} items`);
        }
        items.push(...page.items);
    }
    return items;
}

/**
 * @description
 * Runs the probes of the plan, all four by default, and returns what they saw as plain JSON. Take
 * one snapshot before a migration and one after, and compare them with {@link compareBehaviour}.
 *
 * It only reads, except for the buyers' carts: each buyer's cart gets the products of the plan and
 * is then emptied, so the buyer is left with an empty active order. The orders probes leave out
 * active orders.
 *
 * A server caches sessions and the scope of each token, so clear those caches after migrating and
 * before the second snapshot.
 *
 * @example
 * ```ts
 * const before = await captureBehaviour({ adminClient, shopClient }, plan);
 * await migrate();
 * const after = await captureBehaviour({ adminClient, shopClient }, plan);
 * expect(compareBehaviour(before, after).differences).toEqual([]);
 * ```
 *
 * @docsCategory testing
 * @docsPage Migration rehearsal
 * @docsWeight 0
 * @since 4.0.0
 */
export async function captureBehaviour(
    clients: RehearsalClients,
    plan: RehearsalPlan,
): Promise<BehaviourSnapshot> {
    const run = (probe: BehaviourProbe) => !plan.probes || plan.probes.includes(probe);
    const snapshot: BehaviourSnapshot = {};
    try {
        if (run('visibleOrders')) {
            snapshot.visibleOrders = await probeVisibleOrders(clients.adminClient, plan);
        }
        if (run('orderDestinations')) {
            snapshot.orderDestinations = await probeOrderDestinations(clients.adminClient, plan);
        }
        if (run('buyerPays')) {
            snapshot.buyerPays = await probeBuyerPays(clients.shopClient, plan);
        }
        if (run('storefronts')) {
            snapshot.storefronts = await probeStorefronts(clients.shopClient, plan);
        }
    } finally {
        clients.adminClient.setSalesChannelToken(null);
        clients.shopClient.setSalesChannelToken(null);
        clients.shopClient.setMarketCode(null);
    }
    return snapshot;
}

/**
 * @description
 * The `visibleOrders` probe of {@link captureBehaviour}: the codes of the orders, other than
 * active ones, which the SuperAdmin, each Administrator and each API key can list with each token,
 * or `'forbidden'`. The actors are named `superadmin`, `admin:<name>` and `apiKey:<name>`.
 *
 * @docsCategory testing
 * @docsPage Migration rehearsal
 * @since 4.0.0
 */
export async function probeVisibleOrders(
    adminClient: SimpleGraphQLClient,
    plan: RehearsalPlan,
): Promise<NonNullable<BehaviourSnapshot['visibleOrders']>> {
    const result: NonNullable<BehaviourSnapshot['visibleOrders']> = {};
    const readEachToken = async (actor: string) => {
        result[actor] = {};
        for (const [name, { token }] of sortedEntries(plan.tokens)) {
            adminClient.setSalesChannelToken(token);
            result[actor][name] = await readOrderCodes(adminClient);
        }
    };
    await adminClient.asSuperAdmin();
    await readEachToken('superadmin');
    for (const [name, credentials] of sortedEntries(plan.admins ?? {})) {
        adminClient.setSalesChannelToken(null);
        await adminClient.asUserWithCredentials(credentials.emailAddress, credentials.password);
        await readEachToken(`admin:${name}`);
    }
    const header = plan.apiKeyHeader ?? DEFAULT_APIKEY_HEADER_KEY;
    for (const [name, secret] of sortedEntries(plan.apiKeys ?? {})) {
        adminClient.setSalesChannelToken(null);
        await adminClient.asAnonymousUser();
        adminClient.setHeader('Authorization', null);
        adminClient.setHeader(header, secret);
        try {
            await readEachToken(`apiKey:${name}`);
        } finally {
            adminClient.setHeader(header, null);
        }
    }
    adminClient.setSalesChannelToken(null);
    await adminClient.asSuperAdmin();
    return result;
}

async function readOrderCodes(adminClient: SimpleGraphQLClient): Promise<string[] | typeof FORBIDDEN> {
    try {
        const orders = await readAll<{ code: string }>(adminClient, orderCodesDocument, 'orders');
        return orders.map(o => o.code).sort((a, b) => a.localeCompare(b));
    } catch (e: unknown) {
        if (e instanceof Error && /not currently authorized|FORBIDDEN/.test(e.message)) {
            return FORBIDDEN;
        }
        throw e;
    }
}

/**
 * @description
 * The `orderDestinations` probe of {@link captureBehaviour}: for each token of the plan, and each
 * order other than active ones which the SuperAdmin lists with it, the order's Store, Market,
 * SalesChannel and Seller, its aggregate order and that order's Store, and the Seller and unit
 * price of each line.
 *
 * @docsCategory testing
 * @docsPage Migration rehearsal
 * @since 4.0.0
 */
export async function probeOrderDestinations(
    adminClient: SimpleGraphQLClient,
    plan: RehearsalPlan,
): Promise<Record<string, Record<string, OrderDestination>>> {
    await adminClient.asSuperAdmin();
    adminClient.setSalesChannelToken(null);
    const stores = await readAll<{ id: string; code: string }>(adminClient, storeNamesDocument, 'stores');
    const sellers = await readAll<{ id: string; name: string }>(adminClient, sellerNamesDocument, 'sellers');
    const byId = (items: Array<{ id: string }>, label: (item: any) => string) =>
        new Map(items.map(item => [String(item.id), label(item)]));
    const storeName = byId(stores, s => s.code);
    // The SalesChannels of each Store: the query lists those of one Store
    const salesChannels: Array<{ id: string; code: string }> = [];
    for (const { id } of stores) {
        salesChannels.push(
            ...(await readAll<{ id: string; code: string }>(
                adminClient,
                salesChannelNamesDocument,
                'salesChannels',
                { storeId: id },
            )),
        );
    }
    const salesChannelName = byId(salesChannels, c => c.code);
    const sellerName = byId(sellers, s => s.name);
    const name = (map: Map<string, string>, id: string | null | undefined) =>
        id == null ? null : (map.get(String(id)) ?? `#${String(id)}`);

    const result: Record<string, Record<string, OrderDestination>> = {};
    for (const [tokenName, { token }] of sortedEntries(plan.tokens)) {
        adminClient.setSalesChannelToken(token);
        const orders = await readAll<DestinationRow>(adminClient, orderDestinationsDocument, 'orders');
        const destinations: Record<string, OrderDestination> = {};
        for (const order of orders) {
            destinations[order.code] = {
                type: order.type,
                store: name(storeName, order.storeId),
                market: order.market?.code ?? null,
                salesChannel: name(salesChannelName, order.salesChannelId),
                seller: name(sellerName, order.sellerId),
                aggregateOrder: order.aggregateOrder?.code ?? null,
                aggregateStore: name(storeName, order.aggregateOrder?.storeId),
                // The API gives the lines in no set order, which differs between databases
                lines: order.lines
                    .map(
                        line =>
                            `${line.productVariant.sku}: ${name(sellerName, line.sellerId) ?? 'shop'} at ${line.unitPrice}`,
                    )
                    .sort((a, b) => a.localeCompare(b)),
            };
        }
        result[tokenName] = sortedRecord(destinations);
    }
    adminClient.setSalesChannelToken(null);
    return result;
}

interface DestinationRow {
    code: string;
    type: string;
    storeId: string | null;
    market: { code: string } | null;
    salesChannelId: string | null;
    sellerId: string | null;
    aggregateOrder: { code: string; storeId: string | null } | null;
    lines: Array<{ sellerId: string | null; unitPrice: number; productVariant: { sku: string } }>;
}

/**
 * @description
 * The `buyerPays` probe of {@link captureBehaviour}: each buyer of the plan signs in with the
 * token, puts the first variant of each product in the cart, one of each, and the probe reads the
 * unit price of each line and the subtotal, without and with tax. It buys the variant's
 * `defaultOffer`, as a storefront does: it passes the offer's Seller to `addItemToOrder`, so that a
 * variant which only a Seller sells is bought from that Seller. A product which can't be added
 * gives the error code instead. The cart is emptied afterwards.
 *
 * @docsCategory testing
 * @docsPage Migration rehearsal
 * @since 4.0.0
 */
export async function probeBuyerPays(
    shopClient: SimpleGraphQLClient,
    plan: RehearsalPlan,
): Promise<NonNullable<BehaviourSnapshot['buyerPays']>> {
    const result: NonNullable<BehaviourSnapshot['buyerPays']> = {};
    for (const buyer of plan.buyers ?? []) {
        const { token } = plan.tokens[buyer.token];
        shopClient.setSalesChannelToken(token);
        await shopClient.asUserWithCredentials(buyer.emailAddress, buyer.password);
        const products = await readAll<{
            slug: string;
            variants: Array<{ id: string; defaultOffer: { sellerId: string | null } | null }>;
        }>(shopClient, productVariantIdsDocument, 'products');
        const lines: Record<string, string> = {};
        let subTotal = '';
        for (const slug of [...buyer.productSlugs].sort((a, b) => a.localeCompare(b))) {
            const variant = products.find(p => p.slug === slug)?.variants[0];
            if (!variant) {
                lines[slug] = 'not listed';
                continue;
            }
            const variantId = variant.id;
            const { addItemToOrder } = await shopClient.query<{ addItemToOrder: AddItemResult }>(
                addItemDocument,
                { productVariantId: variantId, sellerId: variant.defaultOffer?.sellerId ?? null },
            );
            if (!addItemToOrder.lines) {
                lines[slug] = addItemToOrder.errorCode ?? 'error';
                continue;
            }
            const line = addItemToOrder.lines.find(l => l.productVariant.id === variantId);
            lines[slug] = `${line?.unitPrice ?? '-'}/${line?.unitPriceWithTax ?? '-'}`;
            subTotal = `${addItemToOrder.subTotal ?? '-'}/${addItemToOrder.subTotalWithTax ?? '-'}`;
        }
        result[`${buyer.token} ${buyer.emailAddress}`] = { lines, subTotal };
        await shopClient.query(removeAllLinesDocument);
        await shopClient.asAnonymousUser();
    }
    shopClient.setSalesChannelToken(null);
    return sortedRecord(result);
}

interface AddItemResult {
    errorCode?: string;
    subTotal?: number;
    subTotalWithTax?: number;
    lines?: Array<{ unitPrice: number; unitPriceWithTax: number; productVariant: { id: string } }>;
}

/**
 * @description
 * The `storefronts` probe of {@link captureBehaviour}: what each token, and each of its other
 * Markets, opens for an anonymous shopper: with `readScope` the Store, Market and SalesChannel,
 * and the first page of products by id with their variants' prices, whether they can be bought,
 * and their `defaultOffer`: its Seller and prices.
 *
 * @docsCategory testing
 * @docsPage Migration rehearsal
 * @since 4.0.0
 */
export async function probeStorefronts(
    shopClient: SimpleGraphQLClient,
    plan: RehearsalPlan,
): Promise<Record<string, StorefrontSnapshot>> {
    const result: Record<string, StorefrontSnapshot> = {};
    const document = plan.readScope ? storefrontWithScopeDocument : storefrontDocument;
    for (const [name, { token, marketCodes }] of sortedEntries(plan.tokens)) {
        // With the token set: a Store with several SalesChannels refuses a request without one
        shopClient.setSalesChannelToken(token);
        // The Market of the previous token's last request may not be one of this token's
        shopClient.setMarketCode(null);
        await shopClient.asAnonymousUser();
        for (const marketCode of [null, ...(marketCodes ?? [])]) {
            shopClient.setMarketCode(marketCode);
            const view = await shopClient.query<StorefrontRow>(document, { take: plan.firstPage ?? 20 });
            result[marketCode ? `${name} ${marketCode}` : name] = {
                channel: view.activeScope.store.code,
                ...(view.rehearsalScope ? { scope: view.rehearsalScope } : {}),
                totalItems: view.products.totalItems,
                products: Object.fromEntries(
                    view.products.items.map(product => [
                        product.slug,
                        Object.fromEntries(product.variants.map(({ sku, ...variant }) => [sku, variant])),
                    ]),
                ),
            };
        }
    }
    shopClient.setMarketCode(null);
    shopClient.setSalesChannelToken(null);
    return result;
}

interface StorefrontRow {
    activeScope: { store: { code: string } };
    rehearsalScope?: Record<string, string | null>;
    products: {
        totalItems: number;
        items: Array<{ slug: string; variants: Array<{ sku: string } & Record<string, unknown>> }>;
    };
}

function sortedEntries<T>(record: Record<string, T>): Array<[string, T]> {
    return Object.entries(record).sort(([a], [b]) => a.localeCompare(b));
}

function sortedRecord<T>(record: Record<string, T>): Record<string, T> {
    return Object.fromEntries(sortedEntries(record));
}

const orderCodesDocument = gql`
    query RehearsalOrderCodes($skip: Int!, $take: Int!) {
        orders(options: { skip: $skip, take: $take, sort: { id: ASC }, filter: { active: { eq: false } } }) {
            totalItems
            items {
                code
            }
        }
    }
`;

const storeNamesDocument = gql`
    query RehearsalStoreNames($skip: Int!, $take: Int!) {
        stores(options: { skip: $skip, take: $take, sort: { id: ASC } }) {
            totalItems
            items {
                id
                code
            }
        }
    }
`;

const sellerNamesDocument = gql`
    query RehearsalSellerNames($skip: Int!, $take: Int!) {
        sellers(options: { skip: $skip, take: $take, sort: { id: ASC } }) {
            totalItems
            items {
                id
                name
            }
        }
    }
`;

const salesChannelNamesDocument = gql`
    query RehearsalSalesChannelNames($storeId: ID!, $skip: Int!, $take: Int!) {
        salesChannels(storeId: $storeId, options: { skip: $skip, take: $take, sort: { id: ASC } }) {
            totalItems
            items {
                id
                code
            }
        }
    }
`;

const orderDestinationsDocument = gql`
    query RehearsalOrderDestinations($skip: Int!, $take: Int!) {
        orders(options: { skip: $skip, take: $take, sort: { id: ASC }, filter: { active: { eq: false } } }) {
            totalItems
            items {
                code
                type
                storeId
                market {
                    code
                }
                salesChannelId
                sellerId
                aggregateOrder {
                    code
                    storeId
                }
                lines {
                    sellerId
                    unitPrice
                    productVariant {
                        sku
                    }
                }
            }
        }
    }
`;

const productVariantIdsDocument = gql`
    query RehearsalVariantIds($skip: Int!, $take: Int!) {
        products(options: { skip: $skip, take: $take, sort: { id: ASC } }) {
            totalItems
            items {
                slug
                variants {
                    id
                    defaultOffer {
                        sellerId
                    }
                }
            }
        }
    }
`;

const addItemDocument = gql`
    mutation RehearsalAddItem($productVariantId: ID!, $sellerId: ID) {
        addItemToOrder(productVariantId: $productVariantId, quantity: 1, sellerId: $sellerId) {
            ... on Order {
                subTotal
                subTotalWithTax
                lines {
                    unitPrice
                    unitPriceWithTax
                    productVariant {
                        id
                    }
                }
            }
            ... on ErrorResult {
                errorCode
            }
        }
    }
`;

const removeAllLinesDocument = gql`
    mutation RehearsalRemoveAllLines {
        removeAllOrderLines {
            ... on Order {
                id
            }
        }
    }
`;

// The snapshot keeps the name `channel` for the Store code, so that the committed baselines,
// captured from v3 data, still compare.
const storefrontFields = `
    activeScope {
        store {
            code
        }
    }
    products(options: { take: $take, sort: { id: ASC } }) {
        totalItems
        items {
            slug
            variants {
                sku
                currencyCode
                price
                priceWithTax
                purchasable {
                    isPurchasable
                    reason
                }
                defaultOffer {
                    sellerId
                    price
                    priceWithTax
                }
            }
        }
    }
`;

const storefrontDocument = gql`
    query RehearsalStorefront($take: Int!) {
        ${storefrontFields}
    }
`;

const storefrontWithScopeDocument = gql`
    query RehearsalStorefrontWithScope($take: Int!) {
        rehearsalScope {
            store
            market
            salesChannel
            currencyCode
            languageCode
        }
        ${storefrontFields}
    }
`;
