import { Args, Mutation, Resolver } from '@nestjs/graphql';
import { Permission } from '@vendure/common/lib/generated-types';
import {
    Allow,
    Buyer,
    BuyerTargetKey,
    BuyerTargetService,
    BuyerVisibilityResult,
    BuyerVisibilityService,
    BuyerVisibilityStrategy,
    Ctx,
    DeepPartial,
    EntityId,
    ID,
    Injector,
    PluginCommonModule,
    PUBLIC_BUYER_TARGET_TYPE,
    RequestContext,
    Transaction,
    TransactionalConnection,
    VendureEntity,
    VendurePlugin,
} from '@vendure/core';
import gql from 'graphql-tag';
import { Column, Entity, In, Index } from 'typeorm';

/**
 * A buyer catalog of a Store, in the shape of a B2B catalogs plugin: it targets buyers with the
 * keys of the BuyerTargetService, the public target included, and lists the variants a buyer in it
 * may see. A buyer sees the union of their catalogs. A buyer with none sees the public catalogs,
 * and everything when the Store has no public catalog.
 */
@Entity()
export class TestBuyerCatalog extends VendureEntity {
    constructor(input?: DeepPartial<TestBuyerCatalog>) {
        super(input);
    }

    @EntityId() storeId: ID;

    @Column() name: string;

    @Column('simple-json') targets: BuyerTargetKey[];

    @Column({ default: 1 }) version: number;
}

/**
 * The membership table of the strategy: one row for each catalog and variant.
 */
@Entity()
@Index(['catalogKey', 'productVariantId'])
export class TestBuyerCatalogVariant extends VendureEntity {
    constructor(input?: DeepPartial<TestBuyerCatalogVariant>) {
        super(input);
    }

    @Column() catalogKey: string;

    @Index()
    @EntityId()
    productVariantId: ID;
}

export class TestBuyerCatalogVisibilityStrategy implements BuyerVisibilityStrategy {
    readonly code = 'test-buyer-catalogs';
    private connection: TransactionalConnection;
    private buyerTargetService: BuyerTargetService;

    init(injector: Injector) {
        this.connection = injector.get(TransactionalConnection);
        this.buyerTargetService = injector.get(BuyerTargetService);
    }

    async getVisibility(
        ctx: RequestContext,
        input: Parameters<BuyerVisibilityStrategy['getVisibility']>[1],
    ): Promise<BuyerVisibilityResult> {
        const storeId = ctx.store?.id;
        if (storeId == null) {
            return { unrestricted: true };
        }
        const catalogs = await this.connection
            .getRepository(ctx, TestBuyerCatalog)
            .find({ where: { storeId } });
        const buyerKeys = new Set(
            (await this.buyerTargetService.getTargetKeys(ctx, input.buyer))
                .filter(key => key.type !== PUBLIC_BUYER_TARGET_TYPE)
                .map(key => `${key.type}:${key.targetId}`),
        );
        const own = catalogs.filter(c => c.targets.some(t => buyerKeys.has(`${t.type}:${t.targetId}`)));
        const publicCatalogs = catalogs.filter(c => c.targets.some(t => t.type === PUBLIC_BUYER_TARGET_TYPE));
        const visible = own.length ? own : publicCatalogs;
        if (!visible.length) {
            return { unrestricted: true };
        }
        return {
            unrestricted: false,
            keys: visible.map(c => ({ key: String(c.id), version: String(c.version) })),
        };
    }

    getMembership() {
        return {
            entity: TestBuyerCatalogVariant,
            keyColumn: 'catalogKey',
            variantIdColumn: 'productVariantId',
        };
    }

    async explain(ctx: RequestContext, input: { buyer: Buyer; keys: string[] }) {
        const company = await input.buyer.getCompany();
        const catalogs = input.keys.length
            ? await this.connection
                  .getRepository(ctx, TestBuyerCatalog)
                  .find({ where: { id: In(input.keys) } })
            : [];
        const names = catalogs
            .map(c => c.name)
            .sort()
            .join(', ');
        return `Not in the buyer catalogs: ${names}${company ? ` (Company ${company.id})` : ''}`;
    }
}

