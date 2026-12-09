import { CreateStoreInput, UpdateStoreInput } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { Store } from '../../entity/store/store.entity';
import { VendureEntityEvent } from '../vendure-entity-event';

type StoreInputTypes = CreateStoreInput | UpdateStoreInput | ID;

/**
 * @description
 * This event is fired whenever a {@link Store} is added, updated or deleted through the
 * {@link StoreService}.
 *
 * @docsCategory events
 * @docsPage Event Types
 * @since 4.0.0
 */
export class StoreEvent extends VendureEntityEvent<Store, StoreInputTypes> {
    constructor(
        ctx: RequestContext,
        entity: Store,
        type: 'created' | 'updated' | 'deleted',
        input?: StoreInputTypes,
    ) {
        super(entity, type, ctx, input);
    }
}
