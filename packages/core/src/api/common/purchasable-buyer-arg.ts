import { Injectable } from '@nestjs/common';
import { Permission } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { GraphQLResolveInfo } from 'graphql';

import { EntityNotFoundError, ForbiddenError } from '../../common/error/errors';
import { Buyer } from '../../config/catalog/product-variant-buyer-price-strategy';
import { BuyerIdentityService } from '../../service/services/buyer-identity.service';

import { IdArgumentDecoder } from './id-argument-decoder';
import { RequestContext } from './request-context';

export type PurchasableArgs = { buyer?: { customerId: ID; companyId?: ID | null } | null };

/**
 * The Buyer of the `buyer` argument of the Admin API `purchasable` fields.
 */
@Injectable()
export class PurchasableBuyerArg {
    constructor(
        private idArgumentDecoder: IdArgumentDecoder,
        private buyerIdentityService: BuyerIdentityService,
    ) {}

    async fromArgs(
        ctx: RequestContext,
        info: GraphQLResolveInfo,
        args: PurchasableArgs,
    ): Promise<Buyer | undefined> {
        // The IdInterceptor does not decode the arguments of a field resolver
        const input = this.idArgumentDecoder.decode(info, args).buyer;
        if (!input) {
            return undefined;
        }
        // The answer tells about a Customer, which ReadCatalog alone must not
        if (!ctx.userHasPermissions([Permission.ReadCustomer])) {
            throw new ForbiddenError();
        }
        const buyer = this.buyerIdentityService.forCustomer(ctx, input.customerId, {
            companyId: input.companyId,
        });
        // An unknown Customer would otherwise be checked as a buyer without one
        if (!(await buyer.getCustomer())) {
            throw new EntityNotFoundError('Customer', input.customerId);
        }
        return buyer;
    }
}
