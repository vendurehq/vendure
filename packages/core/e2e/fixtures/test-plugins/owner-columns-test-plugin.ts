import {
    DeepPartial,
    EntityId,
    ID,
    Owned,
    OwnerColumns,
    PluginCommonModule,
    ScopeKeyColumn,
    Seller,
    Store,
    VendureEntity,
    VendurePlugin,
} from '@vendure/core';
import { Column, Entity, Index } from 'typeorm';

/**
 * An owned entity whose code is unique per owner: the unique index uses a scope key over the two
 * nullable owner columns.
 */
@OwnerColumns()
@Index(['code', 'ownerScopeKey'], { unique: true })
@Entity()
export class TestOwnedThing extends VendureEntity implements Owned {
    constructor(input?: DeepPartial<TestOwnedThing>) {
        super(input);
    }

    ownerStoreId: ID | null;
    ownerStore?: Store | null;
    ownerSellerId: ID | null;
    ownerSeller?: Seller | null;

    @Column() code: string;

    @ScopeKeyColumn(['ownerStoreId', 'ownerSellerId'])
    readonly ownerScopeKey: string;
}

/**
 * Shaped like a Listing: unique on (item, Store, Seller), where the Seller is optional.
 */
@Index(['itemCode', 'storeId', 'sellerScopeKey'], { unique: true })
@Entity()
export class TestListingThing extends VendureEntity {
    constructor(input?: DeepPartial<TestListingThing>) {
        super(input);
    }

    @Column() itemCode: string;

    @EntityId() storeId: ID;

    @EntityId({ nullable: true }) sellerId: ID | null;

    @ScopeKeyColumn(['sellerId'])
    readonly sellerScopeKey: string;
}

@VendurePlugin({
    imports: [PluginCommonModule],
    entities: [TestOwnedThing, TestListingThing],
})
export class TestOwnerColumnsPlugin {}
