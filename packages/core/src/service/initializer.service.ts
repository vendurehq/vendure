import { Injectable } from '@nestjs/common';

import { ConfigService } from '../config/config.service';
import { Logger } from '../config/logger/vendure-logger';
import { TransactionalConnection } from '../connection/transactional-connection';
import { Administrator } from '../entity/administrator/administrator.entity';
import { EventBus } from '../event-bus';
import { InitializerEvent } from '../event-bus/events/initializer-event';
import { withChannelsMigrationHint } from '../migration-utils/channels-migration-hint';
import { assertCustomerPoolsMigrated } from '../migration-utils/v4_0_customer_pools';
import { assertGlobalStockSettingsMigrated } from '../migration-utils/v4_0_global_stock_settings';
import { assertOrderPricingSnapshotComplete } from '../migration-utils/v4_0_order_pricing_upgrade';
import { assertOrderStoresMigrated } from '../migration-utils/v4_0_order_stores';
import {
    ensureRoleAssignmentDataMigrated,
    hasLegacyRoleTables,
} from '../migration-utils/v4_0_role_assignments';
import {
    ensureCatalogAssignmentsMigrated,
    findLegacyCatalogAssignmentTables,
} from '../migration-utils/v4_0_stores_catalog';
import { ensureStoreMirrorInSync } from '../migration-utils/v4_0_stores_mirror';
import {
    ensureProductVariantPricesMigrated,
    hasLegacyProductVariantPriceTable,
} from '../migration-utils/v4_0_stores_prices';

import { AdministratorService } from './services/administrator.service';
import { ChannelService } from './services/channel.service';
import { GlobalSettingsService } from './services/global-settings.service';
import { PaymentMethodService } from './services/payment-method.service';
import { RoleService } from './services/role.service';
import { SellerService } from './services/seller.service';
import { ShippingMethodService } from './services/shipping-method.service';
import { StockLocationService } from './services/stock-location.service';
import { TaxRateService } from './services/tax-rate.service';
import { ZoneService } from './services/zone.service';

/**
 * @description
 * Only used internally to run the various service init methods in the correct
 * sequence on bootstrap.
 *
 * @docsCategory services
 */
@Injectable()
export class InitializerService {
    constructor(
        private connection: TransactionalConnection,
        private zoneService: ZoneService,
        private channelService: ChannelService,
        private roleService: RoleService,
        private administratorService: AdministratorService,
        private shippingMethodService: ShippingMethodService,
        private globalSettingsService: GlobalSettingsService,
        private taxRateService: TaxRateService,
        private sellerService: SellerService,
        private eventBus: EventBus,
        private stockLocationService: StockLocationService,
        private paymentMethodService: PaymentMethodService,
        private configService: ConfigService,
    ) {}

    async onModuleInit() {
        await this.awaitDbSchemaGeneration();
        await withChannelsMigrationHint(() => this.assertStockSettingsMigrated());
        await this.assertOrderPricingSnapshotComplete();
        await withChannelsMigrationHint(() => this.assertCustomerPoolsMigrated());
        await withChannelsMigrationHint(() => this.assertOrderStoresMigrated());
        // IMPORTANT - why manually invoke these init methods rather than just relying on
        // Nest's "onModuleInit" lifecycle hook within each individual service class?
        // The reason is that the order of invocation matters. By explicitly invoking the
        // methods below, we can e.g. guarantee that the default channel exists
        // (channelService.initChannels()) before we try to create any roles (which assume that
        // there is a default Channel to work with.
        await this.zoneService.initZones();
        await this.globalSettingsService.initGlobalSettings();
        await this.sellerService.initSellers();
        // Before initChannels(), which mirrors the default Channel when it creates it or changes
        // its token: that would hide a database on which the helper has never run.
        await withChannelsMigrationHint(() => this.ensureStoreMirrorInSync());
        // After the Store mirror, since the copied rows refer to the Stores
        await withChannelsMigrationHint(() => this.ensureRoleAssignmentDataMigrated());
        await withChannelsMigrationHint(() => this.ensureCatalogAssignmentsMigrated());
        // After the Store mirror, which writes the base lists that the prices go to
        await withChannelsMigrationHint(() => this.ensureProductVariantPricesMigrated());
        await this.warnAboutLegacyTables();
        await this.channelService.initChannels();
        await this.roleService.initRoles();
        await this.administratorService.initAdministrators();
        await this.shippingMethodService.initShippingMethods();
        await this.taxRateService.initTaxRates();
        await this.stockLocationService.initStockLocations();
        await this.paymentMethodService.warnAboutMethodsWithoutOwner();
        await this.eventBus.publish(new InitializerEvent());
    }

