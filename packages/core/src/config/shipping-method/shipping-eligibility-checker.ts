import { ConfigArg } from '@vendure/common/lib/generated-types';
import { Json } from '@vendure/common/lib/shared-types';
import { createHash } from 'crypto';

import { RequestContext } from '../../api/common/request-context';
import { CacheService } from '../../cache/index';
import {
    ConfigArgs,
    ConfigArgValues,
    ConfigurableOperationDef,
    ConfigurableOperationDefOptions,
} from '../../common/configurable-operation';
import { Injector } from '../../common/index';
import { Order, ShippingMethod } from '../../entity';

/**
 * The result of the last check, with the hash of the `shouldRunCheck` value and the args it was
 * made for.
 */
interface LastCheck {
    inputHash: string;
    eligible: boolean;
}

/**
 * @description
 * Configuration passed into the constructor of a {@link ShippingEligibilityChecker} to
 * configure its behavior.
 *
 * @docsCategory shipping
 */
export interface ShippingEligibilityCheckerConfig<T extends ConfigArgs>
    extends ConfigurableOperationDefOptions<T> {
    check: CheckShippingEligibilityCheckerFn<T>;
    shouldRunCheck?: ShouldRunCheckFn<T>;
}
/**
 * @description
 * The ShippingEligibilityChecker class is used to check whether an order qualifies for a
 * given {@link ShippingMethod}.
 *
 * @example
 * ```ts
 * const minOrderTotalEligibilityChecker = new ShippingEligibilityChecker({
 *     code: 'min-order-total-eligibility-checker',
 *     description: [{ languageCode: LanguageCode.en, value: 'Checks that the order total is above some minimum value' }],
 *     args: {
 *         orderMinimum: { type: 'int', ui: { component: 'currency-form-input' } },
 *     },
 *     check: (ctx, order, args) => {
 *         return order.totalWithTax >= args.orderMinimum;
 *     },
 * });
 * ```
 *
 * @docsCategory shipping
 * @docsPage ShippingEligibilityChecker
 */
export class ShippingEligibilityChecker<
    T extends ConfigArgs = ConfigArgs,
> extends ConfigurableOperationDef<T> {
    private readonly checkFn: CheckShippingEligibilityCheckerFn<T>;
    private readonly shouldRunCheckFn?: ShouldRunCheckFn<T>;
    private cacheService: CacheService;

    constructor(config: ShippingEligibilityCheckerConfig<T>) {
        super(config);
        this.checkFn = config.check;
        this.shouldRunCheckFn = config.shouldRunCheck;
    }

    async init(injector: Injector) {
        await super.init(injector);
        this.cacheService = injector.get(CacheService);
    }

    /**
     * @description
     * Check the given Order to determine whether it is eligible.
     *
     * @internal
     */
    async check(
        ctx: RequestContext,
        order: Order,
        args: ConfigArg[],
        method: ShippingMethod,
    ): Promise<boolean> {
        const cacheKey = this.getLastCheckCacheKey(ctx, order, method);
        if (!this.shouldRunCheckFn || !cacheKey) {
            return this.checkFn(ctx, order, this.argsArrayToHash(args), method);
        }
        const argValues = this.argsArrayToHash(args);
        const input = await this.shouldRunCheckFn(ctx, order, argValues, method);
        // The args are part of the hash, so that a change to them runs the check again
        const inputHash = createHash('sha256').update(JSON.stringify({ input, args })).digest('base64');
        const lastCheck = await this.cacheService.get<LastCheck>(cacheKey);
        if (lastCheck?.inputHash === inputHash && typeof lastCheck.eligible === 'boolean') {
            return lastCheck.eligible;
        }
        const eligible = await this.checkFn(ctx, order, argValues, method);
        await this.cacheService.set(cacheKey, { inputHash, eligible } satisfies LastCheck, {
            ttl: 1000 * 60 * 60 * 5,
        });
        return eligible;
    }

    /**
     * The key under which the last check of this Order and ShippingMethod is cached. The Order
     * and ShippingMethod can be checked in several Stores, Markets and sessions, and one checker
     * can serve several ShippingMethods, so the key holds each of them. An Order or
     * ShippingMethod which has not been saved, or a request without a session, is not cached.
     */
    private getLastCheckCacheKey(ctx: RequestContext, order: Order, method: ShippingMethod) {
        const sessionId = ctx.session?.id;
        if (sessionId == null || sessionId === '' || order?.id == null || method?.id == null) {
            return;
        }
        const storeId = ctx.store?.id ?? order.storeId ?? '';
        const marketId = ctx.market?.id ?? order.marketId ?? '';
        return [
            'ShippingEligibilityChecker:shouldRunCheck',
            this.code,
            sessionId,
            method.id,
            order.id,
            storeId,
            marketId,
        ].join(':');
    }

    /**
     * This is a precaution against attempting to JSON.stringify() a reference to
     * this class, which can lead to a circular reference error.
     */
    protected toJSON() {
        return {};
    }
}

/**
 * @description
 * A function which implements logic to determine whether a given {@link Order} is eligible for
 * a particular shipping method. Once a ShippingMethod has been assigned to an Order, this
 * function will be called on every change to the Order (e.g. updating quantities, adding/removing
 * items etc).
 *
 * If the code running in this function is expensive, then consider also defining
 * a {@link ShouldRunCheckFn} to avoid unnecessary calls.
 *
 * @docsCategory shipping
 */
export type CheckShippingEligibilityCheckerFn<T extends ConfigArgs> = (
    ctx: RequestContext,
    order: Order,
    args: ConfigArgValues<T>,
    method: ShippingMethod,
) => boolean | Promise<boolean>;

/**
 * @description
 * An optional method which is used to decide whether to run the `check()` function.
 * Returns a JSON-compatible object which is cached and compared between calls.
 * If the value and the checker's args are the same, then the `check()` function is not called,
 * and the result of the last check is used. The value is compared for each session, Order,
 * ShippingMethod, Store and Market. So the value must include every part of the Order that
 * `check()` reads.
 *
 * Use of this function is an optimization technique which can be useful when
 * the `check()` function is expensive and should be kept to an absolute minimum.
 *
 * @example
 * ```ts
 * const optimizedChecker = new ShippingEligibilityChecker({
 *   code: 'example',
 *   description: [],
 *   args: {},
 *   check: async (ctx, order) => {
 *     // some slow, expensive function here, which reads
 *     // only the shippingAddress of the Order
 *   },
 *   shouldRunCheck: (ctx, order) => {
 *     // Will only run the `check()` function any time
 *     // the shippingAddress object has changed.
 *     return order.shippingAddress;
 *   },
 * });
 * ```
 *
 * @docsCategory shipping
 */
export type ShouldRunCheckFn<T extends ConfigArgs> = (
    ctx: RequestContext,
    order: Order,
    args: ConfigArgValues<T>,
    method: ShippingMethod,
) => Json | Promise<Json>;
