import { COMMAND_EXIT_CODES, defineError } from '@vendure/common/lib/command';
import { ID } from '@vendure/common/lib/shared-types';
import { In } from 'typeorm';

import { idsAreEqual } from '../../../common/utils';
import { TaxZoneStrategy } from '../../../config/tax/tax-zone-strategy';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Market } from '../../../entity/market/market.entity';
import { Order } from '../../../entity/order/order.entity';
import { Store } from '../../../entity/store/store.entity';
import { TaxCategory } from '../../../entity/tax-category/tax-category.entity';
import { Zone } from '../../../entity/zone/zone.entity';
import { TaxRateService } from '../../services/tax-rate.service';
import { resolveTaxCountryCode } from '../utils/resolve-tax-country-code';

import {
    adminToolPath,
    countryMembers,
    StoreReadinessFinding,
    StoreReadinessInput,
    StoreReadinessSeverity,
    toFinding,
} from './store-readiness-types';
import { findStoreTaxCategoryIds } from './variant-queries';

interface NoRateDetails {
    store: Store;
    zone: Zone;
    taxCategory: TaxCategory;
    /** The countries whose orders get this tax zone and no rate. */
    countryCodes: string[];
    /** Whether an order with no address yet gets no rate either. */
    withoutAddress: boolean;
}

export const noApplicableTaxRate = defineError<NoRateDetails>({
    code: 'store.tax.no-rate',
    exit: COMMAND_EXIT_CODES.failed,
    message: ({ store, zone, taxCategory, countryCodes, withoutAddress }) => {
        const orders = [
            ...(countryCodes.length ? [`orders to ${countryCodes.join(', ')}`] : []),
            ...(withoutAddress ? ['orders with no address yet'] : []),
        ].join(' and ');
        return (
            `No tax rate for tax category "${taxCategory.name}" applies to ${orders} in store ` +
            `"${store.code}", whose tax zone is "${zone.name}", so they are taxed at 0%.`
        );
    },
    fix: ({ zone, taxCategory }) => [
        {
            path: adminToolPath('create_tax_rate'),
            input: {
                input: {
                    name: `${taxCategory.name} ${zone.name}`,
                    taxCategoryId: taxCategory.id,
                    target: { zoneId: zone.id },
                },
            },
            description: `Add a rate for the zone, with its percentage as "value". A rate per country works too.`,
        },
    ],
});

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
export async function checkTaxRates(
    input: StoreReadinessInput,
    services: {
        connection: TransactionalConnection;
        taxRateService: TaxRateService;
        taxZoneStrategy: TaxZoneStrategy;
    },
): Promise<StoreReadinessFinding[]> {
    const { ctx, store, defaultMarket } = input;
    if (!defaultMarket) {
        return [];
    }
    const categoryIds = await findStoreTaxCategoryIds(ctx, services.connection, input.storeId);
    if (categoryIds.length === 0) {
        return [];
    }
    const taxTargets = await resolveTaxTargets(input, services.taxZoneStrategy);
    const categories = await services.connection
        .getRepository(ctx, TaxCategory)
        .find({ where: { id: In(categoryIds) } });
    const findings: StoreReadinessFinding[] = [];
    for (const taxCategory of categories) {
        const missing = await findMissingRates(input, services.taxRateService, taxTargets, taxCategory);
        // When core cannot tell which rate the entered prices include, checkTaxInclusiveRates reports
        // the default tax zone, with the orders it leaves untaxed, so it is not reported twice.
        const includedRateUnknown =
            defaultMarket.pricesIncludeTax &&
            !(await services.taxRateService.findIncludedTaxRate(
                input.ctx,
                input.ctx.requireMarket(),
                taxCategory.id,
            ));
        for (const details of missing.filter(
            d => !(includedRateUnknown && isDefaultTaxZone(defaultMarket, d.zone)),
        )) {
            findings.push(
                toFinding(noApplicableTaxRate, StoreReadinessSeverity.ERROR, details, {
                    storeId: store.id,
                    zoneId: details.zone.id,
                    taxCategoryId: taxCategory.id,
                    dashboardUrl: '/tax-rates',
                }),
            );
        }
    }
    return findings;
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
 * Store ships to, as the configured strategy picks them. The sample orders have an empty billing
 * address, so that a strategy which reads it works as on a real order.
 */
export async function resolveTaxTargets(
    { ctx, allZones, shippingZones }: StoreReadinessInput,
    taxZoneStrategy: TaxZoneStrategy,
): Promise<TaxTarget[]> {
    const countryCodes: Array<string | undefined> = [undefined, ...shippingCountryCodes(shippingZones)];
    const targets: TaxTarget[] = [];
    for (const countryCode of countryCodes) {
        const order = countryCode
            ? new Order({ shippingAddress: { countryCode }, billingAddress: {}, lines: [] })
            : undefined;
        // The default Market of the Store, which the context of the check is in
        const market = ctx.requireMarket();
        const zone = await taxZoneStrategy.determineTaxZone(ctx, allZones, market, order);
        // With no tax zone, no rate applies to anything. The default-zones check reports that.
        if (zone) {
            const taxCountryCode = await resolveTaxCountryCode(taxZoneStrategy, ctx, market, zone, order);
            targets.push({ countryCode, zone, taxCountryCode });
        }
    }
    return targets;
}

/** The orders of one tax category that get no rate, grouped by their tax zone. */
async function findMissingRates(
    { ctx, store }: StoreReadinessInput,
    taxRateService: TaxRateService,
    taxTargets: TaxTarget[],
    taxCategory: TaxCategory,
): Promise<NoRateDetails[]> {
    const missing = new Map<ID, NoRateDetails>();
    for (const { countryCode, zone, taxCountryCode } of taxTargets) {
        const rate = await taxRateService.findApplicableTaxRate(
            ctx,
            { countryCode: taxCountryCode, zone },
            taxCategory.id,
        );
        if (rate) {
            continue;
        }
        const details = missing.get(zone.id) ?? {
            store,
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
