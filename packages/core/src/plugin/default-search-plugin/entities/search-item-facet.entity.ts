import { ID } from '@vendure/common/lib/shared-types';
import { Entity, Index } from 'typeorm';

import { EntityId } from '../../../entity/entity-id.decorator';

/**
 * @description
 * A FacetValue of an indexed ProductVariant or of its Product, one row per (variant, FacetValue).
 * The search filters and counts FacetValues through this table.
 *
 * @docsCategory DefaultSearchPlugin
 * @since 4.0.0
 */
@Entity()
@Index(['facetValueId'])
@Index(['productVariantId'])
export class SearchItemFacet {
    constructor(input?: Partial<SearchItemFacet>) {
        if (input) {
            Object.assign(this, input);
        }
    }

    @EntityId({ primary: true, storeUuidAsVarchar: true })
    productId: ID;

    /** 0 for the row of a Product without variants */
    @EntityId({ primary: true, storeUuidAsVarchar: true })
    productVariantId: ID;

    @EntityId({ primary: true, storeUuidAsVarchar: true })
    facetValueId: ID;

    @EntityId({ storeUuidAsVarchar: true })
    facetId: ID;
}
