import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import {
    DeepPartial,
    EntityId,
    ID,
    Market,
    Order,
    PaymentMethod,
    PluginCommonModule,
    Promotion,
    SalesChannel,
    Seller,
    ShippingMethod,
    Store,
    StoreService,
    TransactionalConnection,
    VendureConfig,
    VendureEntity,
    VendurePlugin,
    Zone,
} from '@vendure/core';
import { V3_DEFAULT_CHANNEL_CODE } from '@vendure/core/dist/migration-utils/v3-channels';
import { TestServer } from '@vendure/testing';
import gql from 'graphql-tag';
import {
    Column,
    DataSource,
    Entity,
    EntityManager,
    Index,
    JoinColumn,
    ManyToOne,
    QueryRunner,
} from 'typeorm';

// Vendure v4 has no Channel entity. A migration test needs the v3 tables which it had: the
// `channel` table, and the tables of the Channels of Orders, Promotions, ShippingMethods and
// PaymentMethods. These entities recreate them, with the columns and keys of v3, so that the
// schema synchronization of a test server creates them. The other v3 tables of Channel
// assignments are created by the rewind helpers in `e2e/utils`.

/**
 * A row of the v3 `channel` table. Its Store has its id, code and SalesChannel token.
 */
@Entity('channel')
export class V3ChannelEntity extends VendureEntity {
    constructor(input?: DeepPartial<V3ChannelEntity>) {
        super(input);
    }

    @Column({ unique: true })
    code: string;

    @Column({ unique: true })
    token: string;

    @Column({ default: '', nullable: true })
    description: string;

    @Index()
    @ManyToOne(type => Seller)
    seller?: Seller;

    @EntityId({ nullable: true })
    sellerId?: ID | null;

    @Column('varchar') defaultLanguageCode: LanguageCode;

    @Column({ type: 'simple-array', nullable: true })
    availableLanguageCodes: LanguageCode[];

    @Index()
    @ManyToOne(type => Zone)
    defaultTaxZone: Zone;

    @Index()
    @ManyToOne(type => Zone)
    defaultShippingZone: Zone;

    @Column('varchar')
    defaultCurrencyCode: CurrencyCode;

    @Column({ type: 'simple-array', nullable: true })
    availableCurrencyCodes: CurrencyCode[];

    @Column({ default: true })
    trackInventory: boolean;

    @Column({ default: 0 })
    outOfStockThreshold: number;

    @Column() pricesIncludeTax: boolean;

    @Column({ type: 'varchar', nullable: true })
    taxCountryCode: string | null;
}

/** The v3 `order_channels_channel` table. */
@Entity('order_channels_channel')
export class V3OrderChannel {
    @EntityId({ primary: true })
    orderId: ID;

    @EntityId({ primary: true })
    channelId: ID;

    @Index()
    @ManyToOne(type => Order, { onDelete: 'CASCADE', onUpdate: 'CASCADE' })
    @JoinColumn()
    order: Order;

    @Index()
    @ManyToOne(type => V3ChannelEntity, { onDelete: 'CASCADE', onUpdate: 'CASCADE' })
    @JoinColumn()
    channel: V3ChannelEntity;
}

/** The v3 `promotion_channels_channel` table. */
@Entity('promotion_channels_channel')
export class V3PromotionChannel {
    @EntityId({ primary: true })
    promotionId: ID;

    @EntityId({ primary: true })
    channelId: ID;

    @Index()
    @ManyToOne(type => Promotion, { onDelete: 'CASCADE', onUpdate: 'CASCADE' })
    @JoinColumn()
    promotion: Promotion;

    @Index()
    @ManyToOne(type => V3ChannelEntity, { onDelete: 'CASCADE' })
    @JoinColumn()
    channel: V3ChannelEntity;
}

/** The v3 `shipping_method_channels_channel` table. */
@Entity('shipping_method_channels_channel')
export class V3ShippingMethodChannel {
    @EntityId({ primary: true })
    shippingMethodId: ID;

    @EntityId({ primary: true })
    channelId: ID;

    @Index()
    @ManyToOne(type => ShippingMethod, { onDelete: 'CASCADE', onUpdate: 'CASCADE' })
    @JoinColumn()
    shippingMethod: ShippingMethod;

    @Index()
    @ManyToOne(type => V3ChannelEntity, { onDelete: 'CASCADE' })
    @JoinColumn()
    channel: V3ChannelEntity;
}

/** The v3 `payment_method_channels_channel` table. */
@Entity('payment_method_channels_channel')
export class V3PaymentMethodChannel {
    @EntityId({ primary: true })
    paymentMethodId: ID;

    @EntityId({ primary: true })
    channelId: ID;

    @Index()
    @ManyToOne(type => PaymentMethod, { onDelete: 'CASCADE', onUpdate: 'CASCADE' })
    @JoinColumn()
    paymentMethod: PaymentMethod;

