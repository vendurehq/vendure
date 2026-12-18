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
import { Check, ChildEntity, Column, Entity, Index, ManyToOne, TableInheritance } from 'typeorm';

/**
 * An owned entity whose code is unique per owner: the unique index uses a scope key over the two
 * nullable owner columns. It has a second check, which Vendure must not add on MySQL and MariaDB.
 */
@OwnerColumns()
@Check("code <> ''")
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
 * Shaped like a Listing: unique on (item, Store, Seller), where the Seller is optional. The Seller
 * is a real relation: a scope key source may only use RESTRICT or NO ACTION, as MySQL requires.
 */
@Index(['itemCode', 'storeId', 'sellerScopeKey'], { unique: true })
@Entity()
export class TestListingThing extends VendureEntity {
    constructor(input?: DeepPartial<TestListingThing>) {
        super(input);
    }

    @Column() itemCode: string;

    @EntityId() storeId: ID;

    @ManyToOne(() => Seller, { nullable: true, onDelete: 'RESTRICT' })
    seller?: Seller | null;

    @EntityId({ nullable: true }) sellerId: ID | null;

    @ScopeKeyColumn(['sellerId'])
    readonly sellerScopeKey: string;
}

/**
 * An owned entity with single-table inheritance: the child shares the parent's table, its owner
 * columns and its owner check.
 */
@OwnerColumns()
@TableInheritance({ column: { type: 'varchar', name: 'kind' } })
@Entity()
export class TestOwnedBase extends VendureEntity implements Owned {
    constructor(input?: DeepPartial<TestOwnedBase>) {
        super(input);
    }

    ownerStoreId: ID | null;
    ownerStore?: Store | null;
    ownerSellerId: ID | null;
    ownerSeller?: Seller | null;

    @Column() name: string;
}

@ChildEntity('child')
export class TestOwnedChild extends TestOwnedBase {
    constructor(input?: DeepPartial<TestOwnedChild>) {
        super(input);
    }

    @Column({ nullable: true }) extra: string;
}

@VendurePlugin({
    imports: [PluginCommonModule],
    entities: [TestOwnedThing, TestListingThing, TestOwnedBase, TestOwnedChild],
})
export class TestOwnerColumnsPlugin {}
