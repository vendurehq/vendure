import { CurrencyCode } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { In } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { idsAreEqual } from '../../../common/utils';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { StockLocationStore } from '../../../entity/channel-assignment/channel-assignment.entities';
import { Listing } from '../../../entity/listing/listing.entity';
import { Market } from '../../../entity/market/market.entity';
import { PriceListEntry } from '../../../entity/price-list/price-list-entry.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { Product } from '../../../entity/product/product.entity';
import { Region } from '../../../entity/region/region.entity';
import { StockLocation } from '../../../entity/stock-location/stock-location.entity';

import { SearchIndexScopeData, SearchScopeMarket, SearchScopeStockLocation } from './search-index-scope';

/**
 * @description
 * Reads the data of the {@link SearchIndexScopeMapper} from the database.
 */
export class DbSearchIndexScopeData implements SearchIndexScopeData {
    constructor(
        private readonly connection: TransactionalConnection,
        private readonly ctx: RequestContext,
    ) {}

    async getMarkets(filter: { storeIds?: ID[]; currencyCode?: CurrencyCode }): Promise<SearchScopeMarket[]> {
        if (filter.storeIds?.length === 0) {
            return [];
        }
        const markets = await this.connection.getRepository(this.ctx, Market).find({
            where: {
                ...(filter.storeIds ? { storeId: In(filter.storeIds) } : {}),
                ...(filter.currencyCode ? { currencyCode: filter.currencyCode } : {}),
            },
            relations: { stockLocations: true },
            select: {
                id: true,
                storeId: true,
                currencyCode: true,
                defaultTaxZoneId: true,
                taxCountryCode: true,
                stockLocations: { id: true },
            },
            order: { id: 'ASC' },
        });
        return markets.map(toScopeMarket);
    }

    async getSellerStoreIds(sellerIds: ID[]): Promise<ID[]> {
        if (sellerIds.length === 0) {
            return [];
        }
        const rows = await this.connection
            .getRepository(this.ctx, Listing)
            .createQueryBuilder('listing')
            .select('listing.storeId', 'storeId')
            .distinct(true)
            .where('listing.sellerId IN (:...sellerIds)', { sellerIds })
            .getRawMany<{ storeId: ID }>();
        return rows.map(row => row.storeId);
    }

    async getSellerStockLocationIds(sellerIds: ID[]): Promise<ID[]> {
        if (sellerIds.length === 0) {
            return [];
        }
        const locations = await this.connection
            .getRepository(this.ctx, StockLocation)
            .find({ where: { ownerSellerId: In(sellerIds) }, select: { id: true } });
        return locations.map(location => location.id);
    }

    async getPriceListVariantIds(priceListId: ID): Promise<ID[]> {
        const rows = await this.connection
            .getRepository(this.ctx, PriceListEntry)
            .createQueryBuilder('entry')
            .select('entry.productVariantId', 'productVariantId')
            .distinct(true)
            .where('entry.priceListId = :priceListId', { priceListId })
            .getRawMany<{ productVariantId: ID }>();
        return rows.map(row => row.productVariantId);
    }

    async getProductOwnerStoreIds(productIds: ID[]): Promise<Map<string, ID | null>> {
        if (productIds.length === 0) {
            return new Map();
        }
        const products = await this.connection.getRepository(this.ctx, Product).find({
            where: { id: In(productIds) },
            select: { id: true, ownerStoreId: true },
            withDeleted: true,
        });
        return new Map(products.map(product => [String(product.id), product.ownerStoreId ?? null]));
    }

    async getProductIdsOfVariants(variantIds: ID[]): Promise<Map<string, ID>> {
        if (variantIds.length === 0) {
            return new Map();
        }
        const variants = await this.connection.getRepository(this.ctx, ProductVariant).find({
            where: { id: In(variantIds) },
            select: { id: true, productId: true },
            withDeleted: true,
        });
        return new Map(variants.map(variant => [String(variant.id), variant.productId]));
    }

    async getRegionCodes(regionIds: ID[]): Promise<string[]> {
        if (regionIds.length === 0) {
            return [];
        }
        const regions = await this.connection
            .getRepository(this.ctx, Region)
            .find({ where: { id: In(regionIds) }, select: { id: true, code: true } });
        return regions.map(region => region.code);
    }

    async getStockLocations(stockLocationIds: ID[]): Promise<SearchScopeStockLocation[]> {
        if (stockLocationIds.length === 0) {
            return [];
        }
        const [locations, assignments] = await Promise.all([
            this.connection.getRepository(this.ctx, StockLocation).find({
                where: { id: In(stockLocationIds) },
                select: { id: true, ownerStoreId: true, ownerSellerId: true },
            }),
            this.connection.getRepository(this.ctx, StockLocationStore).find({
                where: { stockLocationId: In(stockLocationIds), enabled: true },
                select: { stockLocationId: true, storeId: true },
            }),
        ]);
        return locations.map(location => ({
            id: location.id,
            ownerStoreId: location.ownerStoreId ?? null,
            ownerSellerId: location.ownerSellerId ?? null,
            assignedStoreIds: assignments
                .filter(assignment => idsAreEqual(assignment.stockLocationId, location.id))
                .map(assignment => assignment.storeId),
        }));
    }
}

function toScopeMarket(market: Market): SearchScopeMarket {
    return {
        id: market.id,
        storeId: market.storeId,
        currencyCode: market.currencyCode,
        stockLocationIds: (market.stockLocations ?? []).map(location => location.id),
        defaultTaxZoneId: market.defaultTaxZoneId ?? null,
        taxCountryCode: market.taxCountryCode ?? null,
    };
}
