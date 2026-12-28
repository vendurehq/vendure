import { Injectable } from '@nestjs/common';
import { Permission } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { In } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { applyOwnerFilter } from '../../../connection/scope/owner-filter';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Market } from '../../../entity/market/market.entity';
import { PriceList } from '../../../entity/price-list/price-list.entity';
import { SalesChannel } from '../../../entity/sales-channel/sales-channel.entity';
import { Seller } from '../../../entity/seller/seller.entity';
import { Store } from '../../../entity/store/store.entity';
import { ListingService } from '../../services/listing.service';
import { RoleService } from '../../services/role.service';
import { StoreService } from '../../services/store.service';
import { GLOBAL_DEFAULT_PRICE_LIST_CODE_PREFIX } from '../price-list/global-default-price-list';

import { getReadScope } from './owner-scope';

/**
 * @description
 * How much there is of each entity which divides an install into scopes, as far as the active user
 * can see it.
 *
 * @internal
 */
export interface ScopeSummary {
    storeCount: number;
    marketCount: number;
    currencyCount: number;
    salesChannelCount: number;
    sellerCount: number;
    priceListCount: number;
}

/**
 * @description
 * Counts what the active user can see of the {@link ScopeSummary}. A count never tells that there is
 * more: without the permission to read the entities it is 0, as in an install which has none.
 *
 * The Stores and Sellers are those of every scope of the user, whatever the scope of the request, as
 * a scope switcher offers them. The other counts are of the entities which the request's scope reads.
 *
 * @internal
 */
@Injectable()
export class ScopeSummaryService {
    constructor(
        private connection: TransactionalConnection,
        private storeService: StoreService,
        private roleService: RoleService,
        private listingService: ListingService,
    ) {}

    async getSummary(ctx: RequestContext): Promise<ScopeSummary> {
        const [storeCount, markets, salesChannelCount, sellerCount, priceListCount] = await Promise.all([
            this.countStores(ctx),
            this.countMarkets(ctx),
            this.countSalesChannels(ctx),
            this.countSellers(ctx),
            this.countPriceLists(ctx),
        ]);
        return { storeCount, ...markets, salesChannelCount, sellerCount, priceListCount };
    }

    private async countStores(ctx: RequestContext): Promise<number> {
        const storeIds = await this.storeService.getCoveredStoreIds(ctx);
        return this.connection
            .getRepository(ctx, Store)
            .count({ where: storeIds && { id: In(storeIds) }, loadEagerRelations: false });
    }

    /** The Markets, and the distinct currencies they sell in. */
    private async countMarkets(
        ctx: RequestContext,
    ): Promise<Pick<ScopeSummary, 'marketCount' | 'currencyCount'>> {
        const storeIds = await this.getStoreIdsOfReadableMarkets(ctx);
        const qb = this.connection
            .getRepository(ctx, Market)
            .createQueryBuilder('market')
            .select('COUNT(market.id)', 'marketCount')
            .addSelect('COUNT(DISTINCT market.currencyCode)', 'currencyCount');
        if (storeIds) {
            qb.where({ storeId: In(storeIds) });
        }
        const counts = await qb.getRawOne<Record<'marketCount' | 'currencyCount', string | number>>();
        return {
            marketCount: Number(counts?.marketCount ?? 0),
            currencyCount: Number(counts?.currencyCount ?? 0),
        };
    }

    /**
     * Whoever covers a Store reads its Markets, as in the `markets` field of a Store. A Seller reads
     * those of the Stores it sells in with `ReadPriceList`, as in the `markets` query.
     */
    private async getStoreIdsOfReadableMarkets(ctx: RequestContext): Promise<ID[] | undefined> {
        if (!ctx.isSellerContext) {
            return this.storeService.getCoveredStoreIds(ctx, { contextStoreOnly: true });
        }
        return ctx.userHasPermissions([Permission.ReadPriceList])
            ? this.listingService.getStoreIdsOfSeller(ctx, ctx.sellerId)
            : [];
    }

    /** A SalesChannel is the Store's, so a Seller context reads none. */
    private async countSalesChannels(ctx: RequestContext): Promise<number> {
        if (ctx.isSellerContext) {
            return 0;
        }
        const storeIds = await this.storeService.getCoveredStoreIds(ctx, {
            permissions: [Permission.ReadSettings, Permission.ReadSalesChannel],
            contextStoreOnly: true,
        });
        return this.connection
            .getRepository(ctx, SalesChannel)
            .count({ where: storeIds && { storeId: In(storeIds) }, loadEagerRelations: false });
    }

    private async countSellers(ctx: RequestContext): Promise<number> {
        const visible = await this.roleService.getActiveUserVisibleScopes(ctx, [Permission.ReadSeller]);
        return this.connection.getRepository(ctx, Seller).count({
            where: visible && !visible.all ? { id: In(visible.sellerIds) } : undefined,
            loadEagerRelations: false,
        });
    }

    /**
     * The lists which someone created on top of the base prices. Vendure creates the base lists and
     * the global default lists itself.
     */
    private async countPriceLists(ctx: RequestContext): Promise<number> {
        if (!ctx.userHasPermissions([Permission.ReadCatalog, Permission.ReadPriceList])) {
            return 0;
        }
        const qb = this.connection
            .getRepository(ctx, PriceList)
            .createQueryBuilder('list')
            .where('list.isBase = :isBase', { isBase: false })
            // Only a global default list can have a global owner and this prefix
            .andWhere(
                'NOT (list.ownerStoreId IS NULL AND list.ownerSellerId IS NULL AND list.code LIKE :defaultCode)',
                { defaultCode: `${GLOBAL_DEFAULT_PRICE_LIST_CODE_PREFIX}%` },
            );
        const owners = getReadScope(ctx).owners;
        if (owners) {
            applyOwnerFilter(qb, owners);
        }
        return qb.getCount();
    }
}
