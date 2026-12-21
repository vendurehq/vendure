import { Injectable } from '@nestjs/common';
import { Permission } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { EntityNotFoundError, ForbiddenError } from '../../common/error/errors';
import { ConfigService } from '../../config/config.service';
import { Logger } from '../../config/logger/vendure-logger';
import {
    StoreReadinessCheckInput,
    StoreReadinessFinding,
    StoreReadinessReport,
    StoreReadinessSeverity,
} from '../../config/store-readiness/store-readiness-check';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { Market } from '../../entity/market/market.entity';
import { Store } from '../../entity/store/store.entity';
import { Zone } from '../../entity/zone/zone.entity';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import { RequestContextService } from '../helpers/request-context/request-context.service';
import {
    findMissingPrices,
    MissingPricesInput,
    MissingPricesPage,
} from '../helpers/store-readiness/missing-prices';
import {
    findShippingZones,
    finding,
    noMarketFinding,
    pickDefaultMarket,
} from '../helpers/store-readiness/store-readiness-types';

import { ProductVariantService } from './product-variant.service';
import { RoleService } from './role.service';
import { ZoneService } from './zone.service';

/** How many Stores to load per query. */
const STORE_PAGE_SIZE = 100;

/**
 * A finding for a check that threw, so one broken check does not hide the others. It names the
 * check but not the error, which can hold database or schema details: the server log has those.
 */
function checkFailedFinding(ctx: RequestContext, check: string, store?: Store): StoreReadinessFinding {
    return finding(ctx, {
        code: 'store.check.failed',
        severity: StoreReadinessSeverity.ERROR,
        messageKey: store ? 'check-failed-in-store' : 'check-failed',
        variables: { check, store: store?.code },
        storeId: store?.id,
    });
}

/**
 * @description
 * Reports the setup gaps that stop a Store from taking an order, such as a missing tax rate, no
 * shipping method that is eligible for a Zone, or no payment method. Each gap is a coded
 * {@link StoreReadinessFinding} with the changes that fix it. The checks are the
 * {@link StoreReadinessCheck}s of `systemOptions.storeReadinessChecks`.
 *
 * The check writes nothing and publishes no events, so it is safe to run on a live store. It checks
 * shipping for one sample country per Zone, with an order built in memory by
 * {@link OrderTestingService}.
 *
 * The report backs the Admin API `storeReadiness` query.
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
        private readonly requestContextService: RequestContextService,
        private readonly roleService: RoleService,
        private readonly productVariantService: ProductVariantService,
        private readonly listQueryBuilder: ListQueryBuilder,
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
     * - The checks of the setup that no Store owns, such as the global Zones and tax rates, run only
     *   when the caller holds `ReadSettings` in the active context (or has no active user, e.g.
     *   server-side/CLI).
     *
     * Each check runs once for the setup that no Store owns, when the caller may read the settings
     * of its context, and then once per Store, in a context of the Store's default Market. A check
     * that throws is reported as a `store.check.failed` finding, so one broken check does not hide
     * the others.
     */
    async check(ctx: RequestContext, options: { storeIds?: ID[] } = {}): Promise<StoreReadinessReport> {
        await this.assertMayCheck(ctx);
        const storesToCheck = await this.findStoresToCheck(ctx, options.storeIds);

        const checks = this.configService.systemOptions.storeReadinessChecks;
        const findings: StoreReadinessFinding[] = [];
        // Runs one step. A step that throws is reported as a finding, and the others still run.
        const run = async (name: string, fn: () => Promise<StoreReadinessFinding[]>, store?: Store) => {
            try {
                findings.push(...(await fn()));
            } catch (error) {
                const where = store ? ` for store "${store.code}"` : '';
                Logger.error(
                    `Store readiness check "${name}" failed${where}: ${error instanceof Error ? error.message : String(error)}`,
                    undefined,
                    error instanceof Error ? error.stack : undefined,
                );
                findings.push(checkFailedFinding(ctx, name, store));
            }
        };
        const runChecks = async (checkCtx: RequestContext, input: StoreReadinessCheckInput) => {
            for (const check of checks) {
                await run(check.name, () => check.check(checkCtx, input), input.store);
            }
        };

        let zones: Zone[] = [];
        // Only check the setup that no Store owns when the caller holds ReadSettings in the active
        // context (or has no active user, e.g. server-side/CLI), so a Store-only admin calling
        // headerless does not receive global findings without a storeId.
        const canReadContextScope =
            ctx.activeUserId == null || ctx.userHasPermissions([Permission.ReadSettings]);
        if (canReadContextScope) {
            await run('zones', async () => {
                zones = await this.zoneService.getAllWithMembers(ctx);
                return [];
            });
            await runChecks(ctx, { zones, shippingZones: findShippingZones(zones) });
        }

        for (const store of storesToCheck) {
            let markets: Market[] | undefined;
            await run(
                'markets',
                async () => {
                    // One query for all Markets of the Store, which the checks share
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
                findings.push(noMarketFinding(ctx, store));
                continue;
            }
            const newContext = () => this.createStoreContext(ctx, store, defaultMarket);
            const storeCtx = await newContext();
            // The Zones which apply in this Store, which may differ from the caller's
            let storeZones = zones;
            await run(
                'zones',
                async () => {
                    storeZones = await this.zoneService.getAllWithMembers(storeCtx);
                    return [];
                },
                store,
            );
            await runChecks(storeCtx, {
                store,
                markets,
                defaultMarket,
                newContext,
                zones: storeZones,
                shippingZones: findShippingZones(storeZones),
            });
        }

        return {
            ready: !findings.some(f => f.severity === StoreReadinessSeverity.ERROR),
            findings,
        };
    }

    /**
     * @description
     * A page of the variants which a `store.market.missing-prices` finding counts: those the
     * Market's Store lists without a catalog price in the Market's currency, from the same query as
     * the count. Needs `ReadSettings`, and `ReadCatalog` or `ReadProduct`, on the Market's Store. A
     * page takes at most 100 variants, and 25 by default. The options filter and sort the variants
     * as `ProductVariantListOptions` do.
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
                listQueryBuilder: this.listQueryBuilder,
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
            // The request's translation function, which the findings' messages are translated with
            req: ctx.req,
            apiType: ctx.apiType,
            store: store.id,
            marketCode: market.code,
            languageCode: market.defaultLanguageCode,
            currencyCode: market.currencyCode,
        });
    }
}