    /**
     * Refuses to start on a database whose pre-v4 role grants have not been migrated: the
     * role_assignment table would be empty and every Administrator except the configured
     * superadmin would be locked out. With synchronize enabled there is no migration to run
     * the data migration from, so it runs here instead. It runs after ensureStoreMirrorInSync(),
     * because the migrated assignments refer to the Stores of the Channels.
     *
     * The pre-v4 tables which are left in place are reported by warnAboutLegacyTables().
     */
    private async ensureRoleAssignmentDataMigrated() {
        const queryRunner = this.connection.rawConnection.createQueryRunner();
        try {
            const migrated = await ensureRoleAssignmentDataMigrated(queryRunner, {
                synchronize: !!this.connection.rawConnection.options.synchronize,
            });
            if (migrated) {
                Logger.info('Migrated the pre-v4 role grants to role assignments (synchronize is enabled)');
            }
        } finally {
            await queryRunner.release();
        }
    }

    /**
     * Refuses to start on a v3 database whose inventory tracking or out-of-stock threshold
     * setting has not been moved from the GlobalSettings to the Channels (see
     * assertGlobalStockSettingsMigrated). The error names every helper still to be called. The
     * migrations themselves run from the user's v4 migration, not here.
     */
    private async assertStockSettingsMigrated() {
        const queryRunner = this.connection.rawConnection.createQueryRunner();
        try {
            await assertGlobalStockSettingsMigrated(queryRunner);
        } finally {
            await queryRunner.release();
        }
    }

    /**
     * Refuses to start while a Customer or CustomerGroup has no CustomerPool, i.e. the v4
     * migration's migrateCustomersToPools() hasn't run (see assertCustomerPoolsMigrated).
     */
    private async assertCustomerPoolsMigrated() {
        const queryRunner = this.connection.rawConnection.createQueryRunner();
        try {
            await assertCustomerPoolsMigrated(queryRunner);
        } finally {
            await queryRunner.release();
        }
    }

    /**
     * Refuses to start while `order.storeId` is missing, or nullable after the v3 tables are gone
     * (see assertOrderStoresMigrated).
     */
    private async assertOrderStoresMigrated() {
        const queryRunner = this.connection.rawConnection.createQueryRunner();
        try {
            await assertOrderStoresMigrated(queryRunner, { warn: message => Logger.warn(message) });
        } finally {
            await queryRunner.release();
        }
    }

    /**
     * Refuses to start while an order has no order pricing snapshot, i.e. the v4 migration's
     * backfill hasn't run or finished (see assertOrderPricingSnapshotComplete).
     */
    private async assertOrderPricingSnapshotComplete() {
        const queryRunner = this.connection.rawConnection.createQueryRunner();
        try {
            await assertOrderPricingSnapshotComplete(queryRunner, { warn: message => Logger.warn(message) });
        } finally {
            await queryRunner.release();
        }
    }

    /**
     * Refuses to start on a database whose Channels have never been mirrored into Stores, Markets
     * and SalesChannels, unless synchronize is enabled. Writes the rows of individual Channels which
     * are missing or differ, and logs a warning (see ensureStoreMirrorInSync).
     */
    private async ensureStoreMirrorInSync() {
        const queryRunner = this.connection.rawConnection.createQueryRunner();
        try {
            await ensureStoreMirrorInSync(queryRunner, {
                synchronize: !!this.connection.rawConnection.options.synchronize,
                warn: message => Logger.warn(message),
            });
        } finally {
            await queryRunner.release();
        }
        // The check may have written Stores, and a migration before it may have too
        this.channelService.clearStoreCaches();
    }

