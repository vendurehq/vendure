import { Args, Mutation, Resolver } from '@nestjs/graphql';
import {
    DeletionResponse,
    MutationReleaseStockReservationArgs,
    Permission,
} from '@vendure/common/lib/generated-types';

import { StockReservationService } from '../../../service/services/stock-reservation.service';
import { RequestContext } from '../../common/request-context';
import { Allow } from '../../decorators/allow.decorator';
import { Ctx } from '../../decorators/request-context.decorator';
import { Transaction } from '../../decorators/transaction.decorator';

@Resolver()
export class StockReservationResolver {
    constructor(private stockReservationService: StockReservationService) {}

    @Mutation()
    @Transaction()
    @Allow(Permission.UpdateCatalog, Permission.UpdateProduct)
    releaseStockReservation(
        @Ctx() ctx: RequestContext,
        @Args() args: MutationReleaseStockReservationArgs,
    ): Promise<DeletionResponse> {
        return this.stockReservationService.release(ctx, args.id);
    }
}
