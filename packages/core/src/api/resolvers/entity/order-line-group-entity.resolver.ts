import { Parent, ResolveField, Resolver } from '@nestjs/graphql';
import { summate } from '@vendure/common/lib/shared-utils';

import { EntityNotFoundError } from '../../../common/error/errors';
import { roundMoney } from '../../../common/round-money';
import { Asset } from '../../../entity/asset/asset.entity';
import { OrderLineGroup } from '../../../entity/order-line-group/order-line-group.entity';
import { OrderLine } from '../../../entity/order-line/order-line.entity';
import { ProductVariant } from '../../../entity/product-variant/product-variant.entity';
import { EntityLoaderService } from '../../../service/helpers/entity-loader/entity-loader.service';
import { RequestContext } from '../../common/request-context';
import { Ctx } from '../../decorators/request-context.decorator';

@Resolver('OrderLineGroup')
export class OrderLineGroupEntityResolver {
    constructor(private entityLoader: EntityLoaderService) {}

    @ResolveField()
    async productVariant(
        @Ctx() ctx: RequestContext,
        @Parent() group: OrderLineGroup,
    ): Promise<ProductVariant> {
        if (group.productVariant) {
            return group.productVariant;
        }
        const variant = await this.entityLoader
            .byId(ctx, ProductVariant, { withDeleted: true })
            .load(group.productVariantId);
        if (!variant) {
            throw new EntityNotFoundError('ProductVariant', group.productVariantId);
        }
        return variant;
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
        return this.entityLoader.byId(ctx, Asset).load(group.featuredAssetId);
    }

    @ResolveField()
    async lines(@Ctx() ctx: RequestContext, @Parent() group: OrderLineGroup): Promise<OrderLine[]> {
        return this.getLines(ctx, group);
    }

    @ResolveField()
    async unitPrice(@Ctx() ctx: RequestContext, @Parent() group: OrderLineGroup): Promise<number> {
        return this.priceOfOneKit(await this.getLines(ctx, group), 'linePrice', 'unitPrice');
    }

    @ResolveField()
    async unitPriceWithTax(@Ctx() ctx: RequestContext, @Parent() group: OrderLineGroup): Promise<number> {
        return this.priceOfOneKit(await this.getLines(ctx, group), 'linePriceWithTax', 'unitPriceWithTax');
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

    /**
     * The price of one kit, rounded once. Each line adds its line price for the units of one kit, so
     * the rounding of the unit prices of the lines does not add up. The line prices of the lines with
     * the same number of kits are added before one division, so that a price which ends in .5 is not
     * rounded down by a float error. A line with no units left adds its unit price times its
     * `groupQuantity`.
     */
    private priceOfOneKit(
        lines: OrderLine[],
        linePriceField: 'linePrice' | 'linePriceWithTax',
        unitPriceField: 'unitPrice' | 'unitPriceWithTax',
    ): number {
        const linePriceByKits = new Map<number, number>();
        let price = 0;
        for (const line of lines) {
            const perKit = line.groupQuantity ?? 1;
            if (line.quantity > 0) {
                const kits = line.quantity / perKit;
                linePriceByKits.set(kits, (linePriceByKits.get(kits) ?? 0) + line[linePriceField]);
            } else {
                price += line[unitPriceField] * perKit;
            }
        }
        for (const [kits, linePrice] of linePriceByKits) {
            price += linePrice / kits;
        }
        return roundMoney(price);
    }

    private async getLines(ctx: RequestContext, group: OrderLineGroup): Promise<OrderLine[]> {
        if (group.lines) {
            return group.lines;
        }
        const loaded = await this.entityLoader
            .byId(ctx, OrderLineGroup, { relations: { lines: true } })
            .load(group.id);
        return loaded?.lines ?? [];
    }
}
