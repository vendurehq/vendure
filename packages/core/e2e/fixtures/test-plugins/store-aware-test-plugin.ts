import {
    DeepPartial,
    ID,
    PluginCommonModule,
    Store,
    StoreAware,
    StoreRecord,
    StoreRecordColumn,
    VendureEntity,
    VendurePlugin,
} from '@vendure/core';
import gql from 'graphql-tag';
import { Column, Entity, JoinTable, ManyToMany } from 'typeorm';

/**
 * A plugin entity which is assigned to any number of Stores.
 */
@Entity()
export class TestBrand extends VendureEntity implements StoreAware {
    constructor(input?: DeepPartial<TestBrand>) {
        super(input);
    }

    @Column() name: string;

    @ManyToMany(() => Store)
    @JoinTable()
    stores: Store[];
}

/**
 * A plugin entity which belongs to exactly one Store.
 */
@StoreRecordColumn()
@Entity()
export class TestStoreTicket extends VendureEntity implements StoreRecord {
    constructor(input?: DeepPartial<TestStoreTicket>) {
        super(input);
    }

    storeId: ID;
    store?: Store;

    @Column() name: string;
}

@VendurePlugin({
    imports: [PluginCommonModule],
    entities: [TestBrand, TestStoreTicket],
    adminApiExtensions: {
        schema: gql`
            type TestBrand implements Node {
                id: ID!
                name: String!
            }
        `,
    },
})
export class TestStoreAwarePlugin {}
