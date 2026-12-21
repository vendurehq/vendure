/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { omit } from '@vendure/common/lib/omit';
import {
    createPricingWorkingCopy,
    isPricingWorkingCopy,
    mergeConfig,
    Order,
    OrderLine,
    OrderService,
    RequestContext,
    RequestContextService,
    ShippingLine,
    Surcharge,
    TransactionalConnection,
} from '@vendure/core';
// The relation lists are internal.
import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import {
    LINE_RELATIONS_DROPPED,
    LINE_RELATIONS_KEPT_BY_REFERENCE,
    ORDER_RELATIONS_SKIPPED,
    SHIPPING_LINE_RELATIONS_SKIPPED,
    SURCHARGE_RELATIONS_SKIPPED,
} from '@vendure/core/dist/service/helpers/order-pricing/order-pricing-working-copy';
import { createTestEnvironment } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { addItemToOrderDocument, setShippingMethodDocument } from './graphql/shop-definitions';

/**
 * The working copy is marked, and the save paths reject it. Each save test tries one way of
 * persisting the working copy or one of its parts, and checks that it throws and that the
 * persisted rows are unchanged.
 */
describe('Order pricing working copy', () => {
    const { server, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            customFields: {
                Order: [{ name: 'giftMessage', type: 'string' }],
                OrderLine: [{ name: 'engraving', type: 'string' }],
                ShippingLine: [{ name: 'deliveryNote', type: 'string' }],
            },
        }),
    );
    let connection: TransactionalConnection;
    let ctx: RequestContext;
    let order: Order;

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await shopClient.asUserWithCredentials('hayden.zieme12@hotmail.com', 'test');
        const added = await shopClient.query(addItemToOrderDocument, {
            productVariantId: 'T_1',
            quantity: 2,
        });
        expect((added.addItemToOrder as any).id).toBeDefined();
        await shopClient.query(setShippingMethodDocument, { shippingMethods: [{ shippingMethodId: 'T_1' }] });
        connection = server.app.get(TransactionalConnection);
        ctx = await server.app.get(RequestContextService).create({ apiType: 'admin' });
        const orderService = server.app.get(OrderService);
        const orderId = (added.addItemToOrder as any).id.replace('T_', '');
        await orderService.addSurchargeToOrder(ctx, orderId, {
            description: 'fee',
            listPrice: 100,
            listPriceIncludesTax: false,
            sku: 'FEE',
        });
        order = (await orderService.findOne(ctx, orderId, [
            'lines',
            'lines.productVariant',
            'shippingLines',
            'surcharges',
            'promotions',
            'customer',
        ]))!;
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    async function persistedState() {
        const o = await connection.rawConnection
            .getRepository(Order)
            .findOneOrFail({ where: { id: order.id } });
        const lines = await connection.rawConnection
            .getRepository(OrderLine)
            .find({ where: { order: { id: order.id } } });
        const shippingLines = await connection.rawConnection
            .getRepository(ShippingLine)
            .find({ where: { order: { id: order.id } } });
        const surcharges = await connection.rawConnection
            .getRepository(Surcharge)
            .find({ where: { order: { id: order.id } } });
        return JSON.stringify({
            code: o.code,
            subTotal: o.subTotal,
            state: o.state,
            lines: lines.map(l => [l.id, l.quantity, l.listPrice, l.adjustments, l.taxLines]),
            shippingLines: shippingLines.map(s => [s.id, s.listPrice]),
            surcharges: surcharges.map(s => [s.id, s.listPrice, s.description]),
            counts: [lines.length, shippingLines.length, surcharges.length],
        });
    }

    function tamperedCopy() {
        const copy = createPricingWorkingCopy(order);
        copy.code = 'TAMPERED';
        copy.subTotal = 1;
        copy.lines[0].quantity = 99;
        copy.lines[0].listPrice = 1;
        copy.shippingLines[0].listPrice = 1;
        copy.surcharges[0].listPrice = 1;
        copy.surcharges[0].description = 'tampered';
        return copy;
    }

    it('marks the copy and its parts, and carries only the pricing relations', () => {
        const copy = createPricingWorkingCopy(order);
        expect(order.surcharges.length).toBe(1);
        expect(order.shippingLines.length).toBe(1);
        expect(isPricingWorkingCopy(copy)).toBe(true);
        expect(isPricingWorkingCopy(order)).toBe(false);
        for (const part of [...copy.lines, ...copy.shippingLines, ...copy.surcharges]) {
            expect(isPricingWorkingCopy(part)).toBe(true);
        }
        expect(copy.lines[0].productVariant).toBe(order.lines[0].productVariant);
        expect(copy.lines[0]).not.toBe(order.lines[0]);
        expect(copy.lines[0].adjustments).not.toBe(order.lines[0].adjustments);
        expect(order.lines[0].customFields).toBeDefined();
        expect(copy.lines[0].customFields).not.toBe(order.lines[0].customFields);
        expect(copy.lines[0].customFields).toEqual(order.lines[0].customFields);
        expect(copy.customFields).not.toBe(order.customFields);
        expect(copy.shippingLines[0].customFields).not.toBe(order.shippingLines[0].customFields);
        expect((copy as any).payments).toBeUndefined();
        expect((copy.lines[0] as any).order).toBeUndefined();
        // Changing the copy leaves the persisted entity alone
        copy.lines[0].adjustments.push({} as any);
        expect(order.lines[0].adjustments.length).not.toBe(copy.lines[0].adjustments.length);
        (copy.lines[0].customFields as any).engraving = 'changed';
        expect((order.lines[0].customFields as any).engraving).not.toBe('changed');
    });

    it('skips or handles every relation of the copied entities', () => {
        const relationsOf = (entity: any) =>
            connection.rawConnection
                .getMetadata(entity)
                .relations.filter(relation => !relation.embeddedMetadata)
                .map(relation => relation.propertyName)
                .sort();
        const notIn = (names: string[], ...sets: Array<Set<string>>) =>
            names.filter(name => !sets.some(set => set.has(name)));
        expect(notIn(relationsOf(Order), ORDER_RELATIONS_SKIPPED)).toEqual([]);
        expect(
            notIn(relationsOf(OrderLine), LINE_RELATIONS_DROPPED, LINE_RELATIONS_KEPT_BY_REFERENCE),
        ).toEqual([]);
        expect(notIn(relationsOf(ShippingLine), SHIPPING_LINE_RELATIONS_SKIPPED)).toEqual([]);
        expect(notIn(relationsOf(Surcharge), SURCHARGE_RELATIONS_SKIPPED)).toEqual([]);
    });

    // TypeORM calls beforeUpdate only for changed columns, so an unchanged copy isn't refused.
    // This records that the save writes nothing.
    it('writes nothing when an unchanged copy is saved', async () => {
        const before = await persistedState();
        await connection.getRepository(ctx, Order).save(createPricingWorkingCopy(order), { reload: false });
        expect(await persistedState()).toBe(before);
    });

    const savePaths: Array<[string, (copy: Order) => Promise<unknown>]> = [
        ['Repository.save(order)', copy => connection.getRepository(ctx, Order).save(copy)],
        [
            'Repository.save(omit(order, relations)), as OrderService does',
            copy =>
                connection
                    .getRepository(ctx, Order)
                    .save(omit(copy, ['lines', 'shippingLines', 'surcharges', 'customer']) as Order, {
                        reload: false,
                    }),
        ],
        [
            'Repository.save({ ...order })',
            copy => connection.getRepository(ctx, Order).save({ ...copy } as Order),
        ],
        [
            'Repository.save(lines)',
            copy => connection.getRepository(ctx, OrderLine).save(copy.lines, { reload: false }),
        ],
        ['Repository.save(line)', copy => connection.getRepository(ctx, OrderLine).save(copy.lines[0])],
        [
            'Repository.save(shippingLines)',
            copy => connection.getRepository(ctx, ShippingLine).save(copy.shippingLines),
        ],
        [
            'Repository.save(surcharge)',
            copy => connection.getRepository(ctx, Surcharge).save(copy.surcharges[0]),
        ],
        ['EntityManager.save(order)', copy => connection.rawConnection.manager.save(copy)],
        ['EntityManager.save(Order, order)', copy => connection.rawConnection.manager.save(Order, copy)],
        [
            'Repository.insert(line)',
            copy => connection.getRepository(ctx, OrderLine).insert({ ...copy.lines[0], id: undefined }),
        ],
        [
            'Repository.update(id, omit(order))',
            copy =>
                connection
                    .getRepository(ctx, Order)
                    .update(
                        copy.id,
                        omit(copy, ['lines', 'shippingLines', 'surcharges', 'customer', 'promotions']),
                    ),
        ],
        [
            'Repository.remove(surcharge)',
            copy => connection.getRepository(ctx, Surcharge).remove(copy.surcharges[0]),
        ],
        ['Repository.remove(order)', copy => connection.getRepository(ctx, Order).remove(copy)],
        [
            'Repository.softRemove(line)',
            copy => connection.getRepository(ctx, OrderLine).softRemove(copy.lines[0]),
        ],
        [
            'withTransaction + save',
            copy =>
                connection.withTransaction(ctx, txCtx => connection.getRepository(txCtx, Order).save(copy)),
        ],
    ];

    for (const [name, attempt] of savePaths) {
        it(`rejects ${name}`, async () => {
            const before = await persistedState();
            await expect(attempt(tamperedCopy())).rejects.toThrow(/pricing working copy/);
            expect(await persistedState()).toBe(before);
        });
    }

    it('still saves the persisted order', async () => {
        await expect(connection.getRepository(ctx, Order).save(order)).resolves.toBeDefined();
    });
});
