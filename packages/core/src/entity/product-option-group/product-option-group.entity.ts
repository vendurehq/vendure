import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { Column, Entity, JoinTable, ManyToMany, OneToMany } from 'typeorm';

import type { RequestContext } from '../../api/common/request-context';
import { ChannelAware, Owned, SoftDeletable } from '../../common/types/common-types';
import { LocaleString, Translatable, Translation } from '../../common/types/locale-types';
import { HasCustomFields } from '../../config/custom-field/custom-field-types';
import { VendureEntity } from '../base/base.entity';
import {
    ChannelCustomFieldsOptions,
    readChannelCustomFields,
} from '../channel-assignment/channel-custom-fields';
import { Channel } from '../channel/channel.entity';
import { CustomProductOptionGroupFields } from '../custom-entity-fields';
import { OwnerColumns } from '../owner/owner-columns.decorator';
import { ProductOption } from '../product-option/product-option.entity';
import { Product } from '../product/product.entity';
import { Seller } from '../seller/seller.entity';
import { Store } from '../store/store.entity';

import { ProductOptionGroupTranslation } from './product-option-group-translation.entity';

/**
 * @description
 * A grouping of one or more {@link ProductOption}s.
 *
 * @docsCategory entities
 */
@OwnerColumns()
@Entity()
export class ProductOptionGroup
    extends VendureEntity
    implements Translatable, HasCustomFields, SoftDeletable, ChannelAware, Owned
{
    constructor(input?: DeepPartial<ProductOptionGroup>) {
        super(input);
    }

    ownerStoreId: ID | null;
    ownerStore?: Store | null;
    ownerSellerId: ID | null;
    ownerSeller?: Seller | null;

    @Column({ type: Date, nullable: true })
    deletedAt: Date | null;

    name: LocaleString;

    @Column()
    code: string;

    @OneToMany(type => ProductOptionGroupTranslation, translation => translation.base, { eager: true })
    translations: Array<Translation<ProductOptionGroup>>;

    @OneToMany(type => ProductOption, option => option.group)
    options: ProductOption[];

    // Declared explicitly: TypeORM 1.1.1+ defaults an undeclared inverse junction FK rule to CASCADE (#5594).
    @ManyToMany(type => Product, product => product.optionGroups, {
        onDelete: 'NO ACTION',
        onUpdate: 'NO ACTION',
    })
    products: Product[];

    @ManyToMany(type => Channel, channel => channel.productOptionGroups)
    // The rows of ProductOptionGroupStore, which hold the Store-scoped custom field values: each Store has the id
    // of the Channel it mirrors. They do not say where the ProductOptionGroup can be read.
    @JoinTable({
        name: 'product_option_group_store',
        joinColumn: { name: 'productOptionGroupId' },
        inverseJoinColumn: { name: 'storeId' },
        synchronize: false,
    })
    channels: Channel[];

    @Column(type => CustomProductOptionGroupFields)
    customFields: CustomProductOptionGroupFields;

    /**
     * @description
     * Returns the values of the ProductOptionGroup's Store-scoped custom fields in a Channel, or `undefined` if
     * it is not assigned to that Channel. A ProductOptionGroup loaded with a RequestContext already has the
     * values of its Channel on `customFields`: see {@link ChannelAssignmentService.getChannelCustomFields}
     * for when to use this method, and its options.
     *
     * @since 4.0.0
     */
    getChannelCustomFields(
        ctx: RequestContext,
        options?: ChannelCustomFieldsOptions<CustomProductOptionGroupFields>,
    ): Promise<Partial<CustomProductOptionGroupFields> | undefined> {
        return readChannelCustomFields(ctx, ProductOptionGroup, this, options);
    }
}
