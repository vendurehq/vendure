import {
    BuyerTargetKey,
    BuyerTargetService,
    BuyerVisibilityResult,
    BuyerVisibilityStrategy,
    DeepPartial,
    EntityId,
    ID,
    Injector,
    PluginCommonModule,
    ProductVariant,
    PUBLIC_BUYER_TARGET_TYPE,
    RequestContext,
    TransactionalConnection,
    VariantComponent,
    VariantComponentStrategy,
    VendureEntity,
    VendurePlugin,
} from '@vendure/core';
import { Column, Entity, Index } from 'typeorm';

/**
 * A buyer visibility catalog for the B2B scenario, restricting designated SKUs
 * (e.g. OEM / private-label items) to targeted CustomerGroups or Customers.
 */
@Entity()
export class B2bTradeCatalog extends VendureEntity {
    constructor(input?: DeepPartial<B2bTradeCatalog>) {
        super(input);
    }

    @EntityId()
    storeId: ID;

    @Column()
    name: string;

    @Column('simple-json')
    targets: BuyerTargetKey[];

    @Column({ default: 1 })
    version: number;
}

@Entity()
@Index(['catalogKey', 'productVariantId'])
export class B2bTradeCatalogVariant extends VendureEntity {
    constructor(input?: DeepPartial<B2bTradeCatalogVariant>) {
        super(input);
    }

    @Column()
    catalogKey: string;

    @Index()
    @EntityId()
    productVariantId: ID;
}

/**
 * Defines kit components for ProductVariants so orders create real OrderLineGroups.
 */
@Entity()
@Index(['kitVariantId', 'componentVariantId'], { unique: true })
export class B2bKitComponent extends VendureEntity {
    constructor(input?: DeepPartial<B2bKitComponent>) {
        super(input);
    }

    @Index()
    @EntityId()
    kitVariantId: ID;

    @Index()
    @EntityId()
    componentVariantId: ID;

    @Column()
    quantity: number;
}

export class B2bTradeCatalogVisibilityStrategy implements BuyerVisibilityStrategy {
    readonly code = 'b2b-trade-catalog';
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
        const catalogs = await this.connection.getRepository(ctx, B2bTradeCatalog).find({
            where: { storeId },
        });
        if (!catalogs.length) {
            return { unrestricted: true };
        }
        const buyerKeys = new Set(
            (await this.buyerTargetService.getTargetKeys(ctx, input.buyer))
                .filter(key => key.type !== PUBLIC_BUYER_TARGET_TYPE)
                .map(key => `${key.type}:${key.targetId}`),
        );
        const own = catalogs.filter(c => c.targets.some(t => buyerKeys.has(`${t.type}:${t.targetId}`)));
        const publicCatalogs = catalogs.filter(c => c.targets.some(t => t.type === PUBLIC_BUYER_TARGET_TYPE));
        const visible = own.length ? [...publicCatalogs, ...own] : publicCatalogs;
        if (!visible.length) {
            return { unrestricted: false, keys: [] };
        }
        return {
            unrestricted: false,
            keys: visible.map(c => ({ key: String(c.id), version: String(c.version) })),
        };
    }

    getMembership() {
        return {
            entity: B2bTradeCatalogVariant,
            keyColumn: 'catalogKey',
            variantIdColumn: 'productVariantId',
        };
    }
}

export class B2bKitVariantComponentStrategy implements VariantComponentStrategy {
    private connection: TransactionalConnection;

    init(injector: Injector) {
        this.connection = injector.get(TransactionalConnection);
    }

    async getComponents(ctx: RequestContext, productVariant: ProductVariant): Promise<VariantComponent[]> {
        const rows = await this.connection.getRepository(ctx, B2bKitComponent).find({
            where: { kitVariantId: productVariant.id },
        });
        if (!rows.length) {
            return [{ productVariantId: productVariant.id, quantity: 1 }];
        }
        return rows.map(row => ({
            productVariantId: row.componentVariantId,
            quantity: row.quantity,
        }));
    }

    async getVariantsUsingComponents(ctx: RequestContext, componentVariantIds: ID[]): Promise<ID[]> {
        if (!componentVariantIds.length) {
            return [];
        }
        const rows = await this.connection
            .getRepository(ctx, B2bKitComponent)
            .createQueryBuilder('kit')
            .select('DISTINCT kit.kitVariantId', 'kitVariantId')
            .where('kit.componentVariantId IN (:...ids)', { ids: componentVariantIds })
            .getRawMany<{ kitVariantId: ID }>();
        return rows.map(r => r.kitVariantId);
    }
}

@VendurePlugin({
    imports: [PluginCommonModule],
    entities: [B2bTradeCatalog, B2bTradeCatalogVariant, B2bKitComponent],
    configuration: config => {
        config.catalogOptions.buyerVisibilityStrategies.push(new B2bTradeCatalogVisibilityStrategy());
        config.catalogOptions.variantComponentStrategy = new B2bKitVariantComponentStrategy();
        return config;
    },
})
export class B2bScenarioPlugin {}
