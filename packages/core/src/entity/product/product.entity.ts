import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { Column, Entity, Index, JoinTable, ManyToMany, ManyToOne, OneToMany } from 'typeorm';

import type { RequestContext } from '../../api/common/request-context';
import { Owned, SoftDeletable } from '../../common/types/common-types';
import { LocaleString, Translatable, Translation } from '../../common/types/locale-types';
import { HasCustomFields } from '../../config/custom-field/custom-field-types';
import { Asset } from '../asset/asset.entity';
import { VendureEntity } from '../base/base.entity';
import { CustomProductFields } from '../custom-entity-fields';
import { EntityId } from '../entity-id.decorator';
import { FacetValue } from '../facet-value/facet-value.entity';
import { OwnedColumns } from '../owner/owned-columns.decorator';
import { ProductOptionGroup } from '../product-option-group/product-option-group.entity';
import { ProductVariant } from '../product-variant/product-variant.entity';
import { Seller } from '../seller/seller.entity';
import { StoreCustomFieldsOptions, readStoreCustomFields } from '../store-assignment/store-custom-fields';
import { Store } from '../store/store.entity';

import { ProductAsset } from './product-asset.entity';
import { ProductTranslation } from './product-translation.entity';

/**
 * @description
 * A Product contains one or more {@link ProductVariant}s and serves as a container for those variants,
 * providing an overall name, description etc.
 *
 * @docsCategory entities
 */
@OwnedColumns()
@Entity()
export class Product extends VendureEntity implements Translatable, HasCustomFields, SoftDeletable, Owned {
    constructor(input?: DeepPartial<Product>) {
        super(input);
    }

    ownerStoreId: ID | null;
    ownerStore?: Store | null;
    ownerSellerId: ID | null;
    ownerSeller?: Seller | null;

    @Column({ type: Date, nullable: true })
    deletedAt: Date | null;

    name: LocaleString;

    slug: LocaleString;

    description: LocaleString;

    @Column({ default: true })
    enabled: boolean;

    @Index()
    @ManyToOne(type => Asset, asset => asset.featuredInProducts, { onDelete: 'SET NULL' })
    featuredAsset: Asset;

    @EntityId({ nullable: true })
    featuredAssetId: ID;

    @OneToMany(type => ProductAsset, productAsset => productAsset.product)
    assets: ProductAsset[];

    @OneToMany(type => ProductTranslation, translation => translation.base, { eager: true })
    translations: Array<Translation<Product>>;

    @OneToMany(type => ProductVariant, variant => variant.product)
    variants: ProductVariant[];

    @ManyToMany(type => ProductOptionGroup, optionGroup => optionGroup.products)
    @JoinTable()
    optionGroups: ProductOptionGroup[];

    @ManyToMany(type => FacetValue, facetValue => facetValue.products)
    @JoinTable()
    facetValues: FacetValue[];

    @Column(type => CustomProductFields)
    customFields: CustomProductFields;

    /**
     * @description
     * Returns the values of the Product's Store-scoped custom fields in a Store, or `undefined` if
     * it is not assigned to that Store. A Product loaded with a RequestContext already has the
     * values of its Store on `customFields`: see {@link StoreCustomFieldService.getStoreCustomFields}
     * for when to use this method, and its options.
     *
     * @since 4.0.0
     */
    getStoreCustomFields(
        ctx: RequestContext,
        options?: StoreCustomFieldsOptions<CustomProductFields>,
    ): Promise<Partial<CustomProductFields> | undefined> {
        return readStoreCustomFields(ctx, Product, this, options);
    }
}
