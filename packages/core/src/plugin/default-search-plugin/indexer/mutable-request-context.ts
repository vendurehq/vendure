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
 * original one, and has no Store, Market or SalesChannel for any other Channel.
 */
export class MutableRequestContext extends RequestContext {
    constructor(options: ConstructorParameters<typeof RequestContext>[0]) {
        super(options);
    }
    private mutatedChannel: Channel | undefined;
    private mutatedScope: RequestContextScope | undefined;

    setChannel(channel: Channel, scope?: RequestContextScope) {
        this.mutatedChannel = channel;
        this.mutatedScope = scope;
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
        return this.keepsOwnScope() ? super.store : this.mutatedScope?.store;
    }

    get market(): Market | undefined {
        return this.keepsOwnScope() ? super.market : this.mutatedScope?.market;
    }

    get salesChannel(): SalesChannel | undefined {
        return this.keepsOwnScope() ? super.salesChannel : this.mutatedScope?.salesChannel;
    }

    static deserialize(ctxObject: SerializedRequestContext): MutableRequestContext {
        return new MutableRequestContext(MutableRequestContext.deserializedOptions(ctxObject));
    }

    private keepsOwnScope(): boolean {
        return (
            !this.mutatedChannel ||
            (!this.mutatedScope && idsAreEqual(this.mutatedChannel.id, super.channel?.id))
        );
    }
}
