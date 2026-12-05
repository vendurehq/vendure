import {
    CreateSalesChannelInput,
    SalesChannelAssortmentInput,
    UpdateSalesChannelInput,
} from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { SalesChannel } from '../../entity/sales-channel/sales-channel.entity';
import { VendureEntityEvent } from '../vendure-entity-event';

type SalesChannelInputTypes =
    | CreateSalesChannelInput
    | UpdateSalesChannelInput
    | SalesChannelAssortmentInput
    | ID;

/**
 * @description
 * This event is fired whenever a {@link SalesChannel} is added, updated or deleted through the
 * {@link SalesChannelService}. The SalesChannel which mirrors a Channel is also written when the
 * Channel is, which publishes a {@link ChannelEvent} instead.
 *
 * @docsCategory events
 * @docsPage Event Types
 * @since 4.0.0
 */
export class SalesChannelEvent extends VendureEntityEvent<SalesChannel, SalesChannelInputTypes> {
    constructor(
        ctx: RequestContext,
        entity: SalesChannel,
        type: 'created' | 'updated' | 'deleted',
        input?: SalesChannelInputTypes,
    ) {
        super(entity, type, ctx, input);
    }
}
