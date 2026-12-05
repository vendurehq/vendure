// @ts-nocheck -- file relies on queries that are defined at runtime
/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import {
    ActiveOrderService,
    Asset,
    ChannelService,
    EntityHydrator,
    mergeConfig,
    Order,
    OrderLine,
    OrderService,
    Product,
    ProductVariant,
    RequestContext,
    RequestContextService,
    TransactionalConnection,
} from '@vendure/core';
import { createErrorResultGuard, createTestEnvironment, ErrorResultGuard } from '@vendure/testing';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import {
    AdditionalConfig,
    HydrationTestPlugin,
    TreeEntity,
} from './fixtures/test-plugins/hydration-test-plugin';
import { FragmentOf, graphql } from './graphql/graphql-shop';
import { updateChannelDocument } from './graphql/shared-definitions';
import {
    addItemToOrderDocument,
    setShippingMethodDocument,
    updatedOrderFragment,
} from './graphql/shop-definitions';

type UpdatedOrderFragment = FragmentOf<typeof updatedOrderFragment>;

const orderResultGuard: ErrorResultGuard<UpdatedOrderFragment> = createErrorResultGuard(
    input => !!input.lines,
);

describe('Entity hydration', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            plugins: [HydrationTestPlugin],
            customFields: {
                // Allows two OrderLines to reference the same variant (see #4935 test below).
                OrderLine: [{ name: 'customization', type: 'string', nullable: true }],
            },
        }),
    );

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
            customerCount: 2,
        });
        await adminClient.asSuperAdmin();

        const connection = server.app.get(TransactionalConnection).rawConnection;
        const asset = await connection.getRepository(Asset).findOne({ where: {} });
        const additionalConfig = await connection.getRepository(AdditionalConfig).save(
            new AdditionalConfig({
                backgroundImage: asset,
            }),
        );
        const parent = await connection
            .getRepository(TreeEntity)
            .save(new TreeEntity({ additionalConfig, image1: asset, image2: asset }));
        await connection
            .getRepository(TreeEntity)
            .save(new TreeEntity({ parent, image1: asset, image2: asset }));
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('includes existing relations', async () => {
        const { hydrateProduct } = await adminClient.query(getHydratedProductDocument, {
            id: 'T_1',
        });

        expect(hydrateProduct.facetValues).toBeDefined();
        expect(hydrateProduct.facetValues.length).toBe(2);
    });

    it('hydrates top-level single relation', async () => {
        const { hydrateProduct } = await adminClient.query(getHydratedProductDocument, {
            id: 'T_1',
        });

        expect(hydrateProduct.featuredAsset.name).toBe('derick-david-409858-unsplash.jpg');
    });

    it('hydrates top-level array relation', async () => {
        const { hydrateProduct } = await adminClient.query(getHydratedProductDocument, {
            id: 'T_1',
        });

        expect(hydrateProduct.assets.length).toBe(1);
        expect(hydrateProduct.assets[0].asset.name).toBe('derick-david-409858-unsplash.jpg');
    });

    it('hydrates nested single relation', async () => {
        const { hydrateProduct } = await adminClient.query(getHydratedProductDocument, {
            id: 'T_1',
        });

        expect(hydrateProduct.variants[0].product.id).toBe('T_1');
    });

    it('hydrates nested array relation', async () => {
        const { hydrateProduct } = await adminClient.query(getHydratedProductDocument, {
            id: 'T_1',
        });

        expect(hydrateProduct.variants[0].options.length).toBe(2);
    });

    it('translates top-level translatable', async () => {
        const { hydrateProduct } = await adminClient.query(getHydratedProductDocument, {
            id: 'T_1',
        });

        expect(hydrateProduct.variants.map(v => v.name).sort()).toEqual([
            'Laptop 13 inch 16GB',
            'Laptop 13 inch 8GB',
            'Laptop 15 inch 16GB',
            'Laptop 15 inch 8GB',
        ]);
    });

    it('translates nested translatable', async () => {
        const { hydrateProduct } = await adminClient.query(getHydratedProductDocument, {
            id: 'T_1',
        });

        expect(
            getVariantWithName(hydrateProduct, 'Laptop 13 inch 8GB')
                .options.map(o => o.name)
                .sort(),
        ).toEqual(['13 inch', '8GB']);
    });

    it('translates nested translatable 2', async () => {
        const { hydrateProduct } = await adminClient.query(getHydratedProductDocument, {
            id: 'T_1',
        });

        expect(hydrateProduct.assets[0].product.name).toBe('Laptop');
    });

    it('populates ProductVariant price data', async () => {
        const { hydrateProduct } = await adminClient.query(getHydratedProductDocument, {
            id: 'T_1',
        });

        expect(getVariantWithName(hydrateProduct, 'Laptop 13 inch 8GB').price).toBe(129900);
        expect(getVariantWithName(hydrateProduct, 'Laptop 13 inch 8GB').priceWithTax).toBe(155880);
        expect(getVariantWithName(hydrateProduct, 'Laptop 13 inch 16GB').price).toBe(219900);
        expect(getVariantWithName(hydrateProduct, 'Laptop 13 inch 16GB').priceWithTax).toBe(263880);
        expect(getVariantWithName(hydrateProduct, 'Laptop 15 inch 8GB').price).toBe(139900);
        expect(getVariantWithName(hydrateProduct, 'Laptop 15 inch 8GB').priceWithTax).toBe(167880);
        expect(getVariantWithName(hydrateProduct, 'Laptop 15 inch 16GB').price).toBe(229900);
        expect(getVariantWithName(hydrateProduct, 'Laptop 15 inch 16GB').priceWithTax).toBe(275880);
    });

    // https://github.com/vendurehq/vendure/issues/1153
    it('correctly handles empty array relations', async () => {
        // Product T_5 has no asset defined
        const { hydrateProductAsset } = await adminClient.query(getHydratedProductAssetDocument, {
            id: 'T_5',
        });

        expect(hydrateProductAsset.assets).toEqual([]);
    });

    // https://github.com/vendurehq/vendure/issues/1324
    it('correctly handles empty nested array relations', async () => {
        const { hydrateProductWithNoFacets } = await adminClient.query(getHydratedProductNoFacetsDocument);

        expect(hydrateProductWithNoFacets.facetValues).toEqual([]);
    });

    // https://github.com/vendurehq/vendure/issues/1161
    it('correctly expands missing relations', async () => {
        const { hydrateProductVariant } = await adminClient.query(getHydratedVariantDocument, { id: 'T_1' });

        expect(hydrateProductVariant.product.id).toBe('T_1');
        expect(hydrateProductVariant.product.facetValues.map(fv => fv.id).sort()).toEqual(['T_1', 'T_2']);
    });

    // https://github.com/vendurehq/vendure/issues/1172
    it('can hydrate entity with getters (Order)', async () => {
        const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
            productVariantId: 'T_1',
            quantity: 1,
        });
        orderResultGuard.assertSuccess(addItemToOrder);

        const { hydrateOrder } = await adminClient.query(getHydratedOrderDocument, {
            id: addItemToOrder.id,
        });

        expect(hydrateOrder.id).toBe('T_1');
        expect(hydrateOrder.payments).toEqual([]);
    });

    // https://github.com/vendurehq/vendure/issues/1229
    it('deep merges existing properties', async () => {
        await shopClient.asAnonymousUser();
        const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
            productVariantId: 'T_1',
            quantity: 2,
        });
        orderResultGuard.assertSuccess(addItemToOrder);

        const { hydrateOrderReturnQuantities } = await adminClient.query(getHydratedOrderQuantitiesDocument, {
            id: addItemToOrder.id,
        });

        expect(hydrateOrderReturnQuantities).toEqual([2]);
    });

    // https://github.com/vendurehq/vendure/issues/1284
    it('hydrates custom field relations', async () => {
        await adminClient.query(updateChannelDocument, {
            input: {
                id: 'T_1',
                customFields: {
                    thumbId: 'T_2',
                },
            },
        });

        const { hydrateChannel } = await adminClient.query(getHydratedChannelDocument, {
            id: 'T_1',
        });

        expect(hydrateChannel.customFields.thumb).toBeDefined();
        expect(hydrateChannel.customFields.thumb.id).toBe('T_2');
    });

    it('hydrates a nested custom field', async () => {
        await adminClient.query(updateChannelDocument, {
            input: {
                id: 'T_1',
                customFields: {
                    additionalConfigId: 'T_1',
                },
            },
        });

        const { hydrateChannelWithNestedRelation } = await adminClient.query(
            getHydratedChannelNestedDocument,
            {
                id: 'T_1',
            },
        );

        expect(hydrateChannelWithNestedRelation.customFields.additionalConfig).toBeDefined();
    });

    // https://github.com/vendurehq/vendure/issues/2682
    it('hydrates a nested custom field where the first level is null', async () => {
        await adminClient.query(updateChannelDocument, {
            input: {
                id: 'T_1',
                customFields: {
                    additionalConfigId: null,
                },
            },
        });

        const { hydrateChannelWithNestedRelation } = await adminClient.query(
            getHydratedChannelNestedDocument,
            {
                id: 'T_1',
            },
        );

        expect(hydrateChannelWithNestedRelation.customFields.additionalConfig).toBeNull();
    });

    // https://github.com/vendurehq/vendure/issues/2013
    describe('hydration of OrderLine ProductVariantPrices', () => {
        let order: Order | undefined;

        it('Create order with 3 items', async () => {
            await shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
            await shopClient.query(addItemToOrderDocument, {
                productVariantId: '1',
                quantity: 1,
            });
            await shopClient.query(addItemToOrderDocument, {
                productVariantId: '2',
                quantity: 1,
            });
            const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: '3',
                quantity: 1,
            });
            orderResultGuard.assertSuccess(addItemToOrder);
            const channel = await server.app.get(ChannelService).getDefaultChannel();
            // This is ugly, but in our real life example we use a CTX constructed by Vendure
            const internalOrderId = +addItemToOrder.id.replace(/^\D+/g, '');
            // With the Channel's Store, Market and SalesChannel, which pricing needs
            const ctx = await server.app.get(RequestContextService).forChannel(
                new RequestContext({
                    channel,
                    authorizedAsOwnerOnly: true,
                    apiType: 'shop',
                    isAuthorized: true,
                    session: {
                        activeOrderId: internalOrderId,
                        activeChannelId: 1,
                        user: {
                            id: 2,
                        },
                    } as any,
                }),
                channel,
            );
            order = await server.app.get(ActiveOrderService).getActiveOrder(ctx, undefined);
            await server.app.get(EntityHydrator).hydrate(ctx, order!, {
                relations: ['lines.productVariant'],
                applyProductVariantPrices: true,
            });
        });

        it('Variant of orderLine 1 has a price', async () => {
            expect(order!.lines[0].productVariant.priceWithTax).toBeGreaterThan(0);
        });

        it('Variant of orderLine 2 has a price', async () => {
            expect(order!.lines[1].productVariant.priceWithTax).toBeGreaterThan(0);
        });

        it('Variant of orderLine 3 has a price', async () => {
            expect(order!.lines[1].productVariant.priceWithTax).toBeGreaterThan(0);
        });
    });

    // https://github.com/vendurehq/vendure/issues/4935
    // Two OrderLines referencing the same ProductVariant (possible when they carry
    // different OrderLine custom fields) share a single ProductVariant instance once
    // the order is loaded with the 'query' relation strategy. Hydrating a relation onto
    // that shared variant must populate BOTH lines, not just the first.
    it('hydrates a relation shared by two order lines with the same variant', async () => {
        const addItemWithCustomFieldsDocument = graphql(`
            mutation AddItemWithCustomFields(
                $productVariantId: ID!
                $quantity: Int!
                $customFields: OrderLineCustomFieldsInput
            ) {
                addItemToOrder(
                    productVariantId: $productVariantId
                    quantity: $quantity
                    customFields: $customFields
                ) {
                    ... on Order {
                        id
                        lines {
                            id
                        }
                    }
                    ... on ErrorResult {
                        errorCode
                        message
                    }
                }
            }
        `);

        // Fresh anonymous order so we're not appending to another test's active order.
        await shopClient.asAnonymousUser();
        await shopClient.query(addItemWithCustomFieldsDocument, {
            productVariantId: 'T_1',
            quantity: 1,
            customFields: { customization: 'engraving-A' },
        });
        const { addItemToOrder } = await shopClient.query(addItemWithCustomFieldsDocument, {
            productVariantId: 'T_1',
            quantity: 1,
            customFields: { customization: 'engraving-B' },
        });
        // Same variant + different custom fields => two separate lines.
        expect(addItemToOrder.lines.length).toBe(2);

        const internalOrderId = +addItemToOrder.id.replace(/^\D+/g, '');
        const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
        const order = await server.app
            .get(OrderService)
            .findOne(ctx, internalOrderId, ['lines.productVariant']);

        await server.app.get(EntityHydrator).hydrate(ctx, order!, {
            relations: ['lines.productVariant.product.facetValues.facet'],
        });

        // Before the fix, the second line's variant (the same shared instance) was
        // skipped, so its product's facetValues were never populated. T_1's product has
        // exactly 2 facetValues, and both lines must see the same set (they share one
        // variant instance), not a partial or wrong-product result.
        expect(order!.lines.length).toBe(2);
        const line0FacetIds = order!.lines[0].productVariant.product.facetValues.map(fv => fv.id);
        const line1FacetIds = order!.lines[1].productVariant.product.facetValues.map(fv => fv.id);
        expect(line0FacetIds.length).toBe(2);
        expect(line1FacetIds.length).toBe(2);
        expect(line1FacetIds).toEqual(line0FacetIds);
        expect(order!.lines[1].productVariant.product.facetValues[0].facet).toBeDefined();
    });

    // https://github.com/vendurehq/vendure/issues/4537
    // A relation can be present on some elements of an array relation but not others. This is
    // reachable through the public API: plugin code (e.g. an OrderInterceptor, see
    // order-interceptor.ts:168) hydrates a relation onto a *single* line's variant, leaving the
    // array unevenly loaded as [present, missing] — exactly what the reporter described. Hydrating
    // the whole array must then populate every element, not just sample the first. Producing the
    // uneven state through a real hydrate() call (rather than editing the entity by hand) verifies
    // the fix against a shape a real code path actually generates.
    it("hydrates lines after a plugin hydrated one line's variant", async () => {
        // Fresh anonymous order so we're not appending to another test's active order.
        await shopClient.asAnonymousUser();
        // Two variants belonging to different products (T_1 = Laptop, T_5 = Curvy Monitor),
        // so each line has its own ProductVariant and Product instance.
        await shopClient.query(addItemToOrderDocument, { productVariantId: 'T_1', quantity: 1 });
        const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
            productVariantId: 'T_5',
            quantity: 1,
        });
        orderResultGuard.assertSuccess(addItemToOrder);

        const internalOrderId = +addItemToOrder.id.replace(/^\D+/g, '');
        const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
        const hydrator = server.app.get(EntityHydrator);
        const order = await server.app
            .get(OrderService)
            .findOne(ctx, internalOrderId, ['lines.productVariant']);

        expect(order!.lines[0].productVariant.product).toBeUndefined();
        expect(order!.lines[1].productVariant.product).toBeUndefined();

        // A plugin acts on one line and hydrates just that line's variant.
        await hydrator.hydrate(ctx, order!.lines[0].productVariant, { relations: ['product'] });

        // The array is now unevenly loaded: [present, missing].
        expect(order!.lines[0].productVariant.product).toBeDefined();
        expect(order!.lines[1].productVariant.product).toBeUndefined();

        await hydrator.hydrate(ctx, order!, { relations: ['lines.productVariant.product'] });

        // Before the fix, only lines[0] was sampled, so the relation was considered present for
        // the whole array and nothing was fetched, leaving lines[1]'s product undefined.
        expect(order!.lines[0].productVariant.product).toBeDefined();
        expect(order!.lines[1].productVariant.product).toBeDefined();
        // Assert against each variant's own productId rather than a hardcoded id, so the test
        // isn't coupled to fixture CSV row order or the id strategy.
        expect(order!.lines[0].productVariant.product.id).toBe(order!.lines[0].productVariant.productId);
        expect(order!.lines[1].productVariant.product.id).toBe(order!.lines[1].productVariant.productId);
    });

    // https://github.com/vendurehq/vendure/issues/5428
    // ShippingMethod holds the configured ShippingEligibilityChecker instances, which reference
    // the DI graph (CacheService etc.). Merging a freshly loaded ShippingMethod into one already
    // on the target must not walk those checker instances.
    describe('merging into an already-loaded ShippingMethod', () => {
        async function createOrderWithShippingLine() {
            await shopClient.asAnonymousUser();
            const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
                productVariantId: 'T_1',
                quantity: 1,
            });
            orderResultGuard.assertSuccess(addItemToOrder);
            await shopClient.query(setShippingMethodDocument, { id: ['T_1'] });
            const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
            const order = await server.app
                .get(OrderService)
                .findOne(ctx, +addItemToOrder.id.replace(/^\D+/g, ''));
            expect(order!.shippingLines.length).toBe(1);
            return { ctx, order: order! };
        }

        it('concurrent hydrate() calls on the same order both resolve', async () => {
            const { ctx, order } = await createOrderWithShippingLine();
            const hydrator = server.app.get(EntityHydrator);

            await Promise.all(
                [1, 2].map(() =>
                    hydrator.hydrate(ctx, order, { relations: ['shippingLines.shippingMethod'] }),
                ),
            );

            expect(order.shippingLines[0].shippingMethod.id).toBe(order.shippingLines[0].shippingMethodId);
        });

        it('hydrating a deeper relation re-merges the ShippingMethod', async () => {
            const { ctx, order } = await createOrderWithShippingLine();
            const hydrator = server.app.get(EntityHydrator);

            await hydrator.hydrate(ctx, order, { relations: ['shippingLines.shippingMethod'] });
            await hydrator.hydrate(ctx, order, { relations: ['shippingLines.shippingMethod.channels'] });

            expect(order.shippingLines[0].shippingMethod.channels.map(c => c.code)).toEqual([
                DEFAULT_CHANNEL_CODE,
            ]);
        });
    });

    // https://github.com/vendurehq/vendure/issues/2546
    it('Preserves ordering when merging arrays of relations', async () => {
        await shopClient.asUserWithCredentials('trevor_donnelly96@hotmail.com', 'test');
        await shopClient.query(addItemToOrderDocument, {
            productVariantId: '1',
            quantity: 1,
        });
        const { addItemToOrder } = await shopClient.query(addItemToOrderDocument, {
            productVariantId: '2',
            quantity: 2,
        });
        orderResultGuard.assertSuccess(addItemToOrder);
        const internalOrderId = +addItemToOrder.id.replace(/^\D+/g, '');
        const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
        const order = await server.app
            .get(OrderService)
            .findOne(ctx, internalOrderId, ['lines.productVariant']);

        for (const line of order?.lines ?? []) {
            // Assert that things are as we expect before hydrating
            expect(line.productVariantId).toBe(line.productVariant.id);
        }

        // modify the first order line to make postgres tend to return the lines in the wrong order
        await server.app
            .get(TransactionalConnection)
            .getRepository(ctx, OrderLine)
            .update(order!.lines[0].id, {
                // The default Seller
                sellerId: 1,
            });

        await server.app.get(EntityHydrator).hydrate(ctx, order!, {
            relations: ['lines.seller'],
        });

        for (const line of order?.lines ?? []) {
            expect(line.productVariantId).toBe(line.productVariant.id);
        }
    });

    /*
     * Postgres has a character limit for alias names which can cause issues when joining
     * multiple aliases with the same prefix
     * https://github.com/vendurehq/vendure/issues/2899
     */
    it('Hydrates properties with very long names', async () => {
        await adminClient.query(updateChannelDocument, {
            input: {
                id: 'T_1',
                customFields: {
                    additionalConfigId: 'T_1',
                },
            },
        });

        const { hydrateChannelWithVeryLongPropertyName } = await adminClient.query(
            getHydratedChannelLongAliasDocument,
            {
                id: 'T_1',
            },
        );

        const entity = (
            hydrateChannelWithVeryLongPropertyName.customFields.additionalConfig as AdditionalConfig
        ).treeEntity[0];
        const child = entity.childrenPropertyWithAVeryLongNameThatExceedsPostgresLimitsEasilyByItself[0];
        expect(child.image1).toBeDefined();
        expect(child.image2).toBeDefined();
    });

    /*
     * Regression test for https://github.com/vendurehq/vendure/pull/5030
     * TypeORM's query relation load strategy silently returns null for relations whose
     * grouping key `<TargetEntity>_customFields_<fieldName>_id` exceeds the 63-char
     * postgres/mysql alias limit. The long-named field below produces a 74-char key, while
     * the short-named control field (49 chars) was never affected. SQLite imposes no alias
     * limit, so only the postgres and mysql runs exercise the regression.
     */
    it('hydrates a relation custom field with a very long name', async () => {
        await adminClient.query(updateChannelDocument, {
            input: {
                id: 'T_1',
                customFields: {
                    additionalConfigId: 'T_1',
                    additionalConfigWithAVeryLongPropertyNameId: 'T_1',
                },
            },
        });

        const { hydrateChannelWithLongCustomFieldName } = await adminClient.query(
            getHydratedChannelLongCustomFieldNameDocument,
            {
                id: 'T_1',
            },
        );

        const customFields = hydrateChannelWithLongCustomFieldName.customFields;
        expect(customFields.additionalConfig.id).toBe('T_1');
        expect(customFields.additionalConfigWithAVeryLongPropertyName.id).toBe('T_1');
        expect(customFields.additionalConfigWithAVeryLongPropertyName.backgroundImage).toBeDefined();
    });

    // Follow-up to #4986: isTranslatable() decided from element [0] whether an entire relation
    // array was translatable. With a null featuredAsset at [0], nothing in the array was
    // translated (Asset.name is a LocaleString, so it stayed undefined); with the asset at [0],
    // translation ran but every other element's null featuredAsset was rewritten to undefined.
    // The assertions below fail under either ordering, so the test does not depend on DB row
    // order or on the id strategy.
    it('translates a relation reached past a null array element', async () => {
        const ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
        const connection = server.app.get(TransactionalConnection).rawConnection;
        // The expected name is the known fixture literal (also asserted near the top of this
        // file), so the expectation is independent of the data the translation path reads
        const assetName = 'derick-david-409858-unsplash.jpg';
        const assets = await connection.getRepository(Asset).find();
        const asset = assets.find(a => a.translations.some(t => t.name === assetName));

        // Raw-connection queries take the numeric DB id; 'T_1' exists only at the API layer
        const laptop = await connection
            .getRepository(Product)
            .findOne({ where: { id: 1 }, relations: { variants: true } });
        const variantWithAssetId = laptop!.variants[laptop!.variants.length - 1].id;
        const nullAssetVariantCount = laptop!.variants.length - 1;
        // Give exactly one of the variants a featuredAsset; the others keep the
        // featuredAsset that is null in the database.
        await connection.getRepository(ProductVariant).update(variantWithAssetId, { featuredAsset: asset! });
        try {
            const product = await connection
                .getRepository(Product)
                .findOne({ where: { id: 1 }, relations: { variants: true } });

            await server.app.get(EntityHydrator).hydrate(ctx, product!, {
                relations: ['variants.featuredAsset'],
            });

            const withAsset = product!.variants.filter(v => v.featuredAsset != null);
            expect(withAsset.length).toBe(1);
            expect(withAsset[0].featuredAsset.name).toBe(assetName);
            // The others were null in the database and must still be null, not undefined:
            // getMissingRelations() treats undefined as never-fetched, so hydrate() would
            // re-query them on every subsequent call.
            expect(product!.variants.filter(v => v.featuredAsset === null).length).toBe(
                nullAssetVariantCount,
            );
        } finally {
            // Restore the shared fixture so tests added after this one do not inherit it
            await connection
                .getRepository(ProductVariant)
                .update(variantWithAssetId, { featuredAsset: null });
        }
    });
});

