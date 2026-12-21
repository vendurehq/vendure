import { AssortmentMode } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { EntityManager, SelectQueryBuilder } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { Market } from '../../../entity/market/market.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { SalesChannel } from '../../../entity/sales-channel/sales-channel.entity';

// The Market and SalesChannel gates of the catalog (RFC 6.5, 6.6). They come after the Listing
// gate of the Store (`ChannelEnabledChecker`), and the same for every buyer:
//
// * MARKET_EXCLUDED: the request's Market excludes the variant or its Product.
// * NOT_IN_SALES_CHANNEL: the request's SalesChannel does not offer it. Under `ALL_EXCEPT` its
//   list names the variant or its Product, under `ONLY` it names neither.
//
// The Shop API catalog reads, their counts and the purchasable status all build their SQL here, so
// they agree on what is hidden.

/**
 * @description
 * The Market and SalesChannel gates which apply to a request. A gate is left out when it can't hide
 * anything: a Market with no exclusions, or an `ALL_EXCEPT` SalesChannel with an empty list. So the
 * default catalog adds no SQL.
 *
 * @internal
 */
export interface CatalogGates {
    /** The Market whose exclusions apply */
    marketId?: ID;
    /** The SalesChannel whose assortment list applies */
    salesChannel?: { id: ID; assortment: AssortmentMode };
}

export type CatalogGateReason = 'MARKET_EXCLUDED' | 'NOT_IN_SALES_CHANNEL';

/**
 * The owners of the catalog lists: a Market's exclusions and a SalesChannel's assortment list.
 *
 * @internal
 */
export type CatalogLinkOwner = typeof Market | typeof SalesChannel;

/**
 * Whether the Market has exclusions, or the SalesChannel has an assortment list.
 *
 * @internal
 */
export type CatalogLinksLookup = (owner: CatalogLinkOwner, ownerId: ID) => Promise<boolean>;

/**
 * @description
 * Finds the gates of the request's Market and SalesChannel. A context with neither, such as one
 * built by hand from a Store, has no gates. Whether the Market and SalesChannel have lists is
 * read with `lookup`, such as `StoreService.hasCatalogLinks()`, which caches it, or else from the
 * database.
 *
 * @internal
 */
export async function findCatalogGates(
    manager: EntityManager,
    ctx: RequestContext,
    lookup: CatalogLinksLookup = (owner, ownerId) =>
        catalogLinksExist(manager, owner, ownerId, catalogLinkPropertiesOf(owner)),
): Promise<CatalogGates> {
    const market = ctx.market;
    const salesChannel = ctx.salesChannel;
    const assortment = salesChannel?.assortment ?? AssortmentMode.ALL_EXCEPT;
    const [marketHasRows, salesChannelHasRows] = await Promise.all([
        market ? lookup(Market, market.id) : false,
        salesChannel && assortment === AssortmentMode.ALL_EXCEPT
            ? lookup(SalesChannel, salesChannel.id)
            : true,
    ]);
    return {
        marketId: market && marketHasRows ? market.id : undefined,
        salesChannel: salesChannel && salesChannelHasRows ? { id: salesChannel.id, assortment } : undefined,
    };
}

/**
 * The Product and variant links of the Market's exclusions, or of the SalesChannel's assortment.
 *
 * @internal
 */
export function catalogLinkPropertiesOf(owner: CatalogLinkOwner): [CatalogLinkProperty, CatalogLinkProperty] {
    return owner === Market
        ? ['excludedProducts', 'excludedVariants']
        : ['assortmentProducts', 'assortmentVariants'];
}

/**
 * @description
 * True if no gate applies.
 *
 * @internal
 */
export function catalogGatesAreOpen(gates: CatalogGates): boolean {
    return gates.marketId == null && gates.salesChannel == null;
}

/**
 * @description
 * Returns the SQL condition that the ProductVariant at `alias` fails the given gate, or undefined
 * if the gate does not apply. The parameters are set on the query.
 *
 * @internal
 */
export function catalogGateFailsCondition(
    qb: SelectQueryBuilder<any>,
    gates: CatalogGates,
    alias: string,
    reason: CatalogGateReason,
): string | undefined {
    if (reason === 'MARKET_EXCLUDED') {
        return gates.marketId == null
            ? undefined
            : linkedCondition(qb, Market, gates.marketId, ['excludedProducts', 'excludedVariants'], alias);
    }
    if (!gates.salesChannel) {
        return;
    }
    const listed = linkedCondition(
        qb,
        SalesChannel,
        gates.salesChannel.id,
        ['assortmentProducts', 'assortmentVariants'],
        alias,
    );
    return gates.salesChannel.assortment === AssortmentMode.ONLY ? `NOT ${listed}` : listed;
}

/**
 * @description
 * Returns the SQL condition that the ProductVariant at `alias` passes every gate, or undefined if
 * none applies.
 *
 * @internal
 */
