/**
 * Proof of concept for https://github.com/vendurehq/vendure/discussions/4702 (issue #5015).
 *
 * Question: does the fix from #5385 (several variants on a product without option groups)
 * cover the cardboard box catalog from the discussion, with the dimensions stored as
 * ProductVariant custom fields?
 *
 * Each test states what it shows. Tests named "GAP:" pass by asserting the current
 * behaviour that the discussion asks to change.
 */
import { LanguageCode } from '@vendure/common/lib/generated-types';
import { createTestEnvironment } from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

const dimensionFields = ['lengthMm', 'widthMm', 'heightMm', 'packQty'] as const;

describe('#4702 PoC: continuous variant axes on top of #5385', () => {
    const { server, adminClient, shopClient } = createTestEnvironment({
        ...testConfig(),
        customFields: {
            ProductVariant: dimensionFields.map(name => ({ name, type: 'int' as const, public: true })),
        },
    });

    const boxes = [
        { sku: 'OFF-DE-0140-A', lengthMm: 400, widthMm: 300, heightMm: 200, packQty: 25, price: 2490 },
        { sku: 'OFF-DE-0140-B', lengthMm: 410, widthMm: 305, heightMm: 205, packQty: 25, price: 2590 },
        { sku: 'OFF-DE-0140-C', lengthMm: 430, widthMm: 310, heightMm: 210, packQty: 25, price: 2690 },
        { sku: 'OFF-DE-0140-D', lengthMm: 500, widthMm: 400, heightMm: 300, packQty: 20, price: 3190 },
    ];

    let boxProductId: string;
    const variantIdBySku = new Map<string, string>();

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    function variantInput(productId: string, box: (typeof boxes)[number], name = `Box ${box.sku}`) {
        const { sku, price, ...customFields } = box;
        return {
            productId,
            sku,
            price,
            stockOnHand: 100,
            optionIds: [],
            translations: [{ languageCode: LanguageCode.en, name }],
            customFields,
        };
    }

    async function createProduct(name: string, slug: string): Promise<string> {
        const result = await adminClient.query(CREATE_PRODUCT, {
            input: { translations: [{ languageCode: LanguageCode.en, name, slug, description: '' }] },
        });
        return result.createProduct.id;
    }

    describe('modelling the box catalog without option groups', () => {
        it('creates one product with several variants, dimensions as custom fields', async () => {
            boxProductId = await createProduct('Brown folding box, 1-ply, 400-500 mm', 'folding-box-400-500');

            const { createProductVariants } = await adminClient.query(CREATE_VARIANTS, {
                input: boxes.map(b => variantInput(boxProductId, b)),
            });

            expect(createProductVariants).toHaveLength(boxes.length);
            for (const v of createProductVariants) {
                expect(v.options).toEqual([]);
                variantIdBySku.set(v.sku, v.id);
            }
            expect(createProductVariants.map((v: any) => v.customFields)).toEqual(
                boxes.map(({ sku, price, ...dims }) => dims),
            );
        });

        it('adds a new size later without creating any ProductOption rows', async () => {
            const optionCountBefore = await countProductOptions();
            const extra = {
                sku: 'OFF-DE-0140-E',
                lengthMm: 455,
                widthMm: 333,
                heightMm: 222,
                packQty: 25,
                price: 2890,
            };

            const { createProductVariants } = await adminClient.query(CREATE_VARIANTS, {
                input: [variantInput(boxProductId, extra)],
            });
            variantIdBySku.set(extra.sku, createProductVariants[0].id);

            expect(await countProductOptions()).toBe(optionCountBefore);
        });
    });

    describe('storefront use cases from the discussion', () => {
        it('admin API filters variants by a dimension range', async () => {
            const { productVariants } = await adminClient.query(ADMIN_VARIANTS, {
                options: {
                    filter: { lengthMm: { between: { start: 400, end: 430 } }, widthMm: { lte: 305 } },
                    sort: { lengthMm: 'ASC' },
                },
            });
            expect(productVariants.items.map((v: any) => v.sku)).toEqual(['OFF-DE-0140-A', 'OFF-DE-0140-B']);
        });

        it('shop API lists the variant table with dimensions, filtered and sorted', async () => {
            const { product } = await shopClient.query(SHOP_PRODUCT_VARIANTS, {
                slug: 'folding-box-400-500',
                options: {
                    filter: { heightMm: { gte: 205 }, packQty: { eq: 25 } },
                    sort: { lengthMm: 'ASC' },
                },
            });
            expect(product.variantList.items.map((v: any) => [v.sku, v.customFields.lengthMm])).toEqual([
                ['OFF-DE-0140-B', 410],
                ['OFF-DE-0140-C', 430],
                ['OFF-DE-0140-E', 455],
            ]);
        });

        it('shop API adds a chosen row to the cart by variant id', async () => {
            await shopClient.asAnonymousUser();
            const { addItemToOrder } = await shopClient.query(ADD_ITEM_TO_ORDER, {
                productVariantId: variantIdBySku.get('OFF-DE-0140-C'),
                quantity: 2,
            });
            expect(addItemToOrder.lines.map((l: any) => [l.productVariant.sku, l.quantity])).toEqual([
                ['OFF-DE-0140-C', 2],
            ]);
        });

        it('a configurator can resolve the smallest box that fits given inner dimensions', async () => {
            // Free numeric input: "I need at least 420 x 300 x 200". No option selector involved.
            const { product } = await shopClient.query(SHOP_PRODUCT_VARIANTS, {
                slug: 'folding-box-400-500',
                options: {
                    filter: { lengthMm: { gte: 420 }, widthMm: { gte: 300 }, heightMm: { gte: 200 } },
                    sort: { lengthMm: 'ASC' },
                    take: 1,
                },
            });
            expect(product.variantList.items[0].sku).toBe('OFF-DE-0140-C');
        });
    });

    describe('what the custom-field approach does not give you', () => {
        it('GAP: two variants with the same dimension tuple are both accepted', async () => {
            const duplicate = { ...boxes[0], sku: 'OFF-DE-0140-A-DUP' };
            const { createProductVariants } = await adminClient.query(CREATE_VARIANTS, {
                input: [variantInput(boxProductId, duplicate)],
            });
            expect(createProductVariants[0].customFields).toEqual(
                expect.objectContaining({ lengthMm: 400, widthMm: 300, heightMm: 200 }),
            );
            await adminClient.query(DELETE_VARIANT, { id: createProductVariants[0].id });
        });

        it('GAP: SKU is not unique either, so it cannot take over the discrimination role', async () => {
            const sameSku = { ...boxes[1], lengthMm: 999 };
            const { createProductVariants } = await adminClient.query(CREATE_VARIANTS, {
                input: [variantInput(boxProductId, sameSku)],
            });
            expect(createProductVariants[0].sku).toBe(boxes[1].sku);
            await adminClient.query(DELETE_VARIANT, { id: createProductVariants[0].id });
        });

        it('GAP: one finite axis (colour) plus continuous dimensions is still rejected', async () => {
            const productId = await createProduct('Folding box, coloured', 'folding-box-coloured');
            const { createProductOptionGroup } = await adminClient.query(CREATE_OPTION_GROUP, {
                input: {
                    code: 'box-colour',
                    translations: [{ languageCode: LanguageCode.en, name: 'Colour' }],
                    options: [
                        { code: 'brown', translations: [{ languageCode: LanguageCode.en, name: 'Brown' }] },
                        { code: 'white', translations: [{ languageCode: LanguageCode.en, name: 'White' }] },
                    ],
                },
            });
            await adminClient.query(ADD_OPTION_GROUP_TO_PRODUCT, {
                productId,
                optionGroupId: createProductOptionGroup.id,
            });
            const brown = createProductOptionGroup.options.find((o: any) => o.code === 'brown').id;

            await adminClient.query(CREATE_VARIANTS, {
                input: [
                    { ...variantInput(productId, { ...boxes[0], sku: 'COL-BROWN-400' }), optionIds: [brown] },
                ],
            });

            // Same colour, different dimensions: a different product to the customer, but
            // #5385 only skips the uniqueness check for an empty option list.
            await expect(
                adminClient.query(CREATE_VARIANTS, {
                    input: [
                        {
                            ...variantInput(productId, { ...boxes[1], sku: 'COL-BROWN-410' }),
                            optionIds: [brown],
                        },
                    ],
                }),
            ).rejects.toThrow('A ProductVariant with the selected options already exists');
        });
    });

    async function countProductOptions(): Promise<number> {
        const { productOptionGroups } = await adminClient.query(OPTION_GROUPS);
        return productOptionGroups.items.reduce((sum: number, g: any) => sum + g.options.length, 0);
    }
});

