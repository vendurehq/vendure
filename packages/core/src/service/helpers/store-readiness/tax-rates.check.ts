import { ID } from '@vendure/common/lib/shared-types';
import { In } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { Injector } from '../../../common/injector';
import { idsAreEqual } from '../../../common/utils';
import { ConfigService } from '../../../config/config.service';
import { marketSellsInto } from '../../../config/market/market-resolution-strategy';
import {
    StoreReadinessCheck,
    StoreReadinessCheckInput,
    StoreReadinessFinding,
    StoreReadinessSeverity,
    StoreReadinessStoreInput,
} from '../../../config/store-readiness/store-readiness-check';
import { TaxZoneStrategy } from '../../../config/tax/tax-zone-strategy';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Market } from '../../../entity/market/market.entity';
import { Order } from '../../../entity/order/order.entity';
import { TaxCategory } from '../../../entity/tax-category/tax-category.entity';
import { Zone } from '../../../entity/zone/zone.entity';
import { TaxRateService } from '../../services/tax-rate.service';
import { resolveTaxCountryCode } from '../utils/resolve-tax-country-code';

import { countryMembers, finding, fix } from './store-readiness-types';
import { findStoreTaxCategoryIds } from './variant-queries';

interface NoRateDetails {
    zone: Zone;
    taxCategory: TaxCategory;
    /** The countries whose orders get this tax zone and no rate. */
    countryCodes: string[];
    /** Whether an order with no address yet gets no rate either. */
    withoutAddress: boolean;
}

/**
 * An order to one country, or with no address, with the tax zone and tax country that the
 * configured strategy gives it.
 */
export interface TaxTarget {
    /** The shipping country of the sample order, if it has an address. */
    countryCode?: string;
    zone: Zone;
    /** The country whose country rates apply, as checkout resolves it. */
    taxCountryCode?: string;
}

/**
 * For each tax category the Store's variants use, an order to each country the Store ships to,
 * and an order with no address yet, get a configured tax rate. The tax zone and the tax country of
 * each order come from the configured {@link TaxZoneStrategy}, and the rate from
 * {@link TaxRateService}, as at checkout.
 */
export class TaxRatesCheck implements StoreReadinessCheck {
    readonly name = 'tax-rates';
    private connection: TransactionalConnection;
    private taxRateService: TaxRateService;
    private configService: ConfigService;

    init(injector: Injector) {
        this.connection = injector.get(TransactionalConnection);
        this.taxRateService = injector.get(TaxRateService);
        this.configService = injector.get(ConfigService);
    }

    async check(ctx: RequestContext, input: StoreReadinessCheckInput): Promise<StoreReadinessFinding[]> {
        if (!input.store) {
            return [];
        }
        const { store, defaultMarket } = input;
        const categoryIds = await findStoreTaxCategoryIds(ctx, this.connection, store.id);
        if (categoryIds.length === 0) {
            return [];
        }
        const taxTargets = await resolveTaxTargets(ctx, input, this.configService.taxOptions.taxZoneStrategy);
        const categories = await this.connection
            .getRepository(ctx, TaxCategory)
            .find({ where: { id: In(categoryIds) } });
        const findings: StoreReadinessFinding[] = [];
        for (const taxCategory of categories) {
            const missing = await this.findMissingRates(ctx, taxTargets, taxCategory);
            // When core cannot tell which rate the entered prices include, the tax-inclusive-rates
            // check reports the default tax zone, with the orders it leaves untaxed, so it is not
            // reported twice.
            const includedRateUnknown =
                defaultMarket.pricesIncludeTax &&
                !(await this.taxRateService.findIncludedTaxRate(ctx, ctx.requireMarket(), taxCategory.id));
            for (const details of missing.filter(
                d => !(includedRateUnknown && isDefaultTaxZone(defaultMarket, d.zone)),
            )) {
                const { zone, countryCodes, withoutAddress } = details;
                findings.push(
                    finding(ctx, {
                        code: 'store.tax.no-rate',
                        severity: StoreReadinessSeverity.ERROR,
                        messageKey: 'tax-no-rate',
                        variables: {
                            store: store.code,
                            zone: zone.name,
                            taxCategory: taxCategory.name,
                            orders: untaxedOrders(countryCodes, withoutAddress),
                            countryCodes: countryCodes.join(', '),
                        },
                        storeId: store.id,
                        entityType: 'Zone',
                        entityId: zone.id,
                        taxCategoryId: taxCategory.id,
                        fixes: [
                            fix(
                                ctx,
                                'tax-rate.create',
                                {
                                    name: `${taxCategory.name} ${zone.name}`,
                                    taxCategoryId: taxCategory.id,
                                    target: { zoneId: zone.id },
                                },
                                'fix-create-zone-rate',
                            ),
                        ],
                    }),
                );
            }
        }
        return findings;
    }

