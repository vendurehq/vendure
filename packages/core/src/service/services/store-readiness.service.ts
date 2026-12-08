import { Injectable } from '@nestjs/common';
import { COMMAND_EXIT_CODES, defineError } from '@vendure/common/lib/command';
import { CurrencyCode, Permission } from '@vendure/common/lib/generated-types';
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
import {
    checkChannelTaxCountry,
    checkMarketTaxCountry,
} from '../helpers/store-readiness/channel-tax-country.check';
import { checkDefaultZones, checkMarketDefaultZones } from '../helpers/store-readiness/default-zones.check';
import { checkPaymentMethods } from '../helpers/store-readiness/payment-methods.check';
import { checkPrices } from '../helpers/store-readiness/prices.check';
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
    ChannelReadinessInput,
    StoreReadinessFinding,
    StoreReadinessReport,
    StoreReadinessSeverity,
    StoreReadinessTarget,
    toFinding,
} from '../helpers/store-readiness/store-readiness-types';
import { checkSuperadminCredentials } from '../helpers/store-readiness/superadmin-credentials.check';
import { checkTaxInclusiveRates } from '../helpers/store-readiness/tax-inclusive-rates.check';
import { checkTaxRateOverlaps } from '../helpers/store-readiness/tax-rate-overlaps.check';
import { checkTaxRates } from '../helpers/store-readiness/tax-rates.check';
import { getStoreIdOfContext } from '../helpers/utils/owner-scope';

import { OrderTestingService } from './order-testing.service';
import { PaymentMethodService } from './payment-method.service';
import { RoleService } from './role.service';
import { ShippingMethodService } from './shipping-method.service';
import { StockLocationService } from './stock-location.service';
import { StoreService } from './store.service';
import { TaxRateService } from './tax-rate.service';
import { ZoneService } from './zone.service';

/** How many Stores to load per query. */
const STORE_PAGE_SIZE = 100;

export const checkFailed = defineError<{ check: string; channel?: StoreReadinessTarget; error: unknown }>({
    code: 'store.check.failed',
    exit: COMMAND_EXIT_CODES.failed,
    message: ({ check, channel, error }) => {
        const where = channel ? ` for store "${channel.code}"` : '';
        const reason = error instanceof Error ? error.message : String(error);
        return `The "${check}" check failed${where}: ${reason}`;
    },
});

