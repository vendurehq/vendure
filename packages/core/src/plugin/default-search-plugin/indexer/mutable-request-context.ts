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
 * RequestContext, but mutate the active Store, Market and SalesChannel scope. In this way, we can
 * take full advantage of the RequestContextCacheService, and _massively_ cut down on the number of
 * DB calls being made during indexing.
 */
export class MutableRequestContext extends RequestContext {
    constructor(options: ConstructorParameters<typeof RequestContext>[0]) {
        super(options);
    }
    private mutatedScope: RequestContextScope | undefined;
    private mutatedIsGlobal: boolean | undefined;

    setScope(scope: RequestContextScope, options?: { isGlobal?: boolean }) {
        const sameStore =
            scope.store?.id != null &&
            super.store?.id != null &&
            idsAreEqual(scope.store.id, super.store.id);
        this.mutatedScope = scope;
        this.mutatedIsGlobal = super.seller
            ? false
            : options?.isGlobal !== undefined
              ? options.isGlobal
              : sameStore
                ? super.isGlobal
                : !scope.store;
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
     * A copy re-scoped to a `scope` is scoped to it, not to a scope set with `setScope()`
     * on this context, which would otherwise override it.
     */
    copy(...args: Parameters<RequestContext['copy']>): RequestContext {
        const copy = super.copy(...args) as MutableRequestContext;
        if (args[0]) {
            copy.mutatedScope = undefined;
            copy.mutatedIsGlobal = undefined;
        }
        return copy;
    }

    get isGlobal(): boolean {
        return this.mutatedIsGlobal !== undefined ? this.mutatedIsGlobal : super.isGlobal;
    }

    static deserialize(ctxObject: SerializedRequestContext): MutableRequestContext {
        return new MutableRequestContext(MutableRequestContext.deserializedOptions(ctxObject));
    }
}
