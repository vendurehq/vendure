import { Injectable } from '@nestjs/common';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
import { RequestContextCacheService } from '../../../cache/request-context-cache.service';
import { CacheKey } from '../../../common/constants';
import { InternalServerError } from '../../../common/error/errors';
import { Instrument } from '../../../common/instrument-decorator';
import { roundMoney } from '../../../common/round-money';
import { idsAreEqual } from '../../../common/utils';
import { ConfigService } from '../../../config/config.service';
import { TaxOrigin } from '../../../config/tax/tax-zone-strategy';
import { OrderLine, TaxRate } from '../../../entity';
import { Order } from '../../../entity/order/order.entity';
import { Zone } from '../../../entity/zone/zone.entity';
import { TaxRateService } from '../../services/tax-rate.service';
import { ZoneService } from '../../services/zone.service';
import { resolveTaxCountryCode } from '../utils/resolve-tax-country-code';

/**
 * @description
 * Resolves the tax target of an Order, the tax Zone and the tax country, and the tax rates that
 * apply in it. The default order pricing pipeline uses it to rate the lines of an Order.
 *
 * @internal
 */
@Injectable()
@Instrument()
export class OrderTaxTargetResolver {
    constructor(
        private configService: ConfigService,
        private zoneService: ZoneService,
        private taxRateService: TaxRateService,
        private requestContextCache: RequestContextCacheService,
    ) {}

    /**
     * @description
     * Returns the active tax Zone and the tax country of the Order, from the configured
     * {@link TaxZoneStrategy}. Without an Order, they are those of a price that is not in an Order,
     * such as a catalog price. The country is resolved on every call, so that it always reflects
     * the current state of the Order. With an `origin`, they are those of the lines of that
     * Seller. Their Zone is not cached on the request: OrderService clears the cached Zone of an
     * Order by its key when the Order's addresses or Customer change, and a key per Seller would
     * be left with the Zone of the old address. Throws when the strategy gives no Zone.
     *
     * The {@link ProductPriceApplicator} prices variants with it too, so that a variant in an Order
     * and the Order's lines are taxed in the same Zone and country.
     *
     * @internal
     */
    async determineTaxTarget(
        ctx: RequestContext,
        order?: Order,
        origin?: TaxOrigin,
    ): Promise<{ zone: Zone; countryCode: string | undefined }> {
        const target = await this.findTaxTarget(ctx, order, origin);
        if (!target) {
            throw new InternalServerError('error.no-active-tax-zone');
        }
        return target;
    }

    /**
     * @description
     * As `determineTaxTarget()`, but returns `undefined` when the strategy gives no Zone.
     *
     * @internal
     */
    async findTaxTarget(
        ctx: RequestContext,
        order?: Order,
        origin?: TaxOrigin,
    ): Promise<{ zone: Zone; countryCode: string | undefined } | undefined> {
        const { taxZoneStrategy } = this.configService.taxOptions;
        // The search indexer switches the Store of a single context, and each Store has its own
        // Zones, so the Store is part of the key
        const zones = await this.requestContextCache.get(
            ctx,
            `${CacheKey.AllZones}:${ctx.store?.id ?? ''}`,
            () => this.zoneService.getAllWithMembers(ctx),
        );
        // An Order is priced in a context of its own Market: see RequestContextService.forOrderMarket()
        const market = ctx.requireMarket();
        const zone = origin
            ? await taxZoneStrategy.determineTaxZone(ctx, zones, market, order, origin)
            : await this.requestContextCache.get(ctx, CacheKey.ActiveTaxZone(ctx, order?.id), () =>
                  taxZoneStrategy.determineTaxZone(ctx, zones, market, order),
              );
        if (!zone) {
            return undefined;
        }
        const countryCode = await resolveTaxCountryCode(taxZoneStrategy, ctx, market, zone, order, origin);
        return { zone, countryCode };
    }

    /**
     * @description
     * Whether the tax Zone or the tax country differs from the one the Order was last calculated
     * with. An Order whose `taxCountryCode` is still `null` was calculated before the field existed,
     * so only its Zone is compared.
     *
     * @internal
     */
    taxTargetChanged(order: Order, zone: Zone, countryCode: string | undefined): boolean {
        if (!order.taxZoneId || !idsAreEqual(order.taxZoneId, zone.id)) {
            return true;
        }
        return order.taxCountryCode != null && order.taxCountryCode !== (countryCode ?? '');
    }

