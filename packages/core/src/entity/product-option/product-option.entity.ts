import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { Column, Entity, Index, JoinTable, ManyToMany, ManyToOne, OneToMany } from 'typeorm';

import type { RequestContext } from '../../api/common/request-context';
import { SoftDeletable } from '../../common/types/common-types';
import { LocaleString, Translatable, Translation } from '../../common/types/locale-types';
import { HasCustomFields } from '../../config/custom-field/custom-field-types';
import { VendureEntity } from '../base/base.entity';
import { CustomProductOptionFields } from '../custom-entity-fields';
import { EntityId } from '../entity-id.decorator';
import { OwnedVia } from '../owner/owned-via.decorator';
import { ProductOptionGroup } from '../product-option-group/product-option-group.entity';
import { ProductVariant } from '../product-variant/product-variant.entity';
import { StoreCustomFieldsOptions, readStoreCustomFields } from '../store-assignment/store-custom-fields';

import { ProductOptionTranslation } from './product-option-translation.entity';

/**
 * @description
 * A ProductOption is used to differentiate {@link ProductVariant}s from one another.
 *
 * @docsCategory entities
 */
@OwnedVia(() => ProductOptionGroup, 'group')
@Entity()
export class ProductOption extends VendureEntity implements Translatable, HasCustomFields, SoftDeletable {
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

    @Column(type => CustomProductOptionFields)
    customFields: CustomProductOptionFields;

    /**
     * @description
     * Returns the values of the ProductOption's Store-scoped custom fields in a Store, or `undefined` if
     * it is not assigned to that Store. A ProductOption loaded with a RequestContext already has the
     * values of its Store on `customFields`: see {@link StoreCustomFieldService.getStoreCustomFields}
     * for when to use this method, and its options.
     *
     * @since 4.0.0
     */
    getStoreCustomFields(
        ctx: RequestContext,
        options?: StoreCustomFieldsOptions<CustomProductOptionFields>,
    ): Promise<Partial<CustomProductOptionFields> | undefined> {
        return readStoreCustomFields(ctx, ProductOption, this, options);
    }
}
