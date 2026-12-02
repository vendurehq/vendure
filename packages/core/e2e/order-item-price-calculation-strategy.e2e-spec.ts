import {
    mergeConfig,
    Order,
    OrderLine,
    PluginCommonModule,
    TransactionalConnection,
    VendureEntity,
    VendurePlugin,
} from '@vendure/core';
import { createErrorResultGuard, createTestEnvironment, ErrorResultGuard } from '@vendure/testing';
import path from 'path';
import { Column, DeepPartial, Entity } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { TestCustomFieldWritingPriceStrategy } from './fixtures/test-order-item-price-calculation-strategy';
import { FragmentOf } from './graphql/graphql-shop';
import { getProductWithVariantsDocument } from './graphql/shared-definitions';
import {
    addItemToOrderCustomFieldsDocument,
    adjustOrderLineCustomFieldsDocument,
    orderWithLinesAndItemsFragment,
} from './graphql/shop-definitions';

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
                orderItemPriceCalculationStrategy: new TestCustomFieldWritingPriceStrategy(),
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
        variantPrice = variant.price;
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
        orderId = addItemToOrder.id.replace('T_', '');
    });

    // A relation on the Order, such as a plugin's company, must survive the pricing of the
    // working copy. The later tests price the order again and check it.
    it('sets a relation custom field on the Order', async () => {
        const connection = server.app.get(TransactionalConnection).rawConnection;
        const company = await connection.getRepository(TestCompany).save(new TestCompany({ name: 'Acme' }));
        await connection
            .createQueryBuilder()
            .relation(Order, 'customFields.company')
            .of(orderId)
            .set(company);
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

    it('keeps the relation custom field of the Order after addItemToOrder', async () => {
        const order = await server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository(Order)
            .findOneOrFail({ where: { id: orderId } });
        expect((order.customFields as any).company?.name).toBe('Acme');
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

    it('keeps the relation custom field of the Order after adjustOrderLine', async () => {
        const order = await server.app
            .get(TransactionalConnection)
            .rawConnection.getRepository(Order)
            .findOneOrFail({ where: { id: orderId } });
        expect((order.customFields as any).company?.name).toBe('Acme');
    });
});