    /**
     * @description
     * Whether the tax Zone or the tax country of a Seller's lines differs from the target stored
     * for that Seller in `Order.sellerTaxTargets`. A Seller with no stored target has not changed:
     * its lines are new, or the Order was calculated before the targets were stored.
     *
     * @internal
     */
    sellerTaxTargetChanged(order: Order, sellerId: ID, zone: Zone, countryCode: string | undefined): boolean {
        const stored = order.sellerTaxTargets?.find(target => idsAreEqual(target.sellerId, sellerId));
        if (!stored) {
            return false;
        }
        return !idsAreEqual(stored.taxZoneId, zone.id) || stored.taxCountryCode !== (countryCode ?? '');
    }

    /**
     * @description
     * Whether the tax Zone or the tax country of an Order which has been calculated before has
     * changed since then, so that every OrderLine must be priced again. An Order which has not been
     * calculated yet, such as a new seller Order, keeps the prices of its lines.
     *
     * @internal
     */
    async taxTargetChangedSinceLastCalculation(ctx: RequestContext, order: Order): Promise<boolean> {
        if (order.taxZoneId == null) {
            return false;
        }
        const { zone, countryCode } = await this.determineTaxTarget(ctx, order);
        return this.taxTargetChanged(order, zone, countryCode);
    }

    /**
     * @description
     * Converts the `initialListPrice` of a line to the form of its new price, when a change of the
     * tax Zone or country turns a tax-inclusive price into a net price, or back. The net price is
     * taken out at the rate that the prices of the Order's Market include, as
     * {@link DefaultProductVariantPriceCalculationStrategy} does. A gross price which nets out to
     * the recorded net price is unchanged, so rounding does not count as a price change. When the
     * merchant has changed the price, converting a net price back to gross can differ from the
     * gross price the line was added at by one unit of rounding.
     *
     * A custom {@link ProductVariantPriceCalculationStrategy} that takes the net out at another
     * rate makes the converted price differ from the new one, so the
     * {@link ChangedPriceHandlingStrategy} is called for the line as for a price change.
     *
     * @internal
     */
    async convertInitialListPrice(
        ctx: RequestContext,
        line: OrderLine,
        newPrice: { price: number; priceIncludesTax: boolean },
    ): Promise<void> {
        const initialListPrice = line.initialListPrice;
        if (initialListPrice == null || line.listPriceIncludesTax === newPrice.priceIncludesTax) {
            return;
        }
        const includedRate = await this.taxRateService.findIncludedTaxRate(
            ctx,
            ctx.requireMarket(),
            line.taxCategoryId,
        );
        if (!includedRate) {
            // No tax is taken out, so the price has the same value in both forms
            return;
        }
        if (newPrice.priceIncludesTax) {
            const unchanged = roundMoney(includedRate.netPriceOf(newPrice.price)) === initialListPrice;
            line.initialListPrice = unchanged
                ? newPrice.price
                : roundMoney(includedRate.grossPriceOf(initialListPrice));
        } else {
            line.initialListPrice = roundMoney(includedRate.netPriceOf(initialListPrice));
        }
    }

    /**
     * @description
     * Returns a memoized function for performing an efficient
     * lookup of the correct TaxRate for a given TaxCategory.
     *
     * @internal
     */
    createTaxRateGetter(
        ctx: RequestContext,
        activeZone: Zone,
        countryCode?: string,
    ): (taxCategoryId: ID) => Promise<TaxRate> {
        const taxRateCache = new Map<ID, TaxRate>();

        return async (taxCategoryId: ID): Promise<TaxRate> => {
            const cached = taxRateCache.get(taxCategoryId);
            if (cached) {
                return cached;
            }
            const rate = await this.taxRateService.getApplicableTaxRate(
                ctx,
                { countryCode, zone: activeZone },
                taxCategoryId,
            );
            taxRateCache.set(taxCategoryId, rate);
            return rate;
        };
    }
}
