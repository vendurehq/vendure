import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { Column, Entity, Index, JoinTable, ManyToMany, ManyToOne, OneToMany } from 'typeorm';

import type { RequestContext } from '../../api/common/request-context';
import { ChannelAware, Owned } from '../../common/types/common-types';
import { LocaleString, Translatable, Translation } from '../../common/types/locale-types';
import { HasCustomFields } from '../../config/custom-field/custom-field-types';
import { VendureEntity } from '../base/base.entity';
import {
    ChannelCustomFieldsOptions,
    readChannelCustomFields,
} from '../channel-assignment/channel-custom-fields';
import { Channel } from '../channel/channel.entity';
import { CustomFacetValueFields } from '../custom-entity-fields';
import { EntityId } from '../entity-id.decorator';
import { Facet } from '../facet/facet.entity';
import { OwnerColumns } from '../owner/owner-columns.decorator';
import { ProductVariant } from '../product-variant/product-variant.entity';
import { Product } from '../product/product.entity';
import { Seller } from '../seller/seller.entity';
import { Store } from '../store/store.entity';

import { FacetValueTranslation } from './facet-value-translation.entity';

/**
 * @description
 * A particular value of a {@link Facet}.
 *
 * @docsCategory entities
 */
@OwnerColumns()
@Entity()
export class FacetValue extends VendureEntity implements Translatable, HasCustomFields, ChannelAware, Owned {
    constructor(input?: DeepPartial<FacetValue>) {
        super(input);
    }

    ownerStoreId: ID | null;
    ownerStore?: Store | null;
    ownerSellerId: ID | null;
    ownerSeller?: Seller | null;
    name: LocaleString;

    @Column() code: string;

    @OneToMany(type => FacetValueTranslation, translation => translation.base, { eager: true })
    translations: Array<Translation<FacetValue>>;

    @Index()
    @ManyToOne(type => Facet, group => group.values, { onDelete: 'CASCADE' })
    facet: Facet;

    @EntityId()
    facetId: ID;

    @Column(type => CustomFacetValueFields)
    customFields: CustomFacetValueFields;

    /**
     * @description
     * Returns the values of the FacetValue's Store-scoped custom fields in a Channel, or `undefined` if
     * it is not assigned to that Channel. A FacetValue loaded with a RequestContext already has the
     * values of its Channel on `customFields`: see {@link ChannelAssignmentService.getChannelCustomFields}
     * for when to use this method, and its options.
     *
     * @since 4.0.0
     */
    getChannelCustomFields(
        ctx: RequestContext,
        options?: ChannelCustomFieldsOptions<CustomFacetValueFields>,
    ): Promise<Partial<CustomFacetValueFields> | undefined> {
        return readChannelCustomFields(ctx, FacetValue, this, options);
    }

    @ManyToMany(type => Channel, channel => channel.facetValues)
    // The rows of FacetValueStore, which hold the Store-scoped custom field values: each Store has the id
    // of the Channel it mirrors. They do not say where the FacetValue can be read.
    @JoinTable({
        name: 'facet_value_store',
        joinColumn: { name: 'facetValueId' },
        inverseJoinColumn: { name: 'storeId' },
        synchronize: false,
    })
    channels: Channel[];

    // Declared explicitly: TypeORM 1.1.1+ defaults an undeclared inverse junction FK rule to CASCADE (#5594).
    @ManyToMany(() => Product, product => product.facetValues, { onDelete: 'CASCADE', onUpdate: 'NO ACTION' })
    products: Product[];

    @ManyToMany(type => ProductVariant, productVariant => productVariant.facetValues, {
        onDelete: 'NO ACTION',
        onUpdate: 'NO ACTION',
    })
    productVariants: ProductVariant[];
}