/**
 * A second strategy, which restricts nobody, on the same membership table. The e2e uses its code to
 * build conditions with two strategies.
 */
export class TestSecondVisibilityStrategy implements BuyerVisibilityStrategy {
    readonly code = 'test-second';

    getVisibility(): BuyerVisibilityResult {
        return { unrestricted: true };
    }

    getMembership() {
        return {
            entity: TestBuyerCatalogVariant,
            keyColumn: 'catalogKey',
            variantIdColumn: 'productVariantId',
        };
    }
}

@Resolver()
export class TestBuyerCatalogResolver {
    constructor(
        private connection: TransactionalConnection,
        private buyerVisibilityService: BuyerVisibilityService,
    ) {}

    /**
     * Creates or replaces a catalog of the active Store, and bumps its version.
     */
    @Transaction()
    @Mutation()
    @Allow(Permission.SuperAdmin)
    async setTestBuyerCatalog(
        @Ctx() ctx: RequestContext,
        @Args()
        args: {
            input: { id?: ID; name: string; targets: BuyerTargetKey[]; productVariantIds: ID[] };
        },
    ) {
        const { id, name, targets, productVariantIds } = args.input;
        const repo = this.connection.getRepository(ctx, TestBuyerCatalog);
        const existing = id != null ? await repo.findOne({ where: { id } }) : undefined;
        const catalog = await repo.save(
            new TestBuyerCatalog({
                ...(existing ?? {}),
                storeId: ctx.storeId,
                name,
                targets: targets.map(t => ({ type: t.type, targetId: t.targetId ?? '' })),
                version: (existing?.version ?? 0) + 1,
            }),
        );
        const members = this.connection.getRepository(ctx, TestBuyerCatalogVariant);
        await members.delete({ catalogKey: String(catalog.id) });
        await members.save(
            productVariantIds.map(
                productVariantId =>
                    new TestBuyerCatalogVariant({ catalogKey: String(catalog.id), productVariantId }),
            ),
        );
        await this.buyerVisibilityService.invalidate(ctx, { storeId: ctx.storeId });
        return catalog;
    }

    @Transaction()
    @Mutation()
    @Allow(Permission.SuperAdmin)
    async deleteTestBuyerCatalog(@Ctx() ctx: RequestContext, @Args() args: { id: ID }) {
        await this.connection
            .getRepository(ctx, TestBuyerCatalogVariant)
            .delete({ catalogKey: String(args.id) });
        await this.connection.getRepository(ctx, TestBuyerCatalog).delete({ id: args.id });
        await this.buyerVisibilityService.invalidate(ctx, { storeId: ctx.storeId });
        return true;
    }
}

@VendurePlugin({
    imports: [PluginCommonModule],
    entities: [TestBuyerCatalog, TestBuyerCatalogVariant],
    adminApiExtensions: {
        schema: gql`
            type TestBuyerCatalog implements Node {
                id: ID!
                name: String!
                version: Int!
            }
            input TestBuyerTargetInput {
                type: String!
                targetId: String
            }
            input SetTestBuyerCatalogInput {
                id: ID
                name: String!
                targets: [TestBuyerTargetInput!]!
                productVariantIds: [ID!]!
            }
            extend type Mutation {
                setTestBuyerCatalog(input: SetTestBuyerCatalogInput!): TestBuyerCatalog!
                deleteTestBuyerCatalog(id: ID!): Boolean!
            }
        `,
        resolvers: [TestBuyerCatalogResolver],
    },
    // A SKU filter on Shop products, as a plugin can add, to test that it matches only visible variants
    shopApiExtensions: {
        schema: gql`
            input ProductFilterParameter {
                sku: StringOperators
            }
        `,
    },
    configuration: config => {
        config.catalogOptions.buyerVisibilityStrategies = [
            ...(config.catalogOptions.buyerVisibilityStrategies ?? []),
            new TestBuyerCatalogVisibilityStrategy(),
            new TestSecondVisibilityStrategy(),
        ];
        return config;
    },
})
export class TestBuyerVisibilityPlugin {}