/**
 * @description
 * Reports the setup gaps that stop a Channel from taking an order, such as a missing tax rate, no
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
        private readonly storeService: StoreService,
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
    ) {}

    /**
     * @description
     * Checks every Channel on which the active user holds `ReadSettings`, or only the given Channels.
     * A given Channel that does not exist, or that the user may not read, is refused. A check that throws is reported as a `store.check.failed` finding, so one broken
     * check does not hide the others.
     */
    async check(ctx: RequestContext, options: { storeIds?: ID[] } = {}): Promise<StoreReadinessReport> {
        const findings: StoreReadinessFinding[] = [];
        const run = async (
            check: string,
            fn: () => Promise<StoreReadinessFinding[]>,
            channel?: StoreReadinessTarget,
        ) => {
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
                        { check, channel, error },
                        { channelId: channel?.id },
                    ),
                );
            }
        };

        const { taxZoneStrategy } = this.configService.taxOptions;
        let allZones: ChannelReadinessInput['allZones'] = [];
        let shippingZones: ChannelReadinessInput['shippingZones'] = [];
        await run('shipping-zones', async () => {
            allZones = await this.zoneService.getAllWithMembers(ctx);
            shippingZones = findShippingZones(allZones).shippingZones;
            // Store-owned Zones are reported with their Channel, below
            return findShippingZones(allZones.filter(zone => zone.ownerStoreId == null)).findings;
        });
        await run('tax-rate-overlaps', () => checkTaxRateOverlaps(ctx, this.taxRateService, taxZoneStrategy));
        // Whether the superadmin can be signed in to with the default password is only for a
        // superadmin to know, not for an administrator of one channel.
        if (ctx.userHasPermissions([Permission.SuperAdmin])) {
            await run('superadmin-credentials', () =>
                checkSuperadminCredentials(ctx, {
                    connection: this.connection,
                    configService: this.configService,
                    passwordCipher: this.passwordCipher,
                }),
            );
        }

        for (const storeEntity of await this.findStoresToCheck(ctx, options.storeIds)) {
            const channel = this.toTarget(storeEntity);
            const channelCtx = await this.createStoreContext(ctx, storeEntity);
            // The Zones which apply in this Channel's Store, which may differ from the caller's
            let channelZones = allZones;
            let channelShippingZones = shippingZones;
            await run(
                'store-owned-zones',
                async () => {
                    channelZones = await this.zoneService.getAllWithMembers(channelCtx);
                    channelShippingZones = findShippingZones(channelZones).shippingZones;
                    const owned = channelZones.filter(zone => zone.ownerStoreId != null);
                    return findShippingZones(owned).findings.map(finding => ({
                        ...finding,
                        channelId: channel.id,
                    }));
                },
                channel,
            );
            const { store } = channelCtx;
            if (store) {
                await run(
                    'store-tax-rate-overlaps',
                    () =>
                        checkTaxRateOverlaps(channelCtx, this.taxRateService, taxZoneStrategy, {
                            channelId: channel.id,
                            storeId: store.id,
                        }),
                    channel,
                );
            }
            let markets: Market[] = [];
            await run(
                'markets',
                async () => {
                    // One query for all Markets of the Store, which the Market checks share
                    markets = await this.connection.getRepository(channelCtx, Market).find({
                        where: { storeId: storeEntity.id },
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
                channel,
            );
            const input: ChannelReadinessInput = {
                ctx: channelCtx,
                callerStoreId: ctx.store ? getStoreIdOfContext(ctx) : storeEntity.id,
                newContext: () => this.createStoreContext(ctx, storeEntity),
                channel,
                allZones: channelZones,
                shippingZones: channelShippingZones,
                markets,
                defaultMarketId: store?.defaultMarketId,
            };
            await run('default-zones', () => Promise.resolve(checkDefaultZones(input)), channel);
            await run('market-default-zones', () => Promise.resolve(checkMarketDefaultZones(input)), channel);
            await run('market-tax-country', () => Promise.resolve(checkMarketTaxCountry(input)), channel);
            await run('prices', () => checkPrices(input, this.connection, this.priceListResolver), channel);
            await run('seller-coupon-codes', () => checkSellerCouponCodes(input, this.connection), channel);
            await run('channel-tax-country', () => checkChannelTaxCountry(input, this.connection), channel);
            await run(
                'tax-rates',
                () =>
                    checkTaxRates(input, {
                        connection: this.connection,
                        taxRateService: this.taxRateService,
                        taxZoneStrategy,
                    }),
                channel,
            );
            await run(
                'tax-inclusive-rates',
                () =>
                    checkTaxInclusiveRates(input, {
                        connection: this.connection,
                        taxRateService: this.taxRateService,
                        taxZoneStrategy,
                    }),
                channel,
            );
            await run(
                'shipping',
                () =>
                    checkShipping(input, {
                        connection: this.connection,
                        shippingMethodService: this.shippingMethodService,
                        orderTestingService: this.orderTestingService,
                    }),
                channel,
            );
            await run(
                'payment-methods',
                () => checkPaymentMethods(input, this.paymentMethodService, this.configService),
                channel,
            );
            await run(
                'stock-locations',
                () => checkStockLocations(input, this.stockLocationService),
                channel,
            );
            await run(
                'market-stock-locations',
                () => checkMarketStockLocations(input, this.stockLocationService),
                channel,
            );
            await run(
                'sales-channel-stock-locations',
                () =>
                    checkSalesChannelStockLocations(input, {
                        connection: this.connection,
                        stockLocationService: this.stockLocationService,
                    }),
                channel,
            );
            await run(
                'search-index',
                () => checkSearchIndex(input, this.connection, this.configService.taxOptions.taxZoneStrategy),
                channel,
            );
        }

        return {
            ready: !findings.some(finding => finding.severity === StoreReadinessSeverity.ERROR),
            findings,
        };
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
        return this.roleService.userHasPermissionOn(ctx, { storeId: store.id }, Permission.ReadSettings);
    }

    private readonly storeRelations = {
        defaultMarket: { defaultTaxZone: true, defaultShippingZone: true },
        defaultSalesChannel: true,
    } as const;

    private async findRequestedStores(ctx: RequestContext, storeIds: ID[]): Promise<Store[]> {
        const stores: Store[] = [];
        for (const id of storeIds) {
            const store = await this.connection.getRepository(ctx, Store).findOne({
                where: { id },
                relations: this.storeRelations,
            });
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

    /**
     * Paged, so an installation with more Stores than one list query returns is checked in full.
     */
    private async findReadableStores(ctx: RequestContext): Promise<Store[]> {
        const readable: Store[] = [];
        let skip = 0;
        let totalItems = Infinity;
        while (skip < totalItems) {
            const [items, total] = await this.connection.getRepository(ctx, Store).findAndCount({
                relations: this.storeRelations,
                order: { id: 'ASC' },
                skip,
                take: STORE_PAGE_SIZE,
            });
            for (const store of items) {
                if (await this.canRead(ctx, store)) {
                    readable.push(store);
                }
            }
            if (items.length === 0) {
                break;
            }
            skip += items.length;
            totalItems = total;
        }
        return readable;
    }

    private toTarget(store: Store): StoreReadinessTarget {
        const market = store.defaultMarket;
        return {
            id: store.id,
            code: store.code,
            token: store.defaultSalesChannel?.token ?? '',
            defaultLanguageCode: store.defaultLanguageCode,
            defaultCurrencyCode: market?.currencyCode ?? CurrencyCode.USD,
            pricesIncludeTax: market?.pricesIncludeTax ?? false,
            taxCountryCode: market?.taxCountryCode ?? null,
            defaultTaxZone: market?.defaultTaxZone ?? null,
            defaultShippingZone: market?.defaultShippingZone ?? null,
        };
    }

    /**
     * Services scope their queries by `ctx.store` and `ctx.market`, and the sample order is priced in the Market's
     * default currency and language, so each Store is checked with a context of its own.
     */
    private createStoreContext(ctx: RequestContext, store: Store): Promise<RequestContext> {
        return this.requestContextService.create({
            apiType: ctx.apiType,
            store,
            market: store.defaultMarket ?? undefined,
            salesChannel: store.defaultSalesChannel ?? undefined,
            languageCode: store.defaultLanguageCode,
            currencyCode: store.defaultMarket?.currencyCode,
        });
    }
}
