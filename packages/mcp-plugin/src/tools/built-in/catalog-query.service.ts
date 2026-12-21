import { Injectable } from '@nestjs/common';
import { PaginatedList } from '@vendure/common/lib/shared-types';
import {
    BuyerVisibilityService,
    StoreAssignmentService,
    ChannelEnabledChecker,
    ConfigService,
    ID,
    ListQueryBuilder,
    ListQueryOptions,
    Product,
    ProductVariant,
    ProductVariantService,
    RequestContext,
    StockLevelService,
    TransactionalConnection,
    Translated,
    TranslatorService,
} from '@vendure/core';
import { FindOptionsWhere, IsNull, Raw } from 'typeorm';

@Injectable()
export class McpCatalogQueryService {
    constructor(
        private stockLevelService: StockLevelService,
        private readonly connection: TransactionalConnection,
        private readonly configService: ConfigService,
        private readonly productVariantService: ProductVariantService,
        private readonly listQueryBuilder: ListQueryBuilder,
        private readonly translator: TranslatorService,
        private readonly channelEnabledChecker: ChannelEnabledChecker,
        private readonly storeAssignmentService: StoreAssignmentService,
        private readonly buyerVisibilityService: BuyerVisibilityService,
    ) {}

    async variantsByProductId(
        ctx: RequestContext,
        productIds: ID[],
        options: { includeDisabled: boolean },
    ): Promise<Map<string, ProductVariant[]>> {
        const grouped = new Map<string, ProductVariant[]>();
        if (productIds.length === 0) {
            return grouped;
        }

        const query = this.connection
            .getRepository(ctx, ProductVariant)
            .createQueryBuilder('variant')
            .innerJoin('variant.product', 'product')
            .leftJoinAndSelect('variant.taxCategory', 'taxCategory')
            .where('variant.deletedAt IS NULL')
            .andWhere('product.deletedAt IS NULL')
            .andWhere('variant.productId IN (:...productIds)', { productIds })
            .orderBy('variant.id', 'ASC');
        if (options.includeDisabled) {
            // A global context without a Store reads the variants of every Store
            if (ctx.store || !ctx.isGlobal) {
                query.andWhere(
                    this.storeAssignmentService.storeCatalogConditionOrThrow(
                        query,
                        ProductVariant,
                        'variant',
                        ctx.storeId,
                        'member',
                        ctx,
                    ),
                );
            }
        } else {
            // Also restricts the query to the active Store and applies Market/SalesChannel gates.
            await this.channelEnabledChecker.applyToQuery(ctx, query, ProductVariant);
            await this.buyerVisibilityService.applyActiveBuyerVariantCondition(ctx, query, 'variant');
        }
        const variants = await this.withChannelPrice(ctx, await query.getMany());
        for (const variant of variants) {
            const key = String(variant.productId);
            const group = grouped.get(key);
            if (group) {
                group.push(variant);
            } else {
                grouped.set(key, [variant]);
            }
        }
        return grouped;
    }

    // The StockLevelService batches the StockLevel query for the whole page, and counts only the
    // StockLocations which serve the request.
    async withAvailableStock(
        ctx: RequestContext,
        variants: ProductVariant[],
    ): Promise<Array<{ variant: ProductVariant; stockOnHand: number }>> {
        return Promise.all(
            variants.map(async variant => {
                const { stockOnHand } = await this.stockLevelService.getAvailableStock(ctx, variant.id);
                return { variant, stockOnHand };
            }),
        );
    }

    // Mirrors ProductService.findAll, which can't take a collection filter, its where clause being fixed.
    async findPublicProducts(
        ctx: RequestContext,
        options: ListQueryOptions<Product>,
        collectionId?: ID,
    ): Promise<PaginatedList<Translated<Product>>> {
        const where: FindOptionsWhere<Product> = { deletedAt: IsNull() };
        if (collectionId != null) {
            where.id = await this.productIdInCollection(ctx, collectionId);
        }
        const qb = this.listQueryBuilder.build(Product, options, {
            relations: ['featuredAsset'],
            storeId: ctx.storeId,
            storeCatalogCondition: 'offered',
            // The Store's catalog decides which Products are listed: it has Seller-owned ones too
            owners: null,
            where,
            ctx,
        });
        await this.channelEnabledChecker.applyCatalogGatesToQuery(ctx, qb, Product);
        await this.buyerVisibilityService.applyActiveBuyerProductCondition(ctx, qb, qb.alias);
        const [products, totalItems] = await qb.getManyAndCount();
        return {
            items: products.map(product => this.translator.translate(product, ctx)),
            totalItems,
        };
    }

    // A subquery keeps paging and counting in the list builder's single statement; parameter names
    // are prefixed so they don't clash with the ones the list builder binds.
    private async productIdInCollection(ctx: RequestContext, collectionId: ID) {
        const subQuery = this.connection
            .getRepository(ctx, ProductVariant)
            .createQueryBuilder('mcpVariant')
            .select('mcpVariant.productId')
            .innerJoin('mcpVariant.collections', 'mcpCollection', 'mcpCollection.id = :mcpCollectionId', {
                mcpCollectionId: collectionId,
            })
            .where('mcpVariant.deletedAt IS NULL');
        // Also restricts the subquery to the active Store and applies Market/SalesChannel gates.
        await this.channelEnabledChecker.applyToQuery(ctx, subQuery, ProductVariant);
        await this.buyerVisibilityService.applyActiveBuyerVariantCondition(ctx, subQuery, 'mcpVariant');
        return Raw(alias => `${alias} IN (${subQuery.getQuery()})`, subQuery.getParameters());
    }

    /** The variants with a catalog price in the currency of the context, with it applied */
    private async withChannelPrice(
        ctx: RequestContext,
        variants: ProductVariant[],
    ): Promise<ProductVariant[]> {
        const priced = await Promise.all(
            variants.map(variant => this.productVariantService.applyChannelPriceAndTax(variant, ctx)),
        );
        return priced.filter(variant => variant.listPrice != null);
    }
}
