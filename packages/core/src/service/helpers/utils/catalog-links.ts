import { ID } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';

import { RequestContext } from '../../../api/common/request-context';
import { EntityNotFoundError } from '../../../common/error/errors';
import { idsAreEqual } from '../../../common/utils';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Market } from '../../../entity/market/market.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { Product } from '../../../entity/product/product.entity';
import { SalesChannel } from '../../../entity/sales-channel/sales-channel.entity';
import { storeCatalogConditionOrThrow } from '../channel-assignment/store-catalog-membership';
import { CatalogLinkProperty, getJunction } from '../channel-enabled-checker/catalog-gates';

// The Product and ProductVariant lists of a Market (its exclusions) and of a SalesChannel (its
// assortment list). Each is a pair of many-to-many links: one to Products, one to variants.

type CatalogLinkOwner = typeof Market | typeof SalesChannel;

/**
 * The Product and the variant link of an owner.
 *
 * @internal
 */
export type CatalogLinkPair = [products: CatalogLinkProperty, variants: CatalogLinkProperty];

/**
 * @internal
 */
export interface CatalogLinksInput {
    productIds?: ID[] | null;
    productVariantIds?: ID[] | null;
}

/**
 * Returns the ids of the Products and ProductVariants in the owner's lists.
 *
 * @internal
 */
export async function getCatalogLinkIds(
    connection: TransactionalConnection,
    ctx: RequestContext,
    owner: CatalogLinkOwner,
    ownerId: ID,
    [productProperty, variantProperty]: CatalogLinkPair,
): Promise<{ productIds: ID[]; productVariantIds: ID[] }> {
    const [productIds, productVariantIds] = await Promise.all(
        [productProperty, variantProperty].map(property =>
            getLinkedIds(connection, ctx, owner, ownerId, property),
        ),
    );
    return { productIds, productVariantIds };
}

/**
 * Adds Products and ProductVariants to the owner's lists. They must be in the catalog of the
 * owner's Store. Ids already in a list are skipped.
 *
 * @internal
 */
export async function addCatalogLinks(
    connection: TransactionalConnection,
    ctx: RequestContext,
    owner: CatalogLinkOwner,
    { id: ownerId, storeId }: { id: ID; storeId: ID },
    [productProperty, variantProperty]: CatalogLinkPair,
    input: CatalogLinksInput,
): Promise<void> {
    const productIds = unique((input.productIds ?? []).map(String));
    const variantIds = unique((input.productVariantIds ?? []).map(String));
    await assertInStoreCatalog(connection, ctx, Product, storeId, productIds);
    await assertInStoreCatalog(connection, ctx, ProductVariant, storeId, variantIds);
    for (const [property, ids] of [
        [productProperty, productIds],
        [variantProperty, variantIds],
    ] as const) {
        const existing = await getLinkedIds(connection, ctx, owner, ownerId, property);
        const added = ids.filter(id => !existing.some(other => idsAreEqual(other, id)));
        if (added.length) {
            await relationOf(connection, ctx, owner, ownerId, property).add(added);
        }
    }
}

/**
 * Removes Products and ProductVariants from the owner's lists. Ids not in a list are ignored.
 *
 * @internal
 */
export async function removeCatalogLinks(
    connection: TransactionalConnection,
    ctx: RequestContext,
    owner: CatalogLinkOwner,
    ownerId: ID,
    [productProperty, variantProperty]: CatalogLinkPair,
    input: CatalogLinksInput,
): Promise<void> {
    for (const [property, ids] of [
        [productProperty, input.productIds],
        [variantProperty, input.productVariantIds],
    ] as const) {
        if (ids?.length) {
            await relationOf(connection, ctx, owner, ownerId, property).remove(unique(ids.map(String)));
        }
    }
}

/**
 * Empties the owner's lists.
 *
 * @internal
 */
export async function clearCatalogLinks(
    connection: TransactionalConnection,
    ctx: RequestContext,
    owner: CatalogLinkOwner,
    ownerId: ID,
    properties: CatalogLinkPair,
): Promise<void> {
    const manager = connection.getRepository(ctx, owner).manager;
    for (const property of properties) {
        const junction = getJunction(manager, owner, property);
        await manager
            .createQueryBuilder()
            .delete()
            .from(junction.table)
            .where(`${junction.ownerColumn} = :ownerId`, { ownerId })
            .execute();
    }
}

async function getLinkedIds(
    connection: TransactionalConnection,
    ctx: RequestContext,
    owner: CatalogLinkOwner,
    ownerId: ID,
    property: CatalogLinkProperty,
): Promise<ID[]> {
    const manager = connection.getRepository(ctx, owner).manager;
    const junction = getJunction(manager, owner, property);
    const rows: Array<{ id: ID }> = await manager
        .createQueryBuilder()
        .select(`link.${junction.targetColumn}`, 'id')
        .from(junction.table, 'link')
        .where(`link.${junction.ownerColumn} = :ownerId`, { ownerId })
        .orderBy(`link.${junction.targetColumn}`, 'ASC')
        .getRawMany();
    return rows.map(row => row.id);
}

function relationOf(
    connection: TransactionalConnection,
    ctx: RequestContext,
    owner: CatalogLinkOwner,
    ownerId: ID,
    property: CatalogLinkProperty,
) {
    return connection.getRepository(ctx, owner).createQueryBuilder().relation(owner, property).of(ownerId);
}

/**
 * Throws EntityNotFoundError for the first id which is not a Product or ProductVariant in the
 * Store's catalog (see the `member` condition of `storeCatalogCondition()`).
 */
async function assertInStoreCatalog(
    connection: TransactionalConnection,
    ctx: RequestContext,
    entityType: typeof Product | typeof ProductVariant,
    storeId: ID,
    ids: ID[],
): Promise<void> {
    if (!ids.length) {
        return;
    }
    const qb = connection
        .getRepository(ctx, entityType)
        .createQueryBuilder('entity')
        .select('entity.id', 'id')
        .where('entity.id IN (:...ids)', { ids })
        .andWhere('entity.deletedAt IS NULL');
    qb.andWhere(storeCatalogConditionOrThrow(qb, entityType, 'entity', storeId, 'member'));
    const found: Array<{ id: ID }> = await qb.getRawMany();
    const missing = ids.find(id => !found.some(row => idsAreEqual(row.id, id)));
    if (missing) {
        throw new EntityNotFoundError(entityType.name, missing);
    }
}
