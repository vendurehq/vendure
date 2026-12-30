import { CurrencyCode } from '@vendure/common/lib/generated-types';

import {
    RequestContext,
    RequestContextScope,
    SerializedRequestContext,
} from '../../../api/common/request-context';
import { idsAreEqual } from '../../../common/utils';
import { Market } from '../../../entity/market/market.entity';
import { SalesChannel } from '../../../entity/sales-channel/sales-channel.entity';
import { Store } from '../../../entity/store/store.entity';

/**
 * @description
 * This is used during search index creation to allow us to use a single
 * RequestContext, but switch its Store, Market and SalesChannel. In this way, we can take
 * full advantage of the RequestContextCacheService, and _massively_ cut
 * down on the number of DB calls being made during indexing.
 *
 * `setScope()` switches the Store, Market and SalesChannel, and `setScope()` without a scope
 * switches back to the context's own. A global context stays global only in its own Store, and a
 * context which is not global never becomes global.
 */
export class MutableRequestContext extends RequestContext {
    constructor(options: ConstructorParameters<typeof RequestContext>[0]) {
        super(options);
    }
    private mutatedScope: RequestContextScope | undefined;

    setScope(scope?: RequestContextScope) {
        this.mutatedScope = scope && {
            store: scope.store,
            market: scope.market,
            salesChannel: scope.salesChannel,
        };
    }

    get currencyCode(): CurrencyCode | undefined {
        return this.mutatedScope ? this.mutatedScope.market?.currencyCode : super.currencyCode;
    }

    get store(): Store | undefined {
        return this.mutatedScope ? this.mutatedScope.store : super.store;
    }

    get market(): Market | undefined {
        return this.mutatedScope ? this.mutatedScope.market : super.market;
    }

    get salesChannel(): SalesChannel | undefined {
        return this.mutatedScope ? this.mutatedScope.salesChannel : super.salesChannel;
    }

    /**
     * A copy re-scoped to a `scope` is scoped to it, not to a scope set with `setScope()` on this
     * context, which would otherwise override it.
     */
    copy(...args: Parameters<RequestContext['copy']>): RequestContext {
        const copy = super.copy(...args) as MutableRequestContext;
        if (args[0]) {
            copy.mutatedScope = undefined;
        }
        return copy;
    }

    get isGlobal(): boolean {
        if (!this.mutatedScope) {
            return super.isGlobal;
        }
        const storeId = this.mutatedScope.store?.id;
        const ownStoreId = super.store?.id;
        const sameStore = storeId == null ? ownStoreId == null : idsAreEqual(storeId, ownStoreId);
        return super.isGlobal && sameStore;
    }

    static deserialize(ctxObject: SerializedRequestContext): MutableRequestContext {
        return new MutableRequestContext(MutableRequestContext.deserializedOptions(ctxObject));
    }
}