const VARIANT_FIELDS = gql`
    fragment PocVariant on ProductVariant {
        id
        sku
        name
        price
        options {
            id
            code
        }
        customFields {
            lengthMm
            widthMm
            heightMm
            packQty
        }
    }
`;

const CREATE_PRODUCT = gql`
    mutation PocCreateProduct($input: CreateProductInput!) {
        createProduct(input: $input) {
            id
        }
    }
`;

const CREATE_VARIANTS = gql`
    mutation PocCreateVariants($input: [CreateProductVariantInput!]!) {
        createProductVariants(input: $input) {
            ...PocVariant
        }
    }
    ${VARIANT_FIELDS}
`;

const DELETE_VARIANT = gql`
    mutation PocDeleteVariant($id: ID!) {
        deleteProductVariant(id: $id) {
            result
        }
    }
`;

const ADMIN_VARIANTS = gql`
    query PocAdminVariants($options: ProductVariantListOptions) {
        productVariants(options: $options) {
            totalItems
            items {
                ...PocVariant
            }
        }
    }
    ${VARIANT_FIELDS}
`;

const SHOP_PRODUCT_VARIANTS = gql`
    query PocShopProduct($slug: String!, $options: ProductVariantListOptions) {
        product(slug: $slug) {
            id
            variantList(options: $options) {
                totalItems
                items {
                    id
                    sku
                    price
                    customFields {
                        lengthMm
                        widthMm
                        heightMm
                        packQty
                    }
                }
            }
        }
    }
`;

const ADD_ITEM_TO_ORDER = gql`
    mutation PocAddItem($productVariantId: ID!, $quantity: Int!) {
        addItemToOrder(productVariantId: $productVariantId, quantity: $quantity) {
            ... on Order {
                lines {
                    quantity
                    productVariant {
                        sku
                    }
                }
            }
            ... on ErrorResult {
                errorCode
                message
            }
        }
    }
`;

const CREATE_OPTION_GROUP = gql`
    mutation PocCreateOptionGroup($input: CreateProductOptionGroupInput!) {
        createProductOptionGroup(input: $input) {
            id
            options {
                id
                code
            }
        }
    }
`;

const ADD_OPTION_GROUP_TO_PRODUCT = gql`
    mutation PocAddOptionGroup($productId: ID!, $optionGroupId: ID!) {
        addOptionGroupToProduct(productId: $productId, optionGroupId: $optionGroupId) {
            id
        }
    }
`;

const OPTION_GROUPS = gql`
    query PocOptionGroups {
        productOptionGroups(options: { take: 100 }) {
            items {
                options {
                    id
                }
            }
        }
    }
`;
