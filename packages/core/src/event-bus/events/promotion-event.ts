import { CreatePromotionInput, UpdatePromotionInput } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { Promotion } from '../../entity';
import { VendureEntityEvent } from '../vendure-entity-event';

type PromotionInputTypes = CreatePromotionInput | UpdatePromotionInput | ID;

/**
 * @description
 * This event is fired whenever a {@link Promotion} is added, updated
 * or deleted. When an update changes the owner, `previousOwner` holds the owner it had.
 *
 * @docsCategory events
 * @docsPage Event Types
 */
export class PromotionEvent extends VendureEntityEvent<Promotion, PromotionInputTypes> {
    constructor(
        ctx: RequestContext,
        entity: Promotion,
        type: 'created' | 'updated' | 'deleted',
        input?: PromotionInputTypes,
        /** The owner before an update which changed it. Since 4.0.0 */
        public readonly previousOwner?: { ownerStoreId: ID | null; ownerSellerId: ID | null },
    ) {
        super(entity, type, ctx, input);
    }
}
