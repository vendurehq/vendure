import { Injectable } from '@nestjs/common';

import { RequestContext } from '../../api/common/request-context';
import { RequestContextCacheService } from '../../cache/request-context-cache.service';
import {
    BuyerTargetKey,
    BuyerTargetScope,
    BuyerTargetStrategy,
    PUBLIC_BUYER_TARGET_TYPE,
} from '../../config/catalog/buyer-target-strategy';
import { Buyer } from '../../config/catalog/product-variant-buyer-price-strategy';
import { ConfigService } from '../../config/config.service';

/**
 * @description
 * The registry of buyer targets: the public, and the types of the configured
 * {@link BuyerTargetStrategy}s.
 *
 * @docsCategory services
 * @since 4.0.0
 */
@Injectable()
export class BuyerTargetService {
    constructor(
        private configService: ConfigService,
        private requestCache: RequestContextCacheService,
    ) {}

    /**
     * @description
     * The registered target types, the public included.
     */
    getTargetTypes(): string[] {
        return [PUBLIC_BUYER_TARGET_TYPE, ...this.strategies.map(strategy => strategy.type)];
    }

    /**
     * @description
     * Whether the IDs of this type are entity IDs. See `BuyerTargetStrategy.entityIds`.
     */
    hasEntityIds(type: string): boolean {
        return this.strategies.some(strategy => strategy.type === type && !!strategy.entityIds);
    }

    /**
     * @description
     * The keys which the buyer matches, the public included. They are resolved once for each
     * request, Customer and Company.
     */
    async getTargetKeys(ctx: RequestContext, buyer: Buyer): Promise<BuyerTargetKey[]> {
        const [customerId, company] = await Promise.all([buyer.getCustomerId(), buyer.getCompany()]);
        const cacheKey = `BuyerTargetService.keys(${customerId ?? ''},${company?.id ?? ''})`;
        return this.requestCache.get(ctx, cacheKey, async () => {
            const keys: BuyerTargetKey[] = [{ type: PUBLIC_BUYER_TARGET_TYPE, targetId: '' }];
            for (const strategy of this.strategies) {
                for (const id of await strategy.getTargetIds(ctx, buyer)) {
                    keys.push({ type: strategy.type, targetId: String(id) });
                }
            }
            return keys;
        });
    }

    /**
     * @description
     * Whether the target exists and is within reach of the owner. `false` for an unregistered type.
     */
    async hasTarget(ctx: RequestContext, key: BuyerTargetKey, scope: BuyerTargetScope): Promise<boolean> {
        if (key.type === PUBLIC_BUYER_TARGET_TYPE) {
            return key.targetId === '';
        }
        const strategy = this.strategies.find(s => s.type === key.type);
        return strategy ? strategy.hasTarget(ctx, key.targetId, scope) : false;
    }

    private get strategies(): BuyerTargetStrategy[] {
        return this.configService.catalogOptions.buyerTargetStrategies ?? [];
    }
}
