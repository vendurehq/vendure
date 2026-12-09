import { Parent, ResolveField, Resolver } from '@nestjs/graphql';
import { summate } from '@vendure/common/lib/shared-utils';

import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Asset } from '../../../entity/asset/asset.entity';
import { OrderLineGroup } from '../../../entity/order-line-group/order-line-group.entity';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { OrderService } from '../../../service/services/order.service';
import { RequestContext } from '../../common/request-context';
import { Ctx } from '../../decorators/request-context.decorator';

@Resolver('OrderLineGroup')
export class OrderLineGroupEntityResolver {
    constructor(
        private connection: TransactionalConnection,
        private orderService: OrderService,
    ) {}

    @ResolveField()
    async productVariant(
        @Ctx() ctx: RequestContext,
        @Parent() group: OrderLineGroup,
    ): Promise<ProductVariant> {
        if (group.productVariant) {
            return group.productVariant;
        }
        return this.connection.getEntityOrThrow(ctx, ProductVariant, group.productVariantId, {
            includeSoftDeleted: true,
        });
    }

    @ResolveField()
    async featuredAsset(
        @Ctx() ctx: RequestContext,
        @Parent() group: OrderLineGroup,
    ): Promise<Asset | undefined> {
        if (group.featuredAsset?.preview) {
            return group.featuredAsset;
        }
        if (group.featuredAssetId == null) {
            return undefined;
        }
        const asset = await this.connection.getRepository(ctx, Asset).findOne({
            where: { id: group.featuredAssetId },
        });
        return asset ?? undefined;
    }

    @ResolveField()
    async lines(@Ctx() ctx: RequestContext, @Parent() group: OrderLineGroup): Promise<OrderLine[]> {
        return this.getLines(ctx, group);
    }

    @ResolveField()
    async unitPrice(@Ctx() ctx: RequestContext, @Parent() group: OrderLineGroup): Promise<number> {
        const lines = await this.getLines(ctx, group);
        return lines.reduce((sum, line) => sum + line.unitPrice * (line.groupQuantity ?? 1), 0);
    }

    @ResolveField()
    async unitPriceWithTax(@Ctx() ctx: RequestContext, @Parent() group: OrderLineGroup): Promise<number> {
        const lines = await this.getLines(ctx, group);
        return lines.reduce((sum, line) => sum + line.unitPriceWithTax * (line.groupQuantity ?? 1), 0);
    }

    @ResolveField()
    async linePrice(@Ctx() ctx: RequestContext, @Parent() group: OrderLineGroup): Promise<number> {
        return summate(await this.getLines(ctx, group), 'linePrice');
    }

    @ResolveField()
    async linePriceWithTax(@Ctx() ctx: RequestContext, @Parent() group: OrderLineGroup): Promise<number> {
        return summate(await this.getLines(ctx, group), 'linePriceWithTax');
    }

    @ResolveField()
    async discountedLinePrice(@Ctx() ctx: RequestContext, @Parent() group: OrderLineGroup): Promise<number> {
        return summate(await this.getLines(ctx, group), 'discountedLinePrice');
    }

    @ResolveField()
    async discountedLinePriceWithTax(
        @Ctx() ctx: RequestContext,
        @Parent() group: OrderLineGroup,
    ): Promise<number> {
        return summate(await this.getLines(ctx, group), 'discountedLinePriceWithTax');
    }

    @ResolveField()
    async proratedLinePrice(@Ctx() ctx: RequestContext, @Parent() group: OrderLineGroup): Promise<number> {
        return summate(await this.getLines(ctx, group), 'proratedLinePrice');
    }

    @ResolveField()
    async proratedLinePriceWithTax(
        @Ctx() ctx: RequestContext,
        @Parent() group: OrderLineGroup,
    ): Promise<number> {
        return summate(await this.getLines(ctx, group), 'proratedLinePriceWithTax');
    }

    private async getLines(ctx: RequestContext, group: OrderLineGroup): Promise<OrderLine[]> {
        if (group.lines) {
            return group.lines;
        }
        return (await this.orderService.getOrderLineGroup(ctx, group.id))?.lines ?? [];
    }
}
