import { CreateCustomerPoolInput, UpdateCustomerPoolInput } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { CustomerPool } from '../../entity/customer-pool/customer-pool.entity';
import { VendureEntityEvent } from '../vendure-entity-event';

type CustomerPoolInputTypes = CreateCustomerPoolInput | UpdateCustomerPoolInput | ID;

/**
 * @description
 * This event is fired whenever a {@link CustomerPool} is added, updated or deleted.
 *
 * It is not fired for the default pool which Vendure creates itself.
 *
 * @docsCategory events
 * @docsPage Event Types
 * @since 4.0.0
 */
export class CustomerPoolEvent extends VendureEntityEvent<CustomerPool, CustomerPoolInputTypes> {
    constructor(
        ctx: RequestContext,
        entity: CustomerPool,
        type: 'created' | 'updated' | 'deleted',
        input?: CustomerPoolInputTypes,
    ) {
        super(entity, type, ctx, input);
    }
}