    /**
     * Refuses to start on a v3 database whose catalog has not been migrated to the Stores, unless
     * synchronize is enabled, in which case it migrates it (see ensureCatalogAssignmentsMigrated).
     * The counts it returns are ignored: the helpers log what they do.
     */
    private async ensureCatalogAssignmentsMigrated() {
        const queryRunner = this.connection.rawConnection.createQueryRunner();
        try {
            // The helper logs what it copies and skips to the Vendure Logger
            await ensureCatalogAssignmentsMigrated(queryRunner, {
                synchronize: !!this.connection.rawConnection.options.synchronize,
                allStores: this.configService.catalogOptions.storeCatalogMigration.allStores,
            });
        } finally {
            await queryRunner.release();
        }
    }

    /**
     * Refuses to start on a v3 database whose ProductVariant prices have not been copied to
     * PriceLists, unless synchronize is enabled, in which case it copies them (see
     * ensureProductVariantPricesMigrated).
     */
    private async ensureProductVariantPricesMigrated() {
        const queryRunner = this.connection.rawConnection.createQueryRunner();
        try {
            await ensureProductVariantPricesMigrated(queryRunner, {
                synchronize: !!this.connection.rawConnection.options.synchronize,
            });
        } finally {
            await queryRunner.release();
        }
    }

    /**
     * Warns while pre-v4 tables which v4 has migrated from still exist: they are kept for v3
     * servers during a rolling deployment, and should be removed once none is running.
     */
    private async warnAboutLegacyTables() {
        const queryRunner = this.connection.rawConnection.createQueryRunner();
        try {
            const tables: string[] = [];
            const helpers: string[] = [];
            if (await hasLegacyRoleTables(queryRunner)) {
                tables.push('user_roles_role', 'role_channels_channel');
                helpers.push('removeLegacyRoleData()');
            }
            const catalogTables = await findLegacyCatalogAssignmentTables(queryRunner);
            if (catalogTables.length) {
                tables.push(...catalogTables);
                helpers.push('removeLegacyCatalogAssignmentTables()');
            }
            if (await hasLegacyProductVariantPriceTable(queryRunner)) {
                tables.push('product_variant_price');
                helpers.push('removeLegacyProductVariantPriceTable()');
            }
            if (tables.length) {
                Logger.warn(
                    `The pre-v4 tables ${tables.join(', ')} still exist. Once no v3 server or worker is ` +
                        `running, call ${helpers.join(' and ')} from a migration. ` +
                        (catalogTables.length
                            ? 'The Product and Collection assignments of a Channel which a v3 server ' +
                              'creates are copied when its Store is written, on startup or when the ' +
                              'Channel is saved. removeLegacyCatalogAssignmentTables() copies those of ' +
                              'Channels which still have no Store, lists the other assignments which ' +
                              'only the v3 tables hold as not applied, and drops the tables. '
                            : '') +
                        'See https://docs.vendure.io/current/framework/developer-guide/migrating-from-v3/' +
                        'database-migration#removing-the-legacy-tables',
                );
            }
        } finally {
            await queryRunner.release();
        }
    }

    /**
     * On the first run of the server & worker, when dbConnectionOptions.synchronize = true, there can be
     * a race condition where the worker starts up before the server process has had a chance to generate
     * the DB schema. This results in a fatal error as the worker is not able to run its initialization
     * tasks which interact with the DB.
     *
     * This method applies retry logic to give the server time to populate the schema before the worker
     * continues with its bootstrap process.
     */
    private async awaitDbSchemaGeneration() {
        const retries = 20;
        const delayMs = 100;
        for (let attempt = 0; attempt < retries; attempt++) {
            try {
                const result = await this.connection.rawConnection.getRepository(Administrator).find();
                return;
            } catch (e: any) {
                if (attempt < retries - 1) {
                    Logger.warn(`Awaiting DB schema creation... (attempt ${attempt})`);
                    await new Promise(resolve => setTimeout(resolve, delayMs));
                } else {
                    Logger.error('Timed out when awaiting the DB schema to be ready!', undefined, e.stack);
                }
            }
        }
    }
}
