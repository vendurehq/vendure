import { DEFAULT_APIKEY_HEADER_KEY } from '@vendure/common/lib/shared-constants';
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
        clients.adminClient.setChannelToken(null);
        clients.shopClient.setChannelToken(null);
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
            adminClient.setChannelToken(token);
            result[actor][name] = await readOrderCodes(adminClient);
        }
    };
    await adminClient.asSuperAdmin();
    await readEachToken('superadmin');
    for (const [name, credentials] of sortedEntries(plan.admins ?? {})) {
        adminClient.setChannelToken(null);
        await adminClient.asUserWithCredentials(credentials.emailAddress, credentials.password);
        await readEachToken(`admin:${name}`);
    }
    const header = plan.apiKeyHeader ?? DEFAULT_APIKEY_HEADER_KEY;
    for (const [name, secret] of sortedEntries(plan.apiKeys ?? {})) {
        adminClient.setChannelToken(null);
        await adminClient.asAnonymousUser();
        adminClient.setHeader('Authorization', null);
        adminClient.setHeader(header, secret);
        try {
            await readEachToken(`apiKey:${name}`);
        } finally {
            adminClient.setHeader(header, null);
        }
    }
    adminClient.setChannelToken(null);
    await adminClient.asSuperAdmin();
    return result;
}

async function readOrderCodes(adminClient: SimpleGraphQLClient): Promise<string[] | typeof FORBIDDEN> {
    try {
        const { orders } = await adminClient.query<{ orders: { items: Array<{ code: string }> } }>(
            orderCodesDocument,
            { take: PAGE },
        );
        return orders.items.map(o => o.code).sort((a, b) => a.localeCompare(b));
    } catch (e: unknown) {
        if (e instanceof Error && /not currently authorized|FORBIDDEN/.test(e.message)) {
            return FORBIDDEN;
        }
        throw e;
    }
}

/**
 * @description
 * The `orderDestinations` probe of {@link captureBehaviour}: for each order other than active
 * ones, which the SuperAdmin can list with any token of the plan, its Store, Market, SalesChannel
 * and Seller, its aggregate order and that order's Store, and the Seller and unit price of each
 * line. While Channels exist, a Store and its
 * SalesChannel have the id of their Channel, which names them here by its code.
 *
 * @docsCategory testing
 * @docsPage Migration rehearsal
 * @since 4.0.0
 */
