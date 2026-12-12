/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { Args, Query, Resolver } from '@nestjs/graphql';
import {
    Asset,
    Ctx,
    DeepPartial,
    EntityHydrator,
    ID,
    LanguageCode,
    OrderService,
    PluginCommonModule,
    Product,
    ProductService,
    ProductVariantService,
    RequestContext,
    TransactionalConnection,
    VendureEntity,
    VendurePlugin,
} from '@vendure/core';
import gql from 'graphql-tag';
import { Entity, ManyToOne, OneToMany } from 'typeorm';

@Resolver()
export class TestAdminPluginResolver {
    constructor(
        private connection: TransactionalConnection,
        private orderService: OrderService,
        private productVariantService: ProductVariantService,
        private productService: ProductService,
        private entityHydrator: EntityHydrator,
    ) {}

    @Query()
    async hydrateProduct(@Ctx() ctx: RequestContext, @Args() args: { id: ID }) {
        const product = await this.connection.getRepository(ctx, Product).findOne({
            where: { id: args.id },
            relations: { facetValues: true },
        });
        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
        await this.entityHydrator.hydrate(ctx, product!, {
            relations: [
                'variants.options',
                'variants.product',
                'assets.product',
                'assets.asset',
                'facetValues.facet',
                'featuredAsset',
                'variants.stockMovements',
            ],
            applyProductVariantPrices: true,
        });
        return product;
    }

    // Test case for https://github.com/vendurehq/vendure/issues/1153
    @Query()
    async hydrateProductAsset(@Ctx() ctx: RequestContext, @Args() args: { id: ID }) {
        const product = await this.connection.getRepository(ctx, Product).findOne({ where: { id: args.id } });
        // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
        await this.entityHydrator.hydrate(ctx, product!, {
            relations: ['assets'],
        });
        return product;
    }

    // Test case for https://github.com/vendurehq/vendure/issues/1161
    @Query()
    async hydrateProductVariant(@Ctx() ctx: RequestContext, @Args() args: { id: ID }) {
        const [variant] = await this.productVariantService.findByIds(ctx, [args.id]);
        await this.entityHydrator.hydrate(ctx, variant, {
            relations: ['product.facetValues.facet'],
        });
        return variant;
    }

    // Test case for https://github.com/vendurehq/vendure/issues/1324
    @Query()
    async hydrateProductWithNoFacets(@Ctx() ctx: RequestContext) {
        const product = await this.productService.create(ctx, {
            enabled: true,
            translations: [
                {
                    languageCode: LanguageCode.en,
                    name: 'test',
                    slug: 'test',
                    description: 'test',
                },
            ],
        });
        await this.entityHydrator.hydrate(ctx, product, {
            relations: ['facetValues', 'facetValues.facet'],
        });
        return product;
    }

    // Test case for https://github.com/vendurehq/vendure/issues/1172
    @Query()
    async hydrateOrder(@Ctx() ctx: RequestContext, @Args() args: { id: ID }) {
        const order = await this.orderService.findOne(ctx, args.id);
        await this.entityHydrator.hydrate(ctx, order!, {
            relations: ['payments'],
        });
        return order;
    }

    // Test case for https://github.com/vendurehq/vendure/issues/1229
    @Query()
    async hydrateOrderReturnQuantities(@Ctx() ctx: RequestContext, @Args() args: { id: ID }) {
        const order = await this.orderService.findOne(ctx, args.id);
        await this.entityHydrator.hydrate(ctx, order!, {
            relations: [
                'lines',
                'lines.productVariant',
                'lines.productVariant.product',
                'lines.productVariant.product.assets',
            ],
        });
        return order?.lines.map(line => line.quantity);
    }

    // Test case for https://github.com/vendurehq/vendure/issues/1284
    @Query()
    async hydrateProductWithCustomFieldRelation(@Ctx() ctx: RequestContext, @Args() args: { id: ID }) {
        const product = await this.connection.getRepository(ctx, Product).findOne({ where: { id: args.id } });
        await this.entityHydrator.hydrate(ctx, product!, {
            relations: ['customFields.thumb'],
        });
        return product;
    }

    @Query()
    async hydrateProductWithNestedRelation(@Ctx() ctx: RequestContext, @Args() args: { id: ID }) {
        const product = await this.connection.getRepository(ctx, Product).findOne({ where: { id: args.id } });
        await this.entityHydrator.hydrate(ctx, product!, {
            relations: [
                'customFields.thumb',
                'customFields.additionalConfig',
                'customFields.additionalConfig.backgroundImage',
            ],
        });
        return product;
    }

