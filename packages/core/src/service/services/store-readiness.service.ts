import { Injectable } from '@nestjs/common';
import { COMMAND_EXIT_CODES, defineError } from '@vendure/common/lib/command';
import { Permission } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { EntityNotFoundError, ForbiddenError } from '../../common/error/errors';
import { ConfigService } from '../../config/config.service';
import { Logger } from '../../config/logger/vendure-logger';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { Market } from '../../entity/market/market.entity';
import { Store } from '../../entity/store/store.entity';
import { PasswordCipher } from '../helpers/password-cipher/password-cipher';
import { PriceListResolver } from '../helpers/price-list-resolver/price-list-resolver';
import { RequestContextService } from '../helpers/request-context/request-context.service';
import { checkDefaultZones } from '../helpers/store-readiness/default-zones.check';
import { checkMarketTaxCountry } from '../helpers/store-readiness/market-tax-country.check';
import {
    findMissingPrices,
    MissingPricesInput,
    MissingPricesPage,
} from '../helpers/store-readiness/missing-prices';
import { checkPaymentMethods } from '../helpers/store-readiness/payment-methods.check';
import { checkPrices, noMarkets } from '../helpers/store-readiness/prices.check';
import { checkSearchIndex } from '../helpers/store-readiness/search-index.check';
import { checkSellerCouponCodes } from '../helpers/store-readiness/seller-coupon-codes.check';
import { findShippingZones } from '../helpers/store-readiness/shipping-zones';
import { checkShipping } from '../helpers/store-readiness/shipping.check';
import {
    checkMarketStockLocations,
    checkSalesChannelStockLocations,
    checkStockLocations,
} from '../helpers/store-readiness/stock-locations.check';
import {
    pickDefaultMarket,
    StoreReadinessFinding,
    StoreReadinessInput,
    StoreReadinessReport,
    StoreReadinessSeverity,
    toFinding,
} from '../helpers/store-readiness/store-readiness-types';
import { checkSuperadminCredentials } from '../helpers/store-readiness/superadmin-credentials.check';
import { checkTaxInclusiveRates } from '../helpers/store-readiness/tax-inclusive-rates.check';
import { checkTaxRateOverlaps } from '../helpers/store-readiness/tax-rate-overlaps.check';
import { checkTaxRates } from '../helpers/store-readiness/tax-rates.check';

import { OrderTestingService } from './order-testing.service';
import { PaymentMethodService } from './payment-method.service';
import { ProductVariantService } from './product-variant.service';
import { RoleService } from './role.service';
import { ShippingMethodService } from './shipping-method.service';
import { StockLocationService } from './stock-location.service';
import { TaxRateService } from './tax-rate.service';
import { ZoneService } from './zone.service';

/** How many Stores to load per query. */
const STORE_PAGE_SIZE = 100;

export const checkFailed = defineError<{ check: string; store?: Store; error: unknown }>({
    code: 'store.check.failed',
    exit: COMMAND_EXIT_CODES.failed,
    message: ({ check, store, error }) => {
        const where = store ? ` for store "${store.code}"` : '';
        const reason = error instanceof Error ? error.message : String(error);
        return `The "${check}" check failed${where}: ${reason}`;
    },
});

/**
 * @description
 * Reports the setup gaps that stop a Store from taking an order, such as a missing tax rate, no
 * shipping method that is eligible for a Zone, or no payment method. Each gap is a coded
 * {@link StoreReadinessFinding} with the MCP admin tool calls that fix it.
 *
 * The check writes nothing and publishes no events, so it is safe to run on a live store. It checks
 * shipping for one sample country per Zone, with an order built in memory by
 * {@link OrderTestingService}.
 *
 * The same report backs the Admin API `storeReadiness` query and the `check_store` MCP tool.
 *
 * @docsCategory services
 * @since 4.0.0
 */