    /** The orders of one tax category that get no rate, grouped by their tax zone. */
    private async findMissingRates(
        ctx: RequestContext,
        taxTargets: TaxTarget[],
        taxCategory: TaxCategory,
    ): Promise<NoRateDetails[]> {
        const missing = new Map<ID, NoRateDetails>();
        for (const { countryCode, zone, taxCountryCode } of taxTargets) {
            const rate = await this.taxRateService.findApplicableTaxRate(
                ctx,
                { countryCode: taxCountryCode, zone },
                taxCategory.id,
            );
            if (rate) {
                continue;
            }
            const details = missing.get(zone.id) ?? {
                zone,
                taxCategory,
                countryCodes: [],
                withoutAddress: false,
            };
            if (countryCode) {
                details.countryCodes.push(countryCode);
            } else {
                details.withoutAddress = true;
            }
            missing.set(zone.id, details);
        }
        return [...missing.values()];
    }
}

/**
 * Which orders get no rate, as the `orders` select of the messages names them: orders to some
 * countries, orders with no address yet, or both.
 */
export function untaxedOrders(countryCodes: string[], withoutAddress: boolean): string {
    if (countryCodes.length && withoutAddress) {
        return 'both';
    }
    return countryCodes.length ? 'countries' : withoutAddress ? 'address' : 'none';
}

function isDefaultTaxZone(market: Market, zone: Zone): boolean {
    return idsAreEqual(market.defaultTaxZoneId, zone.id);
}

/** The enabled countries the Store ships to, by code. */
function shippingCountryCodes(shippingZones: Zone[]): string[] {
    const codes = shippingZones.flatMap(zone =>
        countryMembers(zone)
            .filter(member => member.enabled)
            .map(member => member.code),
    );
    return [...new Set(codes)].sort((a, b) => a.localeCompare(b));
}

/**
 * The tax zone and tax country of an order with no address yet, and of an order to each country the
 * Store ships to, as the configured strategy picks them. The orders are in the default Market, so a
 * country that only another Market sells to is left out. The sample orders have an empty billing
 * address, so that a strategy which reads it works as on a real order.
 */
export async function resolveTaxTargets(
    ctx: RequestContext,
    { zones, shippingZones, defaultMarket }: StoreReadinessStoreInput,
    taxZoneStrategy: TaxZoneStrategy,
): Promise<TaxTarget[]> {
    const countryCodes: Array<string | undefined> = [
        undefined,
        ...shippingCountryCodes(shippingZones).filter(code => marketSellsInto(defaultMarket, code)),
    ];
    const targets: TaxTarget[] = [];
    for (const countryCode of countryCodes) {
        const order = countryCode
            ? new Order({ shippingAddress: { countryCode }, billingAddress: {}, lines: [] })
            : undefined;
        // The default Market of the Store, which the context of the check is in
        const market = ctx.requireMarket();
        const zone = await taxZoneStrategy.determineTaxZone(ctx, zones, market, order);
        // With no tax zone, no rate applies to anything. The default-zones check reports that.
        if (zone) {
            const taxCountryCode = await resolveTaxCountryCode(taxZoneStrategy, ctx, market, zone, order);
            targets.push({ countryCode, zone, taxCountryCode });
        }
    }
    return targets;
}
