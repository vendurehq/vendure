import { CreatePriceListInput, UpdatePriceListInput } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { PriceList } from '../../entity/price-list/price-list.entity';
import { VendureEntityEvent } from '../vendure-entity-event';

type PriceListInputTypes = CreatePriceListInput | UpdatePriceListInput | ID;

/**
 * @description
 * This event is fired whenever a {@link PriceList} is created, updated or deleted through the
 * PriceListService. It is not fired for the base lists which Vendure creates with a Store.
 *
 * @docsCategory events
 * @docsPage Event Types
 * @since 4.0.0
 */
export class PriceListEvent extends VendureEntityEvent<PriceList, PriceListInputTypes> {
    constructor(
        ctx: RequestContext,
        entity: PriceList,
        type: 'created' | 'updated' | 'deleted',
        input?: PriceListInputTypes,
    ) {
        super(entity, type, ctx, input);
    }
}