@Injectable()
export class StoreReadinessService {
    constructor(
        private readonly connection: TransactionalConnection,
        private readonly configService: ConfigService,
        private readonly zoneService: ZoneService,
        private readonly taxRateService: TaxRateService,
        private readonly shippingMethodService: ShippingMethodService,
        private readonly paymentMethodService: PaymentMethodService,
        private readonly stockLocationService: StockLocationService,
        private readonly orderTestingService: OrderTestingService,
        private readonly requestContextService: RequestContextService,
        private readonly roleService: RoleService,
        private readonly passwordCipher: PasswordCipher,
        private readonly priceListResolver: PriceListResolver,
        private readonly productVariantService: ProductVariantService,
    ) {}

    /**
     * @description
     * Checks every Store on which the active user holds `ReadSettings`, or only the given Stores.
     *
     * Authorization:
     * - Seller contexts are always refused with {@link ForbiddenError}.
     * - When a Store is targeted (`ctx.store` set and `!ctx.isGlobal`), the active user must hold
     *   `ReadSettings` on that Store (even if they hold it on other Stores), or {@link ForbiddenError}
     *   is thrown before querying any Stores.
     * - When unscoped (e.g. a headerless multi-Store administrator without a global role), the
     *   active user must hold `ReadSettings` on at least one Store, or {@link ForbiddenError} is
     *   thrown before querying any Stores (avoiding full-table scans and `storeIds` existence probing).
     * - Any Store requested by `options.storeIds` that does not exist throws {@link EntityNotFoundError},
     *   and any that the user may not read throws {@link ForbiddenError}.
     * - Unscoped global Zone and Tax overlap checks run only when the caller holds `ReadSettings`
     *   in the active context (or has no active user, e.g. server-side/CLI).
     *
     * A check that throws is reported as a `store.check.failed` finding, so one broken check does
     * not hide the others.
     */
    async check(ctx: RequestContext, options: { storeIds?: ID[] } = {}): Promise<StoreReadinessReport> {
        await this.assertMayCheck(ctx);
        const storesToCheck = await this.findStoresToCheck(ctx, options.storeIds);

        const findings: StoreReadinessFinding[] = [];
        const run = async (check: string, fn: () => Promise<StoreReadinessFinding[]>, store?: Store) => {
            try {
                findings.push(...(await fn()));
            } catch (error) {
                Logger.error(
                    `Store readiness check "${check}" failed: ${error instanceof Error ? error.message : String(error)}`,
                    undefined,
                    error instanceof Error ? error.stack : undefined,
                );
                findings.push(
                    toFinding(
                        checkFailed,
                        StoreReadinessSeverity.ERROR,
                        { check, store, error },
                        { storeId: store?.id },
                    ),
                );
            }
        };

        const { taxZoneStrategy } = this.configService.taxOptions;
        let allZones: StoreReadinessInput['allZones'] = [];
        let shippingZones: StoreReadinessInput['shippingZones'] = [];
        // Only run unscoped/global Zone and Tax checks when the caller holds ReadSettings in the
        // active context (or has no active user, e.g. server-side/CLI), so a Store-only admin
        // calling headerless does not receive global findings without a storeId.
        const canReadContextScope =
            ctx.activeUserId == null || ctx.userHasPermissions([Permission.ReadSettings]);
        if (canReadContextScope) {
            await run('shipping-zones', async () => {
                allZones = await this.zoneService.getAllWithMembers(ctx);
                shippingZones = findShippingZones(allZones).shippingZones;
                // Store-owned Zones are reported with their Store, below
                return findShippingZones(allZones.filter(zone => zone.ownerStoreId == null)).findings;
            });
            await run('tax-rate-overlaps', () =>
                checkTaxRateOverlaps(ctx, this.taxRateService, taxZoneStrategy),
            );
        }
        // Whether the superadmin can be signed in to with the default password is only for a
        // superadmin to know, not for an administrator of one store.
        if (ctx.userHasPermissions([Permission.SuperAdmin])) {
            await run('superadmin-credentials', () =>
                checkSuperadminCredentials(ctx, {
                    connection: this.connection,
                    configService: this.configService,
                    passwordCipher: this.passwordCipher,
                }),
            );
        }

        for (const store of storesToCheck) {
            let markets: Market[] | undefined;
            await run(
                'markets',
                async () => {
                    // One query for all Markets of the Store, which the Market checks share
                    markets = await this.connection.getRepository(ctx, Market).find({
                        where: { storeId: store.id },
                        // The tax zone strategy reads the Zones and countries, as for the indexer
                        relations: {
                            stockLocations: true,
                            defaultTaxZone: true,
                            countries: true,
                        },
                        order: { code: 'ASC' },
                    });
                    return [];
                },
                store,
            );
            if (!markets) {
                // The failed step is reported, and the Store has no Markets to check in
                continue;
            }
            const defaultMarket = pickDefaultMarket(store, markets);
            if (!defaultMarket) {
                // A Store with no Market has no context to check in
                findings.push(
                    toFinding(
                        noMarkets,
                        StoreReadinessSeverity.ERROR,
                        { store },
                        { storeId: store.id, dashboardUrl: '/markets' },
                    ),
                );
                continue;
            }
            const storeCtx = await this.createStoreContext(ctx, store, defaultMarket);
            // The Zones which apply in this Store, which may differ from the caller's
            let storeZones = allZones;
            let storeShippingZones = shippingZones;
            await run(
                'store-owned-zones',
                async () => {
                    storeZones = await this.zoneService.getAllWithMembers(storeCtx);
                    storeShippingZones = findShippingZones(storeZones).shippingZones;
                    const owned = storeZones.filter(zone => zone.ownerStoreId != null);
                    return findShippingZones(owned).findings.map(finding => ({
                        ...finding,
                        storeId: store.id,
                    }));
                },
                store,
            );
            await run(
                'store-tax-rate-overlaps',
                () =>
                    checkTaxRateOverlaps(storeCtx, this.taxRateService, taxZoneStrategy, {
                        storeId: store.id,
                    }),
                store,
            );
            const input: StoreReadinessInput = {
                ctx: storeCtx,
                callerStoreId: ctx.store?.id,
                newContext: () => this.createStoreContext(ctx, store, defaultMarket),
                store,
                storeId: store.id,
                allZones: storeZones,
                shippingZones: storeShippingZones,
                markets,
                defaultMarket,
            };
            await run('default-zones', () => Promise.resolve(checkDefaultZones(input)), store);
            await run('market-tax-country', () => checkMarketTaxCountry(input, this.connection), store);
            await run('prices', () => checkPrices(input, this.connection, this.priceListResolver), store);
            await run('seller-coupon-codes', () => checkSellerCouponCodes(input, this.connection), store);
            await run(
                'tax-rates',
                () =>
                    checkTaxRates(input, {
                        connection: this.connection,
                        taxRateService: this.taxRateService,
                        taxZoneStrategy,
                    }),
                store,
            );
            await run(
                'tax-inclusive-rates',
                () =>
                    checkTaxInclusiveRates(input, {
                        connection: this.connection,
                        taxRateService: this.taxRateService,
                        taxZoneStrategy,
                    }),
                store,
            );
            await run(
                'shipping',
                () =>
                    checkShipping(input, {
                        connection: this.connection,
                        shippingMethodService: this.shippingMethodService,
                        orderTestingService: this.orderTestingService,
                    }),
                store,
            );
            await run(
                'payment-methods',
                () => checkPaymentMethods(input, this.paymentMethodService, this.configService),
                store,
            );
            await run('stock-locations', () => checkStockLocations(input, this.stockLocationService), store);
            await run(
                'market-stock-locations',
                () => checkMarketStockLocations(input, this.stockLocationService),
                store,
            );
            await run(
                'sales-channel-stock-locations',
                () =>
                    checkSalesChannelStockLocations(input, {
                        connection: this.connection,
                        stockLocationService: this.stockLocationService,
                    }),
                store,
            );
            await run(
                'search-index',
                () => checkSearchIndex(input, this.connection, this.configService.taxOptions.taxZoneStrategy),
                store,
            );
        }

        return {
            ready: !findings.some(finding => finding.severity === StoreReadinessSeverity.ERROR),
            findings,
        };
    }

