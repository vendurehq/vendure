/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode } from '@vendure/common/lib/generated-types';
import {
    CacheService,
    ConfigService,
    DefaultOrderItemPriceCalculationStrategy,
    mergeConfig,
    Order,
    OrderLine,
    PluginCommonModule,
    PriceCalculationResult,
    PriceList,
    PriceListTarget,
    ProductVariant,
    RequestContext,
    TransactionalConnection,
    VendureEntity,
    VendurePlugin,
} from '@vendure/core';
import { createErrorResultGuard, createTestEnvironment, ErrorResultGuard } from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { Column, DeepPartial, Entity } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TestCustomFieldWritingPriceStrategy } from './fixtures/test-order-item-price-calculation-strategy';
import { FragmentOf } from './graphql/graphql-shop';
import {
    addCustomersToGroupDocument,
    createCustomerGroupDocument,
    getCustomerListDocument,
    getOrderLinePriceListsDocument,
    getProductWithVariantsDocument,
} from './graphql/shared-definitions';
import {
    addItemToOrderCustomFieldsDocument,
    adjustOrderLineCustomFieldsDocument,
    orderWithLinesAndItemsFragment,
} from './graphql/shop-definitions';
import { insertPriceListEntries, savePriceList } from './utils/price-list-test-data';

@Entity()
class TestCompany extends VendureEntity {
    constructor(input?: DeepPartial<TestCompany>) {
        super(input);
    }

    @Column()
    name: string;
}

@VendurePlugin({
    imports: [PluginCommonModule],
    entities: [TestCompany],
})
class TestCompanyPlugin {}

/**
 * Prices as {@link TestCustomFieldWritingPriceStrategy} does, or, with `layered`, as an outer layer
 * over the default strategy, which replaces the price of a gift-wrapped line with 100.
 */
class LayeredPriceStrategy extends DefaultOrderItemPriceCalculationStrategy {
    static layered = false;
    private custom = new TestCustomFieldWritingPriceStrategy();

    async calculateUnitPrice(
        ctx: RequestContext,
        productVariant: ProductVariant,
        orderLineCustomFields: { [key: string]: any },
        order: Order,
        quantity: number,
    ): Promise<PriceCalculationResult> {
        if (!LayeredPriceStrategy.layered) {
            return this.custom.calculateUnitPrice(
                ctx,
                productVariant,
                orderLineCustomFields,
                order,
                quantity,
            );
        }
        const inner = await super.calculateUnitPrice(
            ctx,
            productVariant,
            orderLineCustomFields,
            order,
            quantity,
        );
        // An outer layer that replaces the price without naming a list, so the line records none
        return orderLineCustomFields.giftWrap
            ? { price: 100, priceIncludesTax: inner.priceIncludesTax }
            : inner;
    }
}

