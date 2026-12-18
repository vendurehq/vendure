import { Injectable } from '@nestjs/common';

import { Logger } from '../config/logger/vendure-logger';
import { TransactionalConnection } from '../connection/transactional-connection';
import { Administrator } from '../entity/administrator/administrator.entity';
import { EventBus } from '../event-bus';
import { InitializerEvent } from '../event-bus/events/initializer-event';
import {
    assertV4DataMigrationsComplete,
    V4_DATA_MIGRATION_CHECKS,
    V4DataMigrationCheck,
} from '../migration-utils/v4_0_data_migration_checks';
import { hasLegacyRoleTables } from '../migration-utils/v4_0_role_assignments';
import { findLegacyCatalogAssignmentTables } from '../migration-utils/v4_0_stores_catalog';
import { writeStoresOfNewChannels } from '../migration-utils/v4_0_stores_mirror';
import { hasLegacyProductVariantPriceTable } from '../migration-utils/v4_0_stores_prices';

import { AdministratorService } from './services/administrator.service';
import { GlobalSettingsService } from './services/global-settings.service';
import { PaymentMethodService } from './services/payment-method.service';
import { RoleService } from './services/role.service';
import { SellerService } from './services/seller.service';
import { ShippingMethodService } from './services/shipping-method.service';
import { StockLocationService } from './services/stock-location.service';
import { StoreService } from './services/store.service';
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
        private storeService: StoreService,
        private roleService: RoleService,
        private administratorService: AdministratorService,
        private shippingMethodService: ShippingMethodService,
        private globalSettingsService: GlobalSettingsService,
        private taxRateService: TaxRateService,
        private sellerService: SellerService,
        private eventBus: EventBus,
        private stockLocationService: StockLocationService,
        private paymentMethodService: PaymentMethodService,
    ) {}

    async onModuleInit() {
        await this.awaitDbSchemaGeneration();
        await this.assertDataMigrationsComplete(V4_DATA_MIGRATION_CHECKS.filter(c => c !== 'prices'));
        // Only once the v4 migration has run, which the checks above ensure
        await this.writeStoresOfNewChannels();
        // After the Stores of new Channels are written: it counts a Channel without a Store as not migrated
        await this.assertDataMigrationsComplete(['prices']);
        // IMPORTANT - why manually invoke these init methods rather than just relying on
        // Nest's "onModuleInit" lifecycle hook within each individual service class?
        // The reason is that the order of invocation matters. By explicitly invoking the
        // methods below, we can e.g. guarantee that the first Store exists
        // (storeService.initStores()) before we try to create the stock locations, which are
        // assigned to it.
        await this.zoneService.initZones();
        await this.globalSettingsService.initGlobalSettings();
        await this.sellerService.initSellers();
        await this.warnAboutLegacyTables();
        await this.storeService.initStores();
        await this.roleService.initRoles();
        await this.administratorService.initAdministrators();
        await this.shippingMethodService.initShippingMethods();
        await this.taxRateService.initTaxRates();
        await this.stockLocationService.initStockLocations();
        await this.paymentMethodService.warnAboutMethodsWithoutOwner();
        await this.eventBus.publish(new InitializerEvent());
    }

    /**
     * Refuses to start on a database upgraded from v3 whose data migrations have not run, with one
     * error which lists each of them and names the command which upgrades the database (see
     * checkV4DataMigrations). Vendure migrates no data on startup, also not with synchronize
     * enabled: the data migrations run from the v4 migration.
     */
    private async assertDataMigrationsComplete(checks: V4DataMigrationCheck[]) {
        const queryRunner = this.connection.rawConnection.createQueryRunner();
        try {
            await assertV4DataMigrationsComplete(queryRunner, {
                checks,
                warn: message => Logger.warn(message),
            });
        } finally {
            await queryRunner.release();
        }
    }

    /**
     * Writes the Store, Market and SalesChannel of each Channel which a v3 server created during a
     * rolling deployment, and logs a warning (see writeStoresOfNewChannels). Writes nothing before
     * the v4 migration has written the Stores of the Channels.
     */
    private async writeStoresOfNewChannels() {
        const queryRunner = this.connection.rawConnection.createQueryRunner();
        try {
            await writeStoresOfNewChannels(queryRunner, { warn: message => Logger.warn(message) });
        } finally {
            await queryRunner.release();
        }
        // A migration before startup may have written Stores
        this.storeService.clearStoreCaches();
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
