// The Vendure 3 config of the fixture shop. It runs on the @vendure/core release that the build
// script installed from npm, so it is plain JavaScript and takes that release's modules as
// arguments: it must not import anything from this repository's packages.
import fs from 'node:fs';

/**
 * The custom fields of the v3 server. custom-fields.json holds each one in its v3 form and in its
 * v4 form. `V3_FIXTURE_CUSTOM_FIELDS` of v3-fixtures.js exports the v4 form, which a v4 config
 * that upgrades the fixture declares.
 */
const customFields = JSON.parse(fs.readFileSync(new URL('./custom-fields.json', import.meta.url), 'utf8')).v3;

export const SELLER_PAYMENT_METHOD_CODE = 'v3fx-connect';
export const PAYMENT_HANDLER_CODE = 'v3fx-payment';
export const SELLER_SHIPPING_CHECKER_CODE = 'v3fx-seller-shipping';

/**
 * Compares two entity ids: integer ids by their number, the ids of the `uuid` variant as strings.
 */
export function compareIds(a, b) {
    const [x, y] = [Number(a), Number(b)];
    return Number.isNaN(x) || Number.isNaN(y) ? String(a).localeCompare(String(b), 'en') : x - y;
}

/**
 * @param {object} v3 the modules of the installed release: `core` (@vendure/core) and `typeorm`
 * @param {object} dbConnectionOptions
 * @param {object} [options]
 * @param {'uuid'} [options.entityIdStrategy] the id strategy of a fixture variant. Without it, the
 *   ids are auto-increment integers, as by default.
 */