export async function probeOrderDestinations(
    adminClient: SimpleGraphQLClient,
    plan: RehearsalPlan,
): Promise<Record<string, OrderDestination>> {
    await adminClient.asSuperAdmin();
    adminClient.setChannelToken(null);
    const names = await adminClient.query<{
        channels: { items: Array<{ id: string; code: string }> };
        sellers: { items: Array<{ id: string; name: string }> };
    }>(destinationNamesDocument, { take: PAGE });
    const byId = (items: Array<{ id: string }>, label: (item: any) => string) =>
        new Map(items.map(item => [String(item.id), label(item)]));
    const storeName = byId(names.channels.items, c => c.code);
    // The SalesChannels of each Store: the query lists those of one Store
    const salesChannels: Array<{ id: string; code: string }> = [];
    for (const { id } of names.channels.items) {
        const { salesChannels: ofStore } = await adminClient.query<{
            salesChannels: { items: Array<{ id: string; code: string }> };
        }>(salesChannelNamesDocument, { storeId: id, take: PAGE });
        salesChannels.push(...ofStore.items);
    }
    const salesChannelName = byId(salesChannels, c => c.code);
    const sellerName = byId(names.sellers.items, s => s.name);
    const name = (map: Map<string, string>, id: string | null | undefined) =>
        id == null ? null : (map.get(String(id)) ?? `#${String(id)}`);

    const result: Record<string, OrderDestination> = {};
    for (const [, { token }] of sortedEntries(plan.tokens)) {
        adminClient.setChannelToken(token);
        const { orders } = await adminClient.query<{ orders: { items: DestinationRow[] } }>(
            orderDestinationsDocument,
            { take: PAGE },
        );
        for (const order of orders.items) {
            result[order.code] = {
                type: order.type,
                store: name(storeName, order.storeId),
                market: order.market?.code ?? null,
                salesChannel: name(salesChannelName, order.salesChannelId),
                seller: name(sellerName, order.sellerId),
                aggregateOrder: order.aggregateOrder?.code ?? null,
                aggregateStore: name(storeName, order.aggregateOrder?.storeId),
                lines: order.lines.map(
                    line =>
                        `${line.productVariant.sku}: ${name(sellerName, line.sellerId) ?? 'shop'} at ${line.unitPrice}`,
                ),
            };
        }
    }
    adminClient.setChannelToken(null);
    return sortedRecord(result);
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
 * unit price of each line and the subtotal, without and with tax. A product which can't be added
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
        shopClient.setChannelToken(token);
        await shopClient.asUserWithCredentials(buyer.emailAddress, buyer.password);
        const { products } = await shopClient.query<{
            products: { items: Array<{ slug: string; variants: Array<{ id: string }> }> };
        }>(productVariantIdsDocument, { take: PAGE });
        const lines: Record<string, string> = {};
        let subTotal = '';
        for (const slug of [...buyer.productSlugs].sort((a, b) => a.localeCompare(b))) {
            const variantId = products.items.find(p => p.slug === slug)?.variants[0]?.id;
            if (!variantId) {
                lines[slug] = 'not listed';
                continue;
            }
            const { addItemToOrder } = await shopClient.query<{ addItemToOrder: AddItemResult }>(
                addItemDocument,
                { productVariantId: variantId },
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
    shopClient.setChannelToken(null);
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
 * Markets, opens for an anonymous shopper: the active Channel, with `readScope` the Store, Market
 * and SalesChannel, and the first page of products by id with their variants' prices and whether
 * they can be bought.
 *
 * @docsCategory testing
 * @docsPage Migration rehearsal
 * @since 4.0.0
 */
export async function probeStorefronts(
    shopClient: SimpleGraphQLClient,
    plan: RehearsalPlan,
): Promise<Record<string, StorefrontSnapshot>> {
    await shopClient.asAnonymousUser();
    const result: Record<string, StorefrontSnapshot> = {};
    const document = plan.readScope ? storefrontWithScopeDocument : storefrontDocument;
    for (const [name, { token, marketCodes }] of sortedEntries(plan.tokens)) {
        shopClient.setChannelToken(token);
        for (const marketCode of [null, ...(marketCodes ?? [])]) {
            shopClient.setMarketCode(marketCode);
            const view = await shopClient.query<StorefrontRow>(document, { take: plan.firstPage ?? 20 });
            result[marketCode ? `${name} ${marketCode}` : name] = {
                channel: view.activeChannel.code,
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
    shopClient.setChannelToken(null);
    return result;
}

interface StorefrontRow {
    activeChannel: { code: string };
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
    query RehearsalOrderCodes($take: Int!) {
        orders(options: { take: $take, filter: { active: { eq: false } } }) {
            items {
                code
            }
        }
    }
`;

const destinationNamesDocument = gql`
    query RehearsalDestinationNames($take: Int!) {
        channels(options: { take: $take }) {
            items {
                id
                code
            }
        }
        sellers(options: { take: $take }) {
            items {
                id
                name
            }
        }
    }
`;

const salesChannelNamesDocument = gql`
    query RehearsalSalesChannelNames($storeId: ID!, $take: Int!) {
        salesChannels(storeId: $storeId, options: { take: $take }) {
            items {
                id
                code
            }
        }
    }
`;

const orderDestinationsDocument = gql`
    query RehearsalOrderDestinations($take: Int!) {
        orders(options: { take: $take, filter: { active: { eq: false } } }) {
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
    query RehearsalVariantIds($take: Int!) {
        products(options: { take: $take }) {
            items {
                slug
                variants {
                    id
                }
            }
        }
    }
`;

const addItemDocument = gql`
    mutation RehearsalAddItem($productVariantId: ID!) {
        addItemToOrder(productVariantId: $productVariantId, quantity: 1) {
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

const storefrontFields = `
    activeChannel {
        code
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
