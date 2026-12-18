import { ID } from '@vendure/common/lib/shared-types';
import { Entity, Index } from 'typeorm';

import { EntityId } from '../../../entity/entity-id.decorator';

/**
 * @description
 * A Collection which contains an indexed ProductVariant, one row per (variant, Collection). The
 * membership is global, so a Store's search reads the Collections the Store lists from it. A
 * Collection slug is unique per Store, so the search resolves a slug to an id before the query.
 *
 * @docsCategory DefaultSearchPlugin
 * @since 4.0.0
 */
@Entity()
@Index(['collectionId'])
@Index(['productVariantId'])
export class SearchItemCollection {
    constructor(input?: Partial<SearchItemCollection>) {
        if (input) {
            Object.assign(this, input);
        }
    }

    @EntityId({ primary: true, storeUuidAsVarchar: true })
    productId: ID;

    @EntityId({ primary: true, storeUuidAsVarchar: true })
    productVariantId: ID;

    @EntityId({ primary: true, storeUuidAsVarchar: true })
    collectionId: ID;
}
