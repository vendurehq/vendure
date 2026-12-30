import { Injectable } from '@nestjs/common';
import { ID } from '@vendure/common/lib/shared-types';

import { Seller } from '../../entity/seller/seller.entity';
import { EntityLoaderService } from '../../service/helpers/entity-loader/entity-loader.service';
import { TranslatorService } from '../../service/helpers/translator/translator.service';

import { RequestContext } from './request-context';

/**
 * Loads the Seller of a line, an offer or a shipping method, for the `seller` field next to its
 * `sellerId`. The Sellers of one request are loaded in one query. It checks no permission: whoever
 * reads the line, the offer or the method may know who sells it.
 */
@Injectable()
export class SellerLoader {
    constructor(
        private entityLoader: EntityLoaderService,
        private translator: TranslatorService,
    ) {}

    async load(ctx: RequestContext, sellerId: ID | null | undefined): Promise<Seller | undefined> {
        if (sellerId == null) {
            return undefined;
        }
        const seller = await this.entityLoader
            .byId(ctx, Seller, { relations: { translations: true } })
            .load(sellerId);
        return seller && this.translator.translate(seller, ctx);
    }
}