function getVariantWithName(product: Product, name: string) {
    return product.variants.find(v => v.name === name);
}

const getHydratedProductDocument = graphql(`
    query GetHydratedProduct($id: ID!) {
        hydrateProduct(id: $id)
    }
`);
const getHydratedProductNoFacetsDocument = graphql(`
    query GetHydratedProductWithNoFacets {
        hydrateProductWithNoFacets
    }
`);
const getHydratedProductAssetDocument = graphql(`
    query GetHydratedProductAsset($id: ID!) {
        hydrateProductAsset(id: $id)
    }
`);
const getHydratedVariantDocument = graphql(`
    query GetHydratedVariant($id: ID!) {
        hydrateProductVariant(id: $id)
    }
`);
const getHydratedOrderDocument = graphql(`
    query GetHydratedOrder($id: ID!) {
        hydrateOrder(id: $id)
    }
`);
const getHydratedOrderQuantitiesDocument = graphql(`
    query GetHydratedOrderQuantities($id: ID!) {
        hydrateOrderReturnQuantities(id: $id)
    }
`);

const getHydratedChannelDocument = graphql(`
    query GetHydratedChannel($id: ID!) {
        hydrateChannel(id: $id)
    }
`);

const getHydratedChannelNestedDocument = graphql(`
    query GetHydratedChannelNested($id: ID!) {
        hydrateChannelWithNestedRelation(id: $id)
    }
`);

const getHydratedChannelLongAliasDocument = graphql(`
    query GetHydratedChannelNested($id: ID!) {
        hydrateChannelWithVeryLongPropertyName(id: $id)
    }
`);

const getHydratedChannelLongCustomFieldNameDocument = graphql(`
    query GetHydratedChannelLongCustomFieldName($id: ID!) {
        hydrateChannelWithLongCustomFieldName(id: $id)
    }
`);
