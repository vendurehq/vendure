import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { Column, Entity, ManyToMany, OneToMany } from 'typeorm';

import { PoolScoped } from '../../common/types/common-types';
import { HasCustomFields } from '../../config/custom-field/custom-field-types';
import { VendureEntity } from '../base/base.entity';
import { CustomCustomerGroupFields } from '../custom-entity-fields';
import type { CustomerPool } from '../customer-pool/customer-pool.entity';
import { Customer } from '../customer/customer.entity';
import { PoolScopedColumns } from '../pool/pool-scoped-columns.decorator';
import { TaxRate } from '../tax-rate/tax-rate.entity';

/**
 * @description
 * A grouping of {@link Customer}s which enables features such as group-based promotions
 * or tax rules.
 *
 * A CustomerGroup belongs to one {@link CustomerPool}, and holds only Customers of that pool.
 *
 * @docsCategory entities
 */
@PoolScopedColumns()
@Entity()
export class CustomerGroup extends VendureEntity implements PoolScoped, HasCustomFields {
    constructor(input?: DeepPartial<CustomerGroup>) {
        super(input);
    }

    @Column() name: string;

    /**
     * @description
     * The id of the {@link CustomerPool} this group belongs to.
     *
     * @since 4.0.0
     */
    poolId: ID;

    /**
     * @since 4.0.0
     */
    pool?: CustomerPool;

    // Declared explicitly: TypeORM 1.1.1+ defaults an undeclared inverse junction FK rule to CASCADE (#5594).
    @ManyToMany(type => Customer, customer => customer.groups, {
        onDelete: 'NO ACTION',
        onUpdate: 'NO ACTION',
    })
    customers: Customer[];

    @Column(type => CustomCustomerGroupFields)
    customFields: CustomCustomerGroupFields;

    @OneToMany(type => TaxRate, taxRate => taxRate.customerGroup)
    taxRates: TaxRate[];
}
