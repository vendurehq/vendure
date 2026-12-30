import { Parent, ResolveField, Resolver } from '@nestjs/graphql';
import { SearchResult } from '@vendure/common/lib/generated-types';

import { Seller } from '../../../entity/seller/seller.entity';
import { EntityLoaderService } from '../../../service/helpers/entity-loader/entity-loader.service';
import { TranslatorService } from '../../../service/helpers/translator/translator.service';
import { RequestContext } from '../../common/request-context';
import { Ctx } from '../../decorators/request-context.decorator';

@Resolver('SearchResult')
export class SearchResultEntityResolver {
    constructor(
        private entityLoader: EntityLoaderService,
        private translator: TranslatorService,
    ) {}

    /** The Sellers of a page of results are loaded in one query. */
    @ResolveField()
    async seller(@Ctx() ctx: RequestContext, @Parent() result: SearchResult): Promise<Seller | undefined> {
        if (result.sellerId == null) {
            return undefined;
        }
        const seller = await this.entityLoader
            .byId(ctx, Seller, { relations: { translations: true } })
            .load(result.sellerId);
        return seller && this.translator.translate(seller, ctx);
    }
}