    @Index()
    @ManyToOne(type => V3ChannelEntity, { onDelete: 'CASCADE' })
    @JoinColumn()
    channel: V3ChannelEntity;
}

/**
 * The GraphQL type of a v3 Channel, for a relation custom field whose entity is
 * {@link V3ChannelEntity} (`graphQLType: 'V3FixtureChannel'`).
 */
const v3ChannelSchema = gql`
    type V3FixtureChannel {
        id: ID!
        code: String!
        token: String!
    }
`;

/**
 * Creates the v3 Channel tables (see {@link V3ChannelEntity}) on a test server. A migration test
 * adds it to the config of its server.
 */
@VendurePlugin({
    imports: [PluginCommonModule],
    entities: [
        V3ChannelEntity,
        V3OrderChannel,
        V3PromotionChannel,
        V3ShippingMethodChannel,
        V3PaymentMethodChannel,
    ],
    adminApiExtensions: { schema: v3ChannelSchema },
    shopApiExtensions: { schema: v3ChannelSchema },
})
export class V3ChannelTablesPlugin {}

/** The config with {@link V3ChannelTablesPlugin} added to its plugins. */
export function withV3ChannelTables<T extends VendureConfig>(config: T): T {
    return { ...config, plugins: [...(config.plugins ?? []), V3ChannelTablesPlugin] };
}

const assignmentEntities = new Map<unknown, { entity: new () => unknown; idProperty: string }>([
    [Order, { entity: V3OrderChannel, idProperty: 'orderId' }],
    [Promotion, { entity: V3PromotionChannel, idProperty: 'promotionId' }],
    [ShippingMethod, { entity: V3ShippingMethodChannel, idProperty: 'shippingMethodId' }],
    [PaymentMethod, { entity: V3PaymentMethodChannel, idProperty: 'paymentMethodId' }],
]);

/** An id as the Admin API gives it (`T_1`), or as the database has it. */
function decodeId(id: ID): ID {
    return typeof id === 'string' ? id.replace(/^T_/, '') : id;
}

/**
 * Adds the v3 Channel row of an Order, Promotion, ShippingMethod or PaymentMethod, if it is
 * missing. v4 writes no such rows, so a fixture writes the rows which a v3 database has.
 */
export async function addV3ChannelRow(
    connection: TransactionalConnection | DataSource,
    entity: typeof Order | typeof Promotion | typeof ShippingMethod | typeof PaymentMethod,
    entityId: ID,
    channelId: ID,
) {
    const dataSource = connection instanceof DataSource ? connection : connection.rawConnection;
    const assignment = assignmentEntities.get(entity);
    if (!assignment) {
        throw new Error(`${entity.name} has no v3 Channel table`);
    }
    await dataSource
        .createQueryBuilder()
        .insert()
        .into(assignment.entity)
        .values({ [assignment.idProperty]: decodeId(entityId), channelId: decodeId(channelId) })
        .orIgnore()
        .execute();
}

/**
 * Writes the v3 `channel` row of a Store: the Channel which the Store mirrored before v4, with
 * the Store's id, code and default SalesChannel token, and the settings of its default Market.
 * Its currencies are those of the Store's Markets. Does nothing if the row exists.
 */
export async function writeV3ChannelOfStore(
    manager: EntityManager,
    storeId: ID,
    options: { sellerId?: ID | null } = {},
): Promise<void> {
    const id = decodeId(storeId);
    if (await manager.getRepository(V3ChannelEntity).exists({ where: { id } })) {
        return;
    }
    const store = await manager.getRepository(Store).findOneOrFail({ where: { id } });
    const markets = await manager
        .getRepository(Market)
        .find({ where: { storeId: id }, order: { id: 'ASC' } });
    const market = markets.find(m => String(m.id) === String(store.defaultMarketId));
    const salesChannel = await manager
        .getRepository(SalesChannel)
        .findOne({ where: { id: store.defaultSalesChannelId ?? undefined } });
    if (!market || !salesChannel) {
        throw new Error(`The Store ${String(id)} has no default Market or SalesChannel`);
    }
    await manager.getRepository(V3ChannelEntity).insert({
        id,
        code: store.code,
        token: salesChannel.token,
        sellerId: options.sellerId == null ? null : decodeId(options.sellerId),
        defaultLanguageCode: market.defaultLanguageCode,
        availableLanguageCodes: market.availableLanguageCodes,
        defaultCurrencyCode: market.currencyCode,
        availableCurrencyCodes: [
            market.currencyCode,
            ...markets.filter(m => m !== market).map(m => m.currencyCode),
        ].filter((code, index, all) => all.indexOf(code) === index),
        pricesIncludeTax: market.pricesIncludeTax,
        taxCountryCode: market.taxCountryCode,
        trackInventory: store.trackInventory,
        outOfStockThreshold: store.outOfStockThreshold,
        defaultTaxZone: market.defaultTaxZoneId == null ? undefined : { id: market.defaultTaxZoneId },
        defaultShippingZone:
            market.defaultShippingZoneId == null ? undefined : { id: market.defaultShippingZoneId },
    });
    await syncIdSequence(manager);
}