export function variantPassesCatalogGatesCondition(
    qb: SelectQueryBuilder<any>,
    gates: CatalogGates,
    alias: string,
): string | undefined {
    const fails = (['MARKET_EXCLUDED', 'NOT_IN_SALES_CHANNEL'] as const)
        .map(reason => catalogGateFailsCondition(qb, gates, alias, reason))
        .filter((condition): condition is string => condition != null);
    return fails.length ? `NOT (${fails.join(' OR ')})` : undefined;
}

/**
 * @description
 * Returns the SQL condition that the Product at `alias` has a ProductVariant which passes every
 * gate, or undefined if none applies. A Product is visible when one of its variants is, so
 * `restrictVariant` adds the other conditions a visible variant meets (enabled, listed and priced
 * in the Store) to the subquery on the variant at the given alias.
 *
 * @internal
 */
export function productPassesCatalogGatesCondition(
    qb: SelectQueryBuilder<any>,
    gates: CatalogGates,
    alias: string,
    restrictVariant: (sub: SelectQueryBuilder<any>, variantAlias: string) => void,
): string | undefined {
    if (catalogGatesAreOpen(gates)) {
        return;
    }
    const variantAlias = `${alias}__gateVariant${nextSuffix(qb)}`;
    const sub = qb
        .subQuery()
        .select('1')
        .from(ProductVariant, variantAlias)
        .where(`${variantAlias}.productId = ${alias}.id`)
        .andWhere(`${variantAlias}.deletedAt IS NULL`);
    restrictVariant(sub, variantAlias);
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    sub.andWhere(variantPassesCatalogGatesCondition(sub, gates, variantAlias)!);
    return `EXISTS ${sub.getQuery()}`;
}

export type CatalogLinkProperty =
    | 'excludedProducts'
    | 'excludedVariants'
    | 'assortmentProducts'
    | 'assortmentVariants';

/**
 * The Market's or SalesChannel's Product link names the variant's Product, or its variant link names
 * the variant itself.
 */
function linkedCondition(
    qb: SelectQueryBuilder<any>,
    owner: CatalogLinkOwner,
    ownerId: ID,
    [productProperty, variantProperty]: [CatalogLinkProperty, CatalogLinkProperty],
    alias: string,
): string {
    const n = nextSuffix(qb);
    const ownerParam = `catalogGate${n}Owner`;
    qb.setParameter(ownerParam, ownerId);
    const link = (property: CatalogLinkProperty, targetRef: string, suffix: string) => {
        const junction = getJunction(qb.connection.manager, owner, property);
        const linkAlias = `${alias}__gate${n}${suffix}`;
        return `EXISTS ${qb
            .subQuery()
            .select('1')
            .from(junction.table, linkAlias)
            .where(`${linkAlias}.${junction.ownerColumn} = :${ownerParam}`)
            .andWhere(`${linkAlias}.${junction.targetColumn} = ${targetRef}`)
            .getQuery()}`;
    };
    return `(${link(productProperty, `${alias}.productId`, 'p')} OR ${link(variantProperty, `${alias}.id`, 'v')})`;
}

/**
 * Whether the owner has any of the links, in one query for the Product and the variant link.
 *
 * @internal
 */
export async function catalogLinksExist(
    manager: EntityManager,
    owner: CatalogLinkOwner,
    ownerId: ID,
    properties: CatalogLinkProperty[],
): Promise<boolean> {
    const qb = manager
        .getRepository(owner)
        .createQueryBuilder('owner')
        .select('owner.id', 'id')
        .where('owner.id = :ownerId', { ownerId });
    const links = properties.map((property, i) => {
        const junction = getJunction(manager, owner, property);
        return `EXISTS ${qb
            .subQuery()
            .select('1')
            .from(junction.table, `link${i}`)
            .where(`link${i}.${junction.ownerColumn} = owner.id`)
            .getQuery()}`;
    });
    return (await qb.andWhere(`(${links.join(' OR ')})`).getRawOne()) != null;
}

/**
 * The junction table of a many-to-many link, and its columns.
 *
 * @internal
 */
export function getJunction(
    manager: EntityManager,
    owner: CatalogLinkOwner,
    property: CatalogLinkProperty,
): { table: string; ownerColumn: string; targetColumn: string } {
    const relation = manager.connection.getMetadata(owner).findRelationWithPropertyPath(property);
    const junction = relation?.junctionEntityMetadata;
    if (!relation || !junction) {
        throw new Error(`${owner.name}.${property} is not a many-to-many relation`);
    }
    return {
        table: junction.name,
        ownerColumn: relation.joinColumns[0].propertyName,
        targetColumn: relation.inverseJoinColumns[0].propertyName,
    };
}

// Like the suffix of the Store catalog conditions: unique within the whole query, so that the
// aliases and parameters of several conditions, also nested ones, never clash.
function nextSuffix(qb: SelectQueryBuilder<any>): number {
    let root: any = qb;
    while (root.parentQueryBuilder) {
        root = root.parentQueryBuilder;
    }
    const parameters = root.expressionMap.parameters as Record<string, unknown>;
    let n = 0;
    while (`catalogGate${n}Reserved` in parameters) {
        n++;
    }
    root.setParameter(`catalogGate${n}Reserved`, true);
    return n;
}