    /**
     * @description
     * A page of the variants which a `store.market.missing-prices` finding counts: those the
     * Market's Store lists without a catalog price in the Market's currency, from the same query as
     * the count. Needs `ReadSettings`, and `ReadCatalog` or `ReadProduct`, on the Market's Store. A
     * page takes at most 100 variants, and 25 by default.
     *
     * @since 4.0.0
     */
    findMissingPrices(ctx: RequestContext, input: MissingPricesInput): Promise<MissingPricesPage> {
        return findMissingPrices(
            ctx,
            {
                connection: this.connection,
                roleService: this.roleService,
                productVariantService: this.productVariantService,
            },
            input,
        );
    }

    /**
     * Pre-check run before any Store query so unauthorized callers cannot trigger full-table Store
     * scans or probe `storeIds` existence.
     */
    private async assertMayCheck(ctx: RequestContext): Promise<void> {
        if (ctx.isSellerContext) {
            throw new ForbiddenError();
        }
        if (ctx.activeUserId == null) {
            return;
        }
        if (ctx.store != null && !ctx.isGlobal) {
            if (
                !(await this.roleService.userHasPermissionsFresh(ctx, [Permission.ReadSettings], {
                    kind: 'store',
                    storeId: ctx.store.id,
                }))
            ) {
                throw new ForbiddenError();
            }
            return;
        }
        if (ctx.userHasPermissions([Permission.ReadSettings])) {
            return;
        }
        const user = ctx.session?.user;
        const hasStoreReadSettings =
            user != null &&
            user.storePermissions.some(entry =>
                ctx.userHasPermissions([Permission.ReadSettings], { kind: 'store', storeId: entry.storeId }),
            );
        if (!hasStoreReadSettings) {
            throw new ForbiddenError();
        }
    }

