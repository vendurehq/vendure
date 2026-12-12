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
 * RequestContext constructor does. A global context stays global only while its Channel is the
 * default Channel, and a context which is not global never becomes global.
 */
export class MutableRequestContext extends RequestContext {
    constructor(options: ConstructorParameters<typeof RequestContext>[0]) {
        super(options);
    }
    private mutatedChannel: Channel | undefined;
    private mutatedScope: RequestContextScope | undefined;

    setChannel(channel: Channel, scope?: RequestContextScope) {
        const sameChannel = idsAreEqual(channel.id, super.channel?.id);
        this.mutatedChannel = channel;
        // As in copy(): a global context without a Store stays without one in its own Channel
        this.mutatedScope =
            !scope && sameChannel
                ? undefined
                : RequestContext.scopeOf(channel, scope, sameChannel && super.isGlobal && !super.store);
    }

    get channel(): Channel {
        return this.mutatedChannel ?? super.channel;
    }

    get channelId(): ID {
        return this.mutatedChannel?.id ?? super.channelId;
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

    get isGlobal(): boolean {
        if (!this.mutatedChannel || idsAreEqual(this.mutatedChannel.id, super.channel?.id)) {
            return super.isGlobal;
        }
        return super.isGlobal && RequestContext.isDefaultChannel(this.mutatedChannel);
    }

    static deserialize(ctxObject: SerializedRequestContext): MutableRequestContext {
        return new MutableRequestContext(MutableRequestContext.deserializedOptions(ctxObject));
    }
}
