import { Query, Resolver } from '@nestjs/graphql';
import { LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import {
    Asset,
    Ctx,
    DeepPartial,
    EntityDuplicator,
    ID,
    ListQueryBuilder,
    PluginCommonModule,
    RequestContext,
    Store,
    StoreAware,
    StoreRecord,
    StoreRecordColumns,
    TransactionalConnection,
    VendureEntity,
    VendurePlugin,
} from '@vendure/core';
import gql from 'graphql-tag';
import { Column, Entity, JoinTable, ManyToMany, ManyToOne } from 'typeorm';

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

    @ManyToOne(() => Asset, { nullable: true, onDelete: 'SET NULL' })
    featuredAsset: Asset | null;
}

/**
 * A plugin entity which belongs to exactly one Store.
 */
@StoreRecordColumns()
@Entity()
export class TestStoreTicket extends VendureEntity implements StoreRecord {
    constructor(input?: DeepPartial<TestStoreTicket>) {
        super(input);
    }

    storeId: ID;
    store?: Store;

    @Column() name: string;
}

let connection: TransactionalConnection;

/**
 * Copies a TestBrand into the active Store.
 */
export const testBrandDuplicator = new EntityDuplicator({
    code: 'test-brand-duplicator',
    description: [{ languageCode: LanguageCode.en, value: 'Test brand duplicator' }],
    args: {},
    forEntities: ['TestBrand'],
    requiresPermission: [Permission.SuperAdmin],
    init(injector) {
        connection = injector.get(TransactionalConnection);
    },
    duplicate: async ({ ctx, id }) => {
        const original = await connection.getEntityOrThrow(ctx, TestBrand, id);
        return connection
            .getRepository(ctx, TestBrand)
            .save(new TestBrand({ name: `${original.name} (copy)`, stores: [{ id: ctx.storeId }] }));
    },
});

@Resolver()
export class TestBrandResolver {
    constructor(private readonly listQueryBuilder: ListQueryBuilder) {}

    @Query()
    testBrandsInStore(@Ctx() ctx: RequestContext) {
        return this.listQueryBuilder
            .build(TestBrand, { sort: { name: 'ASC' } as any }, { ctx, storeId: ctx.storeId })
            .getMany();
    }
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
            extend type Query {
                testBrandsInStore: [TestBrand!]!
            }
        `,
        resolvers: [TestBrandResolver],
    },
    configuration: config => {
        config.entityOptions.entityDuplicators.push(testBrandDuplicator);
        return config;
    },
})
export class TestStoreAwarePlugin {}
