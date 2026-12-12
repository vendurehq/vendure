import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { Column, Entity, Index, JoinTable, ManyToMany, ManyToOne, OneToMany } from 'typeorm';

import type { RequestContext } from '../../api/common/request-context';
import { ChannelAware, SoftDeletable } from '../../common/types/common-types';
import { LocaleString, Translatable, Translation } from '../../common/types/locale-types';
import { HasCustomFields } from '../../config/custom-field/custom-field-types';
import { VendureEntity } from '../base/base.entity';
import {
    ChannelCustomFieldsOptions,
    readChannelCustomFields,
} from '../channel-assignment/channel-custom-fields';
import { Channel } from '../channel/channel.entity';
import { CustomProductOptionFields } from '../custom-entity-fields';
import { EntityId } from '../entity-id.decorator';
import { ProductOptionGroup } from '../product-option-group/product-option-group.entity';
import { ProductVariant } from '../product-variant/product-variant.entity';

import { ProductOptionTranslation } from './product-option-translation.entity';

/**
 * @description
 * A ProductOption is used to differentiate {@link ProductVariant}s from one another.
 *
 * @docsCategory entities
 */
@Entity()
export class ProductOption
    extends VendureEntity
    implements Translatable, HasCustomFields, SoftDeletable, ChannelAware
{
    constructor(input?: DeepPartial<ProductOption>) {
        super(input);
    }
    @Column({ type: Date, nullable: true })
    deletedAt: Date | null;

    name: LocaleString;

    @Column() code: string;

    @OneToMany(type => ProductOptionTranslation, translation => translation.base, { eager: true })
    translations: Array<Translation<ProductOption>>;

    @Index()
    @ManyToOne(type => ProductOptionGroup, group => group.options)
    group: ProductOptionGroup;

    @EntityId()
    groupId: ID;

    // Declared explicitly: TypeORM 1.1.1+ defaults an undeclared inverse junction FK rule to CASCADE (#5594).
    @ManyToMany(type => ProductVariant, variant => variant.options, {
        onDelete: 'NO ACTION',
        onUpdate: 'NO ACTION',
    })
    productVariants: ProductVariant[];

    @ManyToMany(type => Channel, channel => channel.productOptions)
    // The rows of ProductOptionStore, which hold the Store-scoped custom field values: each Store has the id
    // of the Channel it mirrors. They do not say where the ProductOption can be read.
    @JoinTable({
        name: 'product_option_store',
        joinColumn: { name: 'productOptionId' },
        inverseJoinColumn: { name: 'storeId' },
        synchronize: false,
    })
    channels: Channel[];

    @Column(type => CustomProductOptionFields)
    customFields: CustomProductOptionFields;

    /**
     * @description
     * Returns the values of the ProductOption's Store-scoped custom fields in a Channel, or `undefined` if
     * it is not assigned to that Channel. A ProductOption loaded with a RequestContext already has the
     * values of its Channel on `customFields`: see {@link ChannelAssignmentService.getChannelCustomFields}
     * for when to use this method, and its options.
     *
     * @since 4.0.0
     */
    getChannelCustomFields(
        ctx: RequestContext,
        options?: ChannelCustomFieldsOptions<CustomProductOptionFields>,
    ): Promise<Partial<CustomProductOptionFields> | undefined> {
        return readChannelCustomFields(ctx, ProductOption, this, options);
    }
}
