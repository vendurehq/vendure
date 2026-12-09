import { LanguageCode } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import { Column, Entity, Index, PrimaryColumn } from 'typeorm';

import { EntityId } from '../../../entity/entity-id.decorator';

/**
 * @description
 * The text of a ProductVariant in one language, as the {@link DefaultSearchPlugin} searches it. There
 * is one row per variant and language, whatever the number of Stores which list the variant: the
 * Store-specific data, such as prices and on-sale status, is in {@link SearchPrice}. A Product
 * without variants has one row with a `productVariantId` of 0, so that it can be found.
 *
 * The id columns keep `varchar` with UUID ids: the index is rebuilt rather than migrated, and the
 * search strategies aggregate them with MIN and MAX, which PostgreSQL lacks for `uuid`.
 *
 * @docsCategory DefaultSearchPlugin
 * @since 4.0.0
 */
@Entity()
@Index(['productVariantId'])
export class SearchItem {
    constructor(input?: Partial<SearchItem>) {
        if (input) {
            Object.assign(this, input);
        }
    }

    @EntityId({ primary: true, storeUuidAsVarchar: true })
    productId: ID;

    /** 0 for the row of a Product without variants */
    @EntityId({ primary: true, storeUuidAsVarchar: true })
    productVariantId: ID;

    @PrimaryColumn('varchar')
    languageCode: LanguageCode;

    /** The owner Store of the Product, or `null` for a global or Seller-owned Product */
    @Index()
    @EntityId({ nullable: true, storeUuidAsVarchar: true })
    ownerStoreId: ID | null;

    /** The owner Seller of the Product, or `null` for a global or Store-owned Product */
    @Index()
    @EntityId({ nullable: true, storeUuidAsVarchar: true })
    ownerSellerId: ID | null;

    /** The variant and its Product are enabled globally. A Store's own status is on SearchPrice. */
    @Column()
    enabled: boolean;

    @Index({ fulltext: true })
    @Column()
    productName: string;

    @Index({ fulltext: true })
    @Column()
    productVariantName: string;

    @Index({ fulltext: true })
    @Column('text')
    description: string;

    @Column()
    slug: string;

    @Column()
    sku: string;

    @EntityId({ nullable: true, storeUuidAsVarchar: true })
    productAssetId: ID | null;

    /** The owner Store of the Product's featured Asset, so a Store hides another Store's Asset */
    @EntityId({ nullable: true, storeUuidAsVarchar: true })
    productAssetOwnerStoreId: ID | null;

    @EntityId({ nullable: true, storeUuidAsVarchar: true })
    productAssetOwnerSellerId: ID | null;

    @Column()
    productPreview: string;

    @Column('simple-json', { nullable: true })
    productPreviewFocalPoint?: { x: number; y: number } | null;

    @EntityId({ nullable: true, storeUuidAsVarchar: true })
    productVariantAssetId: ID | null;

    @EntityId({ nullable: true, storeUuidAsVarchar: true })
    productVariantAssetOwnerStoreId: ID | null;

    @EntityId({ nullable: true, storeUuidAsVarchar: true })
    productVariantAssetOwnerSellerId: ID | null;

    @Column()
    productVariantPreview: string;

    @Column('simple-json', { nullable: true })
    productVariantPreviewFocalPoint?: { x: number; y: number } | null;

    /**
     * When the row was written. A full reindex deletes the rows of its scope which it did not write,
     * so it needs no empty index while it runs. `precision: 6` stores fractional seconds: MySQL's
     * `DATETIME` otherwise rounds to the second, which could date a row before the reindex began.
     */
    @Column({ precision: 6 })
    indexedAt: Date;
}
