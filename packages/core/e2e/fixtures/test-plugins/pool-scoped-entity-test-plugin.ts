import { Query, Resolver } from '@nestjs/graphql';
import {
    Allow,
    Ctx,
    CustomerPool,
    DeepPartial,
    EntityId,
    ID,
    Permission,
    PermissionDefinition,
    PluginCommonModule,
    PoolScoped,
    PoolScopedColumns,
    RequestContext,
    restrictToVisibleInStore,
    Store,
    StoreAssignmentEntity,
    StoreLink,
    TransactionalConnection,
    VendureEntity,
    VendurePlugin,
} from '@vendure/core';
import gql from 'graphql-tag';
import { Column, Entity, Index, JoinColumn, ManyToOne } from 'typeorm';

export const readPoolBuyerAccounts = new PermissionDefinition({ name: 'ReadPoolBuyerAccounts' });

/**
 * A pool-scoped plugin entity.
 */
@PoolScopedColumns()
@Entity()
export class BuyerAccount extends VendureEntity implements PoolScoped {
    constructor(input?: DeepPartial<BuyerAccount>) {
        super(input);
    }

    poolId: ID;

    pool?: CustomerPool;

    @Column() name: string;
}

@Entity()
@StoreAssignmentEntity({ entity: () => BuyerAccount, entityProperty: 'account', storage: 'entity' })
export class BuyerAccountStore extends StoreLink {
    constructor(input?: DeepPartial<BuyerAccountStore>) {
        super(input);
    }

    @Index()
    @JoinColumn()
    @ManyToOne(() => Store, { onDelete: 'CASCADE' })
    store: Store;

    @EntityId({ primary: true })
    storeId: ID;

    @Index()
    @JoinColumn()
    @ManyToOne(() => BuyerAccount, { onDelete: 'CASCADE' })
    account: BuyerAccount;

    @EntityId({ primary: true })
    accountId: ID;
}

@Resolver()
export class BuyerAccountResolver {
    constructor(private connection: TransactionalConnection) {}

    @Query()
    @Allow(Permission.ReadCustomer)
    async buyerAccountNames(@Ctx() ctx: RequestContext): Promise<string[]> {
        const qb = this.connection.getRepository(ctx, BuyerAccount).createQueryBuilder('account');
        restrictToVisibleInStore(ctx, qb, 'account', {
            linkEntity: BuyerAccountStore,
            readPoolPermission: readPoolBuyerAccounts.Permission,
        });
        const accounts = await qb.orderBy('account.name').getMany();
        return accounts.map(account => account.name);
    }
}

@VendurePlugin({
    imports: [PluginCommonModule],
    entities: [BuyerAccount, BuyerAccountStore],
    adminApiExtensions: {
        schema: gql`
            extend type Query {
                buyerAccountNames: [String!]!
            }
        `,
        resolvers: [BuyerAccountResolver],
    },
    configuration: config => {
        config.authOptions.customPermissions.push(readPoolBuyerAccounts);
        return config;
    },
})
export class PoolScopedEntityTestPlugin {}
