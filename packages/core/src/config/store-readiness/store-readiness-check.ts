import type { StoreReadinessFinding } from '@vendure/common/lib/generated-types';

import { RequestContext } from '../../api/common/request-context';
import { InjectableStrategy } from '../../common/types/injectable-strategy';
import { Market } from '../../entity/market/market.entity';
import { Store } from '../../entity/store/store.entity';
import { Zone } from '../../entity/zone/zone.entity';

/**
 * The report, its findings and their fixes are the generated Admin API types, so the service, the
 * checks and the resolver share one definition.
 */
export { StoreReadinessSeverity } from '@vendure/common/lib/generated-types';
export type {
    StoreReadinessFinding,
    StoreReadinessFix,
    StoreReadinessMissingPrices,
    StoreReadinessReport,
} from '@vendure/common/lib/generated-types';

interface StoreReadinessCheckInputBase {
    /** Every Zone that applies in the context of the check, with its members. */
    zones: Zone[];
    /** The Zones with at least one enabled country, with their members: the Zones an order can ship to. */
    shippingZones: Zone[];
}

/**
 * @description
 * What a {@link StoreReadinessCheck} receives for the setup that no Store owns, such as the global
 * Zones and tax rates. It has no `store`.
 *
 * @docsCategory configuration
 * @docsPage StoreReadinessCheck
 * @since 4.0.0
 */
export interface StoreReadinessSharedInput extends StoreReadinessCheckInputBase {
    store?: undefined;
}

/**
 * @description
 * What a {@link StoreReadinessCheck} receives for one Store.
 *
 * @docsCategory configuration
 * @docsPage StoreReadinessCheck
 * @since 4.0.0
 */
export interface StoreReadinessStoreInput extends StoreReadinessCheckInputBase {
    /** The Store being checked. */
    store: Store;
    /** The Markets of the Store, with their stock locations, default tax Zone and countries. */
    markets: Market[];
    /**
     * The default Market of the Store: the Market `store.defaultMarketId` names, else the first. The
     * context of the check is in this Market. A Store without a Market is reported, and not checked.
     */
    defaultMarket: Market;
    /**
     * A new context for the Store, in its default Market. Core caches the active tax zone per
     * context, so a check that prices several sample orders gives each a context of its own.
     */
    newContext(): Promise<RequestContext>;
}

/**
 * @description
 * The input of {@link StoreReadinessCheck}.check(): the shared setup when `store` is undefined, and
 * one Store otherwise.
 *
 * @docsCategory configuration
 * @docsPage StoreReadinessCheck
 * @since 4.0.0
 */
export type StoreReadinessCheckInput = StoreReadinessSharedInput | StoreReadinessStoreInput;

/**
 * @description
 * One check of the store readiness report, which the `storeReadiness` Admin API query and
 * {@link StoreReadinessService} return. A check finds a setup gap that stops a Store from taking an
 * order, and reports it as a {@link StoreReadinessFinding}, with:
 *
 * - a namespaced `code`, such as `store.no-payment-method`. A plugin uses a namespace of its own;
 * - a `severity`: an `ERROR` means the Store cannot take orders, a `WARNING` that it can;
 * - a `message`, translated with `ctx.translate()` from a key of the i18n messages;
 * - the `storeId`, and the `entityType` and `entityId` of the entity the finding is about;
 * - `fixes`: changes that fix it, each with a namespaced `id`, the `input` the change needs, and a
 *   translated `description`. A client maps the id to the way it makes the change, such as an MCP
 *   tool.
 *
 * A check is called once for the setup that no Store owns (`input.store` is undefined), when the
 * caller may read the settings of its context, and then once per Store checked, with a context in
 * that Store's default Market. A check that only concerns Stores returns no findings for the
 * first call. A check must not write: the report runs on live stores. A check that throws is
 * reported as a `store.check.failed` finding with its `name`, and the other checks still run.
 *
 * :::info
 *
 * This is configured via the `systemOptions.storeReadinessChecks` property of your VendureConfig.
 * The array holds the core checks by default. A plugin adds a check by appending to it, and removes
 * one by filtering on its `name`.
 *
 * :::
 *
 * @example
 * ```ts
 * import { RequestContext, StoreReadinessCheck, StoreReadinessCheckInput, StoreReadinessFinding,
 *     StoreReadinessSeverity, VendurePlugin } from '\@vendure/core';
 *
 * class LogoCheck implements StoreReadinessCheck {
 *     readonly name = 'acme-logo';
 *
 *     async check(ctx: RequestContext, input: StoreReadinessCheckInput): Promise<StoreReadinessFinding[]> {
 *         if (!input.store || input.store.customFields.logo) {
 *             return [];
 *         }
 *         return [{
 *             code: 'acme.store.no-logo',
 *             severity: StoreReadinessSeverity.WARNING,
 *             message: ctx.translate('message.acme-store-no-logo', { code: input.store.code }),
 *             storeId: input.store.id,
 *             entityType: 'Store',
 *             entityId: input.store.id,
 *             fixes: [],
 *         }];
 *     }
 * }
 *
 * \@VendurePlugin({
 *     configuration: config => {
 *         config.systemOptions.storeReadinessChecks = [
 *             ...config.systemOptions.storeReadinessChecks,
 *             new LogoCheck(),
 *         ];
 *         return config;
 *     },
 * })
 * export class LogoPlugin {}
 * ```
 *
 * @docsCategory configuration
 * @docsPage StoreReadinessCheck
 * @docsWeight 0
 * @since 4.0.0
 */
export interface StoreReadinessCheck extends InjectableStrategy {
    /**
     * @description
     * The name of the check, such as `payment-methods`. The `store.check.failed` finding of a check
     * that throws names it, and a config removes a check by it.
     */
    readonly name: string;

    /**
     * @description
     * Returns the findings of the check for the shared setup or for one Store, as `input.store`
     * says.
     */
    check(ctx: RequestContext, input: StoreReadinessCheckInput): Promise<StoreReadinessFinding[]>;
}
