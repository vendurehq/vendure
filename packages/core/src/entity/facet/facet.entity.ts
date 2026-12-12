import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { Column, Entity, Index, JoinTable, ManyToMany, OneToMany } from 'typeorm';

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
import { CustomFacetFields } from '../custom-entity-fields';
import { FacetValue } from '../facet-value/facet-value.entity';
import { OwnerColumns } from '../owner/owner-columns.decorator';
import { ScopeKeyColumn } from '../owner/scope-key-column.decorator';
import { Seller } from '../seller/seller.entity';
import { Store } from '../store/store.entity';

import { FacetTranslation } from './facet-translation.entity';

/**
 * @description
 * A Facet is a class of properties which can be applied to a {@link Product} or {@link ProductVariant}.
 * They are used to enable [faceted search](https://en.wikipedia.org/wiki/Faceted_search) whereby products
 * can be filtered along a number of dimensions (facets).
 *
 * For example, there could be a Facet named "Brand" which has a number of {@link FacetValue}s representing
 * the various brands of product, e.g. "Apple", "Samsung", "Dell", "HP" etc.
 *
 * @docsCategory entities
 */
@OwnerColumns()
@Index(['code', 'ownerScopeKey'], { unique: true })
@Entity()
export class Facet extends VendureEntity implements Translatable, HasCustomFields, ChannelAware, Owned {
    constructor(input?: DeepPartial<Facet>) {
        super(input);
    }

    ownerStoreId: ID | null;
    ownerStore?: Store | null;
    ownerSellerId: ID | null;
    ownerSeller?: Seller | null;

    name: LocaleString;

    @Column({ default: false })
    isPrivate: boolean;

    @Column()
    code: string;

    /**
     * @description
     * The owner of the Facet as one key, so that the code is unique per owner: globally, and
     * within each Store.
     *
     * @since 4.0.0
     */
    @ScopeKeyColumn(['ownerStoreId', 'ownerSellerId'])
    readonly ownerScopeKey: string;

    @OneToMany(type => FacetTranslation, translation => translation.base, { eager: true })
    translations: Array<Translation<Facet>>;

    @OneToMany(type => FacetValue, value => value.facet)
    values: FacetValue[];

    @Column(type => CustomFacetFields)
    customFields: CustomFacetFields;

    /**
     * @description
     * Returns the values of the Facet's Store-scoped custom fields in a Channel, or `undefined` if
     * it is not assigned to that Channel. A Facet loaded with a RequestContext already has the
     * values of its Channel on `customFields`: see {@link ChannelAssignmentService.getChannelCustomFields}
     * for when to use this method, and its options.
     *
     * @since 4.0.0
     */
    getChannelCustomFields(
        ctx: RequestContext,
        options?: ChannelCustomFieldsOptions<CustomFacetFields>,
    ): Promise<Partial<CustomFacetFields> | undefined> {
        return readChannelCustomFields(ctx, Facet, this, options);
    }

    @ManyToMany(type => Channel, channel => channel.facets)
    // The rows of FacetStore, which hold the Store-scoped custom field values: each Store has the id
    // of the Channel it mirrors. They do not say where the Facet can be read.
    @JoinTable({
        name: 'facet_store',
        joinColumn: { name: 'facetId' },
        inverseJoinColumn: { name: 'storeId' },
        synchronize: false,
    })
    channels: Channel[];
}