    /**
     * Every Store on which the active user holds `ReadSettings`. A Store asked for by ID that does
     * not exist, or that the user may not read, is refused, so a report never looks ready for a
     * Store it did not check.
     */
    private findStoresToCheck(ctx: RequestContext, storeIds?: ID[]): Promise<Store[]> {
        return storeIds ? this.findRequestedStores(ctx, storeIds) : this.findReadableStores(ctx);
    }

    private canRead(ctx: RequestContext, store: Store): Promise<boolean> {
        return this.roleService.userHasPermissionsFresh(ctx, [Permission.ReadSettings], {
            kind: 'store',
            storeId: store.id,
        });
    }

    private async findRequestedStores(ctx: RequestContext, storeIds: ID[]): Promise<Store[]> {
        const stores: Store[] = [];
        for (const id of storeIds) {
            const store = await this.connection.getRepository(ctx, Store).findOne({ where: { id } });
            if (!store) {
                throw new EntityNotFoundError('Store', id);
            }
            if (!(await this.canRead(ctx, store))) {
                throw new ForbiddenError();
            }
            stores.push(store);
        }
        return stores;
    }

    /** Paged, so an installation with more Stores than one query returns is checked in full. */
    private async findReadableStores(ctx: RequestContext): Promise<Store[]> {
        const readable: Store[] = [];
        let skip = 0;
        for (;;) {
            const page = await this.connection.getRepository(ctx, Store).find({
                order: { id: 'ASC' },
                skip,
                take: STORE_PAGE_SIZE,
            });
            for (const store of page) {
                if (await this.canRead(ctx, store)) {
                    readable.push(store);
                }
            }
            if (page.length < STORE_PAGE_SIZE) {
                break;
            }
            skip += page.length;
        }
        return readable;
    }

    /**
     * Services scope their queries by `ctx.store` and `ctx.market`, and the sample order is priced in the Market's
     * currency and language, so each Store is checked with a context of its own, in its default Market.
     */
    private createStoreContext(ctx: RequestContext, store: Store, market: Market): Promise<RequestContext> {
        return this.requestContextService.create({
            apiType: ctx.apiType,
            store: store.id,
            marketCode: market.code,
            languageCode: market.defaultLanguageCode,
            currencyCode: market.currencyCode,
        });
    }
}