    @Query()
    async hydrateProductWithVeryLongPropertyName(@Ctx() ctx: RequestContext, @Args() args: { id: ID }) {
        const product = await this.connection.getRepository(ctx, Product).findOne({ where: { id: args.id } });
        await this.entityHydrator.hydrate(ctx, product!, {
            relations: ['customFields.additionalConfig.treeEntity'],
        });

        // Make sure we start on a tree entity to make use of tree-relations-qb-joiner.ts
        await Promise.all(
            ((product!.customFields as any).additionalConfig.treeEntity as TreeEntity[]).map(treeEntity =>
                this.entityHydrator.hydrate(ctx, treeEntity, {
                    relations: [
                        'childrenPropertyWithAVeryLongNameThatExceedsPostgresLimitsEasilyByItself',
                        'childrenPropertyWithAVeryLongNameThatExceedsPostgresLimitsEasilyByItself',
                        'childrenPropertyWithAVeryLongNameThatExceedsPostgresLimitsEasilyByItself.image1',
                        'childrenPropertyWithAVeryLongNameThatExceedsPostgresLimitsEasilyByItself.image2',
                    ],
                }),
            ),
        );

        return product;
    }

    // Test case for https://github.com/vendurehq/vendure/pull/5030
    @Query()
    async hydrateProductWithLongCustomFieldName(@Ctx() ctx: RequestContext, @Args() args: { id: ID }) {
        const product = await this.connection.getRepository(ctx, Product).findOne({ where: { id: args.id } });
        await this.entityHydrator.hydrate(ctx, product!, {
            relations: [
                'customFields.additionalConfig',
                'customFields.additionalConfigWithAVeryLongPropertyName.backgroundImage',
            ],
        });
        return product;
    }
}

@Entity()
export class AdditionalConfig extends VendureEntity {
    constructor(input?: DeepPartial<AdditionalConfig>) {
        super(input);
    }

    @ManyToOne(() => Asset, { onDelete: 'SET NULL', nullable: true })
    backgroundImage: Asset;

    @OneToMany(() => TreeEntity, entity => entity.additionalConfig)
    treeEntity: TreeEntity[];
}

@Entity()
export class TreeEntity extends VendureEntity {
    constructor(input?: DeepPartial<TreeEntity>) {
        super(input);
    }

    @ManyToOne(() => AdditionalConfig, e => e.treeEntity, { nullable: true })
    additionalConfig: AdditionalConfig;

    @OneToMany(() => TreeEntity, entity => entity.parent)
    childrenPropertyWithAVeryLongNameThatExceedsPostgresLimitsEasilyByItself: TreeEntity[];

    @ManyToOne(
        () => TreeEntity,
        entity => entity.childrenPropertyWithAVeryLongNameThatExceedsPostgresLimitsEasilyByItself,
        {
            nullable: true,
        },
    )
    parent: TreeEntity;

    @ManyToOne(() => Asset)
    image1: Asset;

    @ManyToOne(() => Asset)
    image2: Asset;
}

@VendurePlugin({
    imports: [PluginCommonModule],
    entities: [AdditionalConfig, TreeEntity],
    adminApiExtensions: {
        resolvers: [TestAdminPluginResolver],
        schema: gql`
            extend type Query {
                hydrateProduct(id: ID!): JSON
                hydrateProductWithNoFacets: JSON
                hydrateProductAsset(id: ID!): JSON
                hydrateProductVariant(id: ID!): JSON
                hydrateOrder(id: ID!): JSON
                hydrateOrderReturnQuantities(id: ID!): JSON
                hydrateProductWithCustomFieldRelation(id: ID!): JSON
                hydrateProductWithNestedRelation(id: ID!): JSON
                hydrateProductWithVeryLongPropertyName(id: ID!): JSON
                hydrateProductWithLongCustomFieldName(id: ID!): JSON
            }
        `,
    },
    configuration: config => {
        config.customFields.Product.push({ name: 'thumb', type: 'relation', entity: Asset, nullable: true });
        config.customFields.Product.push({
            name: 'additionalConfig',
            type: 'relation',
            entity: AdditionalConfig,
            graphQLType: 'JSON',
            nullable: true,
        });
        // The name is chosen so that the grouping key used by TypeORM's query relation load
        // strategy, `AdditionalConfig_customFields_additionalConfigWithAVeryLongPropertyName_id`
        // (74 chars), exceeds the 63-char postgres/mysql alias limit. See
        // typeorm-relation-id-loader-fix.ts and https://github.com/vendurehq/vendure/pull/5030
        config.customFields.Product.push({
            name: 'additionalConfigWithAVeryLongPropertyName',
            type: 'relation',
            entity: AdditionalConfig,
            graphQLType: 'JSON',
            nullable: true,
        });
        return config;
    },
})
export class HydrationTestPlugin {}
