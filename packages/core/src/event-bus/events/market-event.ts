import {
    CreateMarketInput,
    MarketExclusionsInput,
    UpdateMarketInput,
} from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { Market } from '../../entity/market/market.entity';
import { VendureEntityEvent } from '../vendure-entity-event';

type MarketInputTypes = CreateMarketInput | UpdateMarketInput | MarketExclusionsInput | ID;

/**
 * @description
 * This event is fired whenever a {@link Market} is added, updated or deleted through the
 * {@link MarketService}.
 *
 * @docsCategory events
 * @docsPage Event Types
 * @since 4.0.0
 */
export class MarketEvent extends VendureEntityEvent<Market, MarketInputTypes> {
    constructor(
        ctx: RequestContext,
        entity: Market,
        type: 'created' | 'updated' | 'deleted',
        input?: MarketInputTypes,
    ) {
        super(entity, type, ctx, input);
    }
}
