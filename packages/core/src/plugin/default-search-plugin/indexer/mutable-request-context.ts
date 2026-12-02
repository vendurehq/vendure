import { CurrencyCode } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import {
    RequestContext,
    RequestContextScope,
    SerializedRequestContext,
} from '../../../api/common/request-context';
import { idsAreEqual } from '../../../common/utils';
import { Channel } from '../../../entity/channel/channel.entity';
import { Market } from '../../../entity/market/market.entity';
import { SalesChannel } from '../../../entity/sales-channel/sales-channel.entity';
import { Store } from '../../../entity/store/store.entity';

/**
 * @description
 * This is used during search index creation to allow us to use a single
 * RequestContext, but mutate the Channel. In this way, we can take
 * full advantage of the RequestContextCacheService, and _massively_ cut
 * down on the number of DB calls being made during indexing.
 *
 * The Store, Market and SalesChannel follow the Channel: `setChannel()` takes the Channel's
 * mirror as its `scope`. Without one, the context keeps its own scope while the Channel is the
 * original one, and builds the scope from the columns of any other Channel, as the
 * RequestContext constructor does.
 */
export class MutableRequestContext extends RequestContext {
    constructor(options: ConstructorParameters<typeof RequestContext>[0]) {
        super(options);
    }
    private mutatedChannel: Channel | undefined;
    private mutatedScope: RequestContextScope | undefined;

    setChannel(channel: Channel, scope?: RequestContextScope) {
        this.mutatedChannel = channel;
        this.mutatedScope =
            !scope && idsAreEqual(channel.id, super.channel?.id)
                ? undefined
                : RequestContext.scopeOf(channel, scope, this.isGlobalIn(channel));
    }

    get channel(): Channel {
        return this.mutatedChannel ?? super.channel;
    }

    get channelId(): ID {
        return this.mutatedChannel?.id ?? super.channelId;
    }

    get currencyCode(): CurrencyCode {
        return this.mutatedChannel?.defaultCurrencyCode ?? super.currencyCode;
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
     * A copy re-scoped to a `channel` is scoped to it, not to a Channel set with `setChannel()`
     * on this context, which would otherwise override it.
     */
    copy(...args: Parameters<RequestContext['copy']>): RequestContext {
        const copy = super.copy(...args) as MutableRequestContext;
        if (args[0]) {
            copy.mutatedChannel = undefined;
            copy.mutatedScope = undefined;
        }
        return copy;
    }

    /**
     * Like `RequestContext.copy()`, the context is global only in its own Channel, which is the
     * default Channel.
     */
    get isGlobal(): boolean {
        return this.isGlobalIn(this.channel);
    }

    private isGlobalIn(channel: Channel): boolean {
        return super.isGlobal && idsAreEqual(channel.id, super.channel?.id);
    }

    static deserialize(ctxObject: SerializedRequestContext): MutableRequestContext {
        return new MutableRequestContext(MutableRequestContext.deserializedOptions(ctxObject));
    }
}