/**
 * Writes the default Channel of a v3 database: the `channel` row of the first Store, with the code
 * `__default_channel__` and the first Seller. The first Store, its default Market and its default
 * SalesChannel take that code too, as the Store which mirrored the default Channel had it.
 * Does nothing if the row exists. Returns the id of the default Channel.
 */
export async function writeV3DefaultChannel(server: TestServer): Promise<ID> {
    const dataSource = server.app.get(TransactionalConnection).rawConnection;
    const id = await dataSource.transaction(async manager => {
        const [store] = await manager.getRepository(Store).find({ order: { id: 'ASC' }, take: 1 });
        if (!store) {
            throw new Error('There is no Store to write the default Channel of');
        }
        const [seller] = await manager.getRepository(Seller).find({ order: { id: 'ASC' }, take: 1 });
        await manager.getRepository(Store).update(store.id, { code: V3_DEFAULT_CHANNEL_CODE });
        if (store.defaultMarketId != null) {
            await manager
                .getRepository(Market)
                .update(store.defaultMarketId, { code: V3_DEFAULT_CHANNEL_CODE });
        }
        if (store.defaultSalesChannelId != null) {
            await manager
                .getRepository(SalesChannel)
                .update(store.defaultSalesChannelId, { code: V3_DEFAULT_CHANNEL_CODE });
        }
        await writeV3ChannelOfStore(manager, store.id, { sellerId: seller?.id });
        return store.id;
    });
    server.app.get(StoreService).clearStoreCaches();
    return id;
}

/**
 * Gives every Order which has no v3 Channel row the rows which v3 gave it: the Channel of its
 * Store, and the default Channel. A seller Order gets those of its aggregate Order, as v3 put it in
 * the Channels of the aggregate Order. Call it while the Orders still have their Store.
 */
export async function writeV3OrderChannelRows(dataSource: DataSource): Promise<void> {
    const esc = (name: string) => dataSource.driver.escape(name);
    const orderTable = esc(dataSource.getMetadata(Order).tablePath);
    const channelTable = esc(dataSource.getMetadata(V3ChannelEntity).tablePath);
    const rowTable = esc(dataSource.getMetadata(V3OrderChannel).tablePath);
    const missing = `NOT EXISTS (SELECT 1 FROM ${rowTable} oc WHERE oc.${esc('orderId')} = o.${esc('id')})`;
    const orders: Array<{ id: ID; storeId: ID | null }> = await dataSource.query(
        `SELECT o.${esc('id')} AS ${esc('id')}, COALESCE(a.${esc('storeId')}, o.${esc('storeId')}) AS ${esc('storeId')}
         FROM ${orderTable} o
         LEFT JOIN ${orderTable} a ON a.${esc('id')} = o.${esc('aggregateOrderId')}
         WHERE ${missing}`,
    );
    if (!orders.length) {
        return;
    }
    const [defaultChannel]: Array<{ id: ID }> = await dataSource.query(
        `SELECT ${esc('id')} AS ${esc('id')} FROM ${channelTable} WHERE ${esc('code')} = '${V3_DEFAULT_CHANNEL_CODE}'`,
    );
    for (const order of orders) {
        for (const channelId of [order.storeId, defaultChannel?.id]) {
            if (channelId != null) {
                await addV3ChannelRow(dataSource, Order, order.id, channelId);
            }
        }
    }
}

/**
 * On Postgres, a row which is inserted with its id does not move the sequence of the id column on,
 * so the next insert without an id would get a taken id.
 */
async function syncIdSequence(manager: EntityManager) {
    const metadata = manager.connection.getMetadata(V3ChannelEntity);
    const idColumn = metadata.primaryColumns[0];
    if (manager.connection.options.type !== 'postgres' || idColumn.generationStrategy !== 'increment') {
        return;
    }
    const table = manager.connection.driver.escape(metadata.tablePath);
    await manager.query(
        `SELECT setval(pg_get_serial_sequence('${metadata.tablePath}', 'id'), (SELECT MAX(${manager.connection.driver.escape('id')}) FROM ${table}))`,
    );
}

/**
 * Empties the v3 assignment tables of Orders, Promotions, ShippingMethods and PaymentMethods, which
 * `removeLegacyChannelTables()` drops on a database upgraded from v3. Here the fixture's entities
 * map them, so the call keeps them, and their rows would otherwise follow the merged rows.
 */
export async function clearV3AssignmentTables(queryRunner: QueryRunner): Promise<void> {
    for (const entity of [
        V3OrderChannel,
        V3PromotionChannel,
        V3ShippingMethodChannel,
        V3PaymentMethodChannel,
    ]) {
        await queryRunner.manager.createQueryBuilder().delete().from(entity).execute();
    }
}
