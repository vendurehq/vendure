import { Injectable } from '@nestjs/common';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContextCacheService } from '../../cache/request-context-cache.service';
import { Seller } from '../../entity/seller/seller.entity';
import { EntityLoaderService } from '../../service/helpers/entity-loader/entity-loader.service';
import { TranslatorService } from '../../service/helpers/translator/translator.service';
import { SellerService } from '../../service/services/seller.service';

import { RequestContext } from './request-context';

/**
 * Loads the Seller for a `seller` field next to a `sellerId`.
 *
 * The Shop API names the Seller of anything the buyer can see, so the Sellers of one request are
 * loaded in one query. The Admin API applies the same check as `Order.seller`: the Seller is
 * `undefined` if the administrator may not see it. It is checked once for each Seller in a request.
 */
@Injectable()
export class SellerLoader {
    constructor(
        private entityLoader: EntityLoaderService,
        private requestContextCache: RequestContextCacheService,
        private sellerService: SellerService,
        private translator: TranslatorService,
    ) {}

    async load(ctx: RequestContext, sellerId: ID | null | undefined): Promise<Seller | undefined> {
        if (sellerId == null) {
            return undefined;
        }
        if (ctx.apiType !== 'shop') {
            return this.requestContextCache.get(ctx, `SellerLoader:${sellerId}`, () =>
                this.sellerService.findOne(ctx, sellerId, { includeListedStores: true }),
            );
        }
        const seller = await this.entityLoader.byId(ctx, Seller).load(sellerId);
        return seller && this.translator.translate(seller, ctx);
    }
}