describe('custom OrderItemPriceCalculationStrategy', () => {
    let variantId: string;
    let variantPrice: number;
    let orderId: string;
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            plugins: [TestCompanyPlugin],
            customFields: {
                Order: [
                    { name: 'company', type: 'relation', entity: TestCompany, eager: true, internal: true },
                ],
                OrderLine: [
                    { name: 'giftWrap', type: 'boolean' },
                    { name: 'appliedPriceRule', type: 'string', nullable: true, internal: true },
                ],
            },
            orderOptions: {
                orderItemPriceCalculationStrategy: new LayeredPriceStrategy(),
            },
        }),
    );

    function persistedLines() {
        return server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository(OrderLine)
            .find({ where: { order: { id: orderId } }, order: { id: 'ASC' } });
    }

    type OrderWithLinesAndItems = FragmentOf<typeof orderWithLinesAndItemsFragment>;
    const orderGuard: ErrorResultGuard<OrderWithLinesAndItems> = createErrorResultGuard(
        input => !!input.lines,
    );

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
            customerCount: 3,
        });
        await adminClient.asSuperAdmin();
        // Don't read prices via the `search` query here: the index may still be filling.
        const { product } = await adminClient.query(getProductWithVariantsDocument, { id: 'T_1' });
        const variant = product?.variants[0];
        if (!variant) {
            throw new Error('Could not find a product variant for test setup');
        }
        variantId = variant.id;
        // `unitPrice` is the net price, so compare against the variant's net `price`
        variantPrice = variant.price!;
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    let secondOrderLineId: string;

    it('does not add surcharge', async () => {
        const { addItemToOrder } = await shopClient.query(addItemToOrderCustomFieldsDocument, {
            productVariantId: variantId,
            quantity: 1,
            customFields: {
                giftWrap: false,
            },
        } as any);
        orderGuard.assertSuccess(addItemToOrder);

        expect(addItemToOrder.lines[0].unitPrice).toEqual(variantPrice);
        orderId = String(
            server.app.get(ConfigService).entityOptions.entityIdStrategy.decodeId(addItemToOrder.id),
        );
    });

    it('adds a surcharge', async () => {
        const { addItemToOrder } = await shopClient.query(addItemToOrderCustomFieldsDocument, {
            productVariantId: variantId,
            quantity: 1,
            customFields: {
                giftWrap: true,
            },
        } as any);
        orderGuard.assertSuccess(addItemToOrder);

        expect(addItemToOrder.lines[0].unitPrice).toEqual(variantPrice);
        expect(addItemToOrder.lines[1].unitPrice).toEqual(variantPrice + 500);
        expect(addItemToOrder.subTotal).toEqual(variantPrice + variantPrice + 500);
        secondOrderLineId = addItemToOrder.lines[1].id;
    });

    it('stores the line custom field that the strategy writes, after addItemToOrder', async () => {
        const lines = await persistedLines();
        expect(lines.length).toBe(2);
        expect(lines.map(l => (l.customFields as any).appliedPriceRule)).toEqual(['standard', 'standard']);
    });

    it('re-calculates when customFields changes', async () => {
        const { adjustOrderLine } = await shopClient.query(adjustOrderLineCustomFieldsDocument, {
            orderLineId: secondOrderLineId,
            quantity: 1,
            customFields: {
                giftWrap: false,
            },
        } as any);
        orderGuard.assertSuccess(adjustOrderLine);

        expect(adjustOrderLine.lines[0].unitPrice).toEqual(variantPrice);
        expect(adjustOrderLine.lines[1].unitPrice).toEqual(variantPrice);
        expect(adjustOrderLine.subTotal).toEqual(variantPrice + variantPrice);
    });

    it('applies discount for quantity greater than 3', async () => {
        const { adjustOrderLine } = await shopClient.query(adjustOrderLineCustomFieldsDocument, {
            orderLineId: secondOrderLineId,
            quantity: 4,
            customFields: {
                giftWrap: false,
            },
        } as any);
        orderGuard.assertSuccess(adjustOrderLine);

        expect(adjustOrderLine.lines[1].unitPrice).toEqual(variantPrice / 2);
        expect(adjustOrderLine.subTotal).toEqual(variantPrice + (variantPrice / 2) * 4);
    });

    it('stores the line custom field that the strategy writes, after adjustOrderLine', async () => {
        const lines = await persistedLines();
        expect(lines.map(l => (l.customFields as any).appliedPriceRule)).toEqual(['standard', 'bulk']);
    });

    // Pricing runs on a working copy of the Order, which keeps a relation of the Order, such as a
    // plugin's company, by reference. This already holds; the test guards it.
    it('keeps a relation custom field of the Order through pricing', async () => {
        const connection = server.app.get(TransactionalConnection).rawConnection;
        const company = await connection.getRepository(TestCompany).save(new TestCompany({ name: 'Acme' }));
        await connection
            .createQueryBuilder()
            .relation(Order, 'customFields.company')
            .of(orderId)
            .set(company);

        const { adjustOrderLine } = await shopClient.query(adjustOrderLineCustomFieldsDocument, {
            orderLineId: secondOrderLineId,
            quantity: 5,
            customFields: { giftWrap: false },
        } as any);
        orderGuard.assertSuccess(adjustOrderLine);
        expect(adjustOrderLine.lines[1].quantity).toBe(5);

        const order = await connection.getRepository(Order).findOneOrFail({ where: { id: orderId } });
        expect((order.customFields as any).company?.id).toBe(company.id);
        expect((order.customFields as any).company?.name).toBe('Acme');
    });

    describe('the applied price list of an OrderLine', () => {
        const groupListCode = 'line-attribution-trade';
        let groupListId: string;
        let customerEmailAddress: string;

        async function linePriceLists(shopOrderId: string) {
            const { order } = await adminClient.query(getOrderLinePriceListsDocument, { id: shopOrderId });
            return (order?.lines ?? []).map(line => ({
                unitPrice: line.unitPrice,
                list: line.appliedPriceList,
            }));
        }

        beforeAll(async () => {
            LayeredPriceStrategy.layered = true;
            const dataSource = server.app.get(TransactionalConnection).rawConnection;
            const { createCustomerGroup } = await adminClient.query(createCustomerGroupDocument, {
                input: { name: 'Trade' },
            });
            const { customers } = await adminClient.query(getCustomerListDocument);
            const customer = customers.items[1];
            customerEmailAddress = customer.emailAddress;
            await adminClient.query(addCustomersToGroupDocument, {
                groupId: createCustomerGroup.id,
                customerIds: [customer.id],
            });
            const list = await savePriceList(dataSource, {
                code: groupListCode,
                ownerStoreId: null,
                currencyCode: CurrencyCode.USD,
                pricesIncludeTax: false,
                priority: 10,
                targets: [
                    new PriceListTarget({
                        type: 'customerGroup',
                        targetId: createCustomerGroup.id.replace('T_', ''),
                    }),
                ],
            });
            groupListId = `T_${String(list.id)}`;
            await insertPriceListEntries(dataSource, [
                { priceListId: list.id, variantId: variantId.replace('T_', ''), price: 777 },
            ]);
            await server.app
                .get(CacheService)
                .invalidateTags(['DefaultProductVariantBuyerPriceStrategy:targetTypes']);
        });

        afterAll(async () => {
            LayeredPriceStrategy.layered = false;
            await shopClient.asAnonymousUser();
        });

        it('records the list of a catalog price, and no list for a quoted price', async () => {
            // The populated prices were set in a global context, so they are in the global default list
            const baseList = await server.app
                .get(TransactionalConnection)
                .rawConnection.getRepository(PriceList)
                .findOneOrFail({ where: { code: 'default-usd' } });
            await shopClient.asAnonymousUser();
            await shopClient.query(addItemToOrderCustomFieldsDocument, {
                productVariantId: variantId,
                quantity: 1,
                customFields: { giftWrap: false },
            } as any);
            const { addItemToOrder } = await shopClient.query(addItemToOrderCustomFieldsDocument, {
                productVariantId: variantId,
                quantity: 1,
                customFields: { giftWrap: true },
            } as any);
            orderGuard.assertSuccess(addItemToOrder);

            expect(await linePriceLists(addItemToOrder.id)).toEqual([
                { unitPrice: variantPrice, list: { id: `T_${String(baseList.id)}`, code: baseList.code } },
                { unitPrice: 100, list: null },
            ]);
        });

        it('records the list of a customer group', async () => {
            // A new session, so that no guest Order is merged into the Customer's
            await shopClient.asAnonymousUser();
            await shopClient.asUserWithCredentials(customerEmailAddress, 'test');
            const { addItemToOrder } = await shopClient.query(addItemToOrderCustomFieldsDocument, {
                productVariantId: variantId,
                quantity: 1,
                customFields: { giftWrap: false },
            } as any);
            orderGuard.assertSuccess(addItemToOrder);

            expect(await linePriceLists(addItemToOrder.id)).toEqual([
                { unitPrice: 777, list: { id: groupListId, code: groupListCode } },
            ]);
        });

        it('clears the list when a quote replaces the price of a line', async () => {
            const { activeOrder } = await shopClient.query(gql`
                query {
                    activeOrder {
                        id
                        lines {
                            id
                        }
                    }
                }
            `);
            const { adjustOrderLine } = await shopClient.query(adjustOrderLineCustomFieldsDocument, {
                orderLineId: activeOrder.lines[0].id,
                quantity: 1,
                customFields: { giftWrap: true },
            } as any);
            orderGuard.assertSuccess(adjustOrderLine);

            expect(await linePriceLists(adjustOrderLine.id)).toEqual([{ unitPrice: 100, list: null }]);
        });

        it('is not in the Shop API', async () => {
            await expect(
                shopClient.query(gql`
                    query {
                        activeOrder {
                            lines {
                                appliedPriceList {
                                    id
                                }
                            }
                        }
                    }
                `),
            ).rejects.toThrow('Cannot query field "appliedPriceList" on type "OrderLine"');
        });
    });
});