export function createV3Config(v3, dbConnectionOptions, { entityIdStrategy } = {}) {
    const { core, typeorm } = v3;
    const {
        DefaultJobQueuePlugin,
        DefaultSearchPlugin,
        PaymentMethodHandler,
        ShippingEligibilityChecker,
        LanguageCode,
        VendureEntity,
        Channel,
        PaymentMethod,
        Surcharge,
        ChannelService,
        EntityHydrator,
        OrderService,
        TransactionalConnection,
        VendurePlugin,
        idsAreEqual,
        isGraphQlErrorResult,
    } = core;

    // A plugin entity with a Channels join table, as many v3 plugins have. The v4 migration moves
    // such entities to Stores (`vendure-v4-entities.json`). The decorators are called as functions,
    // since this file is not compiled.
    class Supplier extends VendureEntity {}
    typeorm.Column({ type: 'varchar' })(Supplier.prototype, 'name');
    typeorm.Column({ type: 'varchar' })(Supplier.prototype, 'code');
    typeorm.ManyToMany(() => Channel)(Supplier.prototype, 'channels');
    typeorm.JoinTable()(Supplier.prototype, 'channels');
    typeorm.Entity()(Supplier);

    class SupplierPlugin {}
    VendurePlugin({ imports: [core.PluginCommonModule], entities: [Supplier] })(SupplierPlugin);

    const paymentHandler = new PaymentMethodHandler({
        code: PAYMENT_HANDLER_CODE,
        description: [{ languageCode: LanguageCode.en, value: 'Settles every payment' }],
        args: {},
        createPayment: (ctx, order, amount, args, metadata) => ({
            amount,
            state: 'Settled',
            transactionId: `${order.code}-${amount}`,
            metadata: metadata ?? {},
        }),
        settlePayment: () => ({ success: true }),
        createRefund: (ctx, input, amount) => ({ state: 'Settled', transactionId: `refund-${amount}` }),
    });

    let hydrator;
    // As the multivendor example plugin of v3: a ShippingMethod of a Seller (assigned to the default
    // Channel and the Seller's Channel) is eligible when a line is sold by that Seller.
    const sellerShippingChecker = new ShippingEligibilityChecker({
        code: SELLER_SHIPPING_CHECKER_CODE,
        description: [{ languageCode: LanguageCode.en, value: 'Lines of the Seller' }],
        args: {},
        init(injector) {
            hydrator = injector.get(EntityHydrator);
        },
        check: async (ctx, order, args, method) => {
            await hydrator.hydrate(ctx, method, { relations: ['channels'] });
            const sellerChannel = method.channels.find(c => c.code !== '__default_channel__');
            return !!sellerChannel && order.lines.some(l => idsAreEqual(l.sellerChannelId, sellerChannel.id));
        },
    });

    /**
     * The v3 multivendor example: a line is sold by the Seller of the variant's Channel whose
     * Seller is not the default one. The Order is split into one seller Order per Seller, which
     * gets a platform fee and a payment.
     */
    class SellerStrategy {
        init(injector) {
            this.hydrator = injector.get(EntityHydrator);
            this.channelService = injector.get(ChannelService);
            this.orderService = injector.get(OrderService);
            this.connection = injector.get(TransactionalConnection);
        }

        async setOrderLineSellerChannel(ctx, orderLine) {
            const defaultChannel = await this.channelService.getDefaultChannel();
            // Only the marketplace (the default Channel) sells for the Sellers
            if (!idsAreEqual(ctx.channelId, defaultChannel.id)) {
                return undefined;
            }
            await this.hydrator.hydrate(ctx, orderLine.productVariant, { relations: ['channels.seller'] });
            return orderLine.productVariant.channels.find(
                c => c.seller && !idsAreEqual(c.seller.id, defaultChannel.sellerId),
            );
        }

        async splitOrder(ctx, order) {
            const partial = new Map();
            for (const line of order.lines) {
                if (line.sellerChannelId) {
                    const contents = partial.get(String(line.sellerChannelId)) ?? {
                        channelId: line.sellerChannelId,
                        shippingLines: [],
                        lines: [],
                        state: 'ArrangingPayment',
                    };
                    contents.lines.push(line);
                    partial.set(String(line.sellerChannelId), contents);
                }
            }
            for (const contents of partial.values()) {
                const ids = new Set(contents.lines.map(l => String(l.shippingLineId)));
                contents.shippingLines = order.shippingLines.filter(s => ids.has(String(s.id)));
            }
            // In the order of the Seller Channels, so that the seller Orders get the same ids on
            // every database
            return [...partial.values()].sort((a, b) => compareIds(a.channelId, b.channelId));
        }

        async afterSellerOrdersCreated(ctx, aggregateOrder, sellerOrders) {
            const method = await this.connection.rawConnection
                .getRepository(PaymentMethod)
                .findOne({ where: { code: SELLER_PAYMENT_METHOD_CODE } });
            if (!method) {
                return;
            }
            for (const sellerOrder of sellerOrders) {
                const fee = Math.round(sellerOrder.totalWithTax * -0.1);
                sellerOrder.surcharges = [
                    await this.connection.getRepository(ctx, Surcharge).save(
                        new Surcharge({
                            taxLines: [],
                            sku: 'FEE',
                            description: 'Platform fee',
                            listPrice: fee,
                            listPriceIncludesTax: true,
                            order: sellerOrder,
                        }),
                    ),
                ];
                await this.orderService.applyPriceAdjustments(ctx, sellerOrder);
                const result = await this.orderService.addPaymentToOrder(ctx, sellerOrder.id, {
                    method: method.code,
                    metadata: { transfer_group: aggregateOrder.code },
                });
                if (isGraphQlErrorResult(result)) {
                    throw new Error(result.message);
                }
            }
        }
    }

    class SellerShippingLineAssignment {
        init(injector) {
            this.hydrator = injector.get(EntityHydrator);
        }

        async assignShippingLineToOrderLines(ctx, shippingLine, order) {
            await this.hydrator.hydrate(ctx, shippingLine, { relations: ['shippingMethod.channels'] });
            const sellerChannel = shippingLine.shippingMethod.channels.find(
                c => c.code !== '__default_channel__',
            );
            const lines = sellerChannel
                ? order.lines.filter(l => idsAreEqual(l.sellerChannelId, sellerChannel.id))
                : [];
            // A Store's own ShippingMethod ships the lines which no Seller sells
            return lines.length ? lines : order.lines.filter(l => !l.sellerChannelId);
        }
    }

    // Order codes in the order of creation, so that the codes are the same on every build
    let orderCount = 0;
    const orderCodeStrategy = {
        generate: () => `V3FX${String(++orderCount).padStart(5, '0')}`,
    };

    return {
        apiOptions: { port: 0, adminApiPath: 'admin-api', shopApiPath: 'shop-api' },
        authOptions: {
            tokenMethod: ['bearer', 'api-key'],
            superadminCredentials: { identifier: 'superadmin', password: 'superadmin' },
            requireVerification: false,
        },
        defaultChannelToken: 'v3fx-default',
        dbConnectionOptions,
        ...(entityIdStrategy === 'uuid'
            ? { entityOptions: { entityIdStrategy: new core.UuidIdStrategy() } }
            : {}),
        paymentOptions: { paymentMethodHandlers: [paymentHandler] },
        shippingOptions: {
            shippingEligibilityCheckers: [core.defaultShippingEligibilityChecker, sellerShippingChecker],
            shippingLineAssignmentStrategy: new SellerShippingLineAssignment(),
        },
        orderOptions: {
            orderSellerStrategy: new SellerStrategy(),
            orderCodeStrategy,
        },
        customFields,
        logger: new core.DefaultLogger({ level: core.LogLevel.Warn }),
        plugins: [
            DefaultJobQueuePlugin.init({ pollInterval: 200 }),
            DefaultSearchPlugin.init({ bufferUpdates: false, indexStockStatus: true }),
            SupplierPlugin,
        ],
    };
}
