import { INestApplicationContext } from '@nestjs/common';
import {
    Buyer,
    BuyerVisibilityResult,
    BuyerVisibilityService,
    BuyerVisibilityStrategy,
    ConfigService,
    DeepPartial,
    EntityId,
    ID,
    PluginCommonModule,
    RequestContext,
    RequestContextService,
    TransactionalConnection,
    VendureEntity,
    VendurePlugin,
} from '@vendure/core';
import { Column, Entity, Index } from 'typeorm';

/**
 * A row of the membership table of the {@link TestSearchVisibilityStrategy}: the variant is visible
 * to a buyer with the key.
 */
@Entity()
@Index('IDX_test_search_visibility_key_variant', ['key', 'variantId'])
// The search's EXISTS looks a variant's keys up by the variant
@Index('IDX_test_search_visibility_variant_key', ['variantId', 'key'])
export class TestSearchVisibilityMember extends VendureEntity {
    constructor(input?: DeepPartial<TestSearchVisibilityMember>) {
        super(input);
    }

    @Column() key: string;

    @EntityId() variantId: ID;
}

/**
 * Restricts the Customers given to {@link TestSearchVisibilityPlugin.restrictCustomer} to their
 * configured keys (or `keys: []` when restricted to no variants), and leaves everyone else
 * unrestricted.
 */
export class TestSearchVisibilityStrategy implements BuyerVisibilityStrategy {
    readonly code = 'test-search-visibility';

    async getVisibility(
        _ctx: RequestContext,
        input: { buyer: Buyer },
    ): Promise<BuyerVisibilityResult> {
        const customerId = await input.buyer.getCustomerId();
        const keys = customerId != null ? TestSearchVisibilityPlugin.keys.get(String(customerId)) : undefined;
        return keys != null
            ? { unrestricted: false, keys: keys.map(key => ({ key, version: '1' })) }
            : { unrestricted: true };
    }

    getMembership() {
        return { entity: TestSearchVisibilityMember, keyColumn: 'key', variantIdColumn: 'variantId' };
    }
}

/**
 * A buyer visibility for the search tests: a Customer restricted to a list of variants sees only them.
 */
@VendurePlugin({
    imports: [PluginCommonModule],
    entities: [TestSearchVisibilityMember],
    configuration: config => {
        config.catalogOptions.buyerVisibilityStrategies.push(new TestSearchVisibilityStrategy());
        return config;
    },
})
export class TestSearchVisibilityPlugin {
    /** The visibility keys of each restricted Customer, by Customer id */
    static keys = new Map<string, string[]>();

    /**
     * Restricts the Customer to the variants, until the returned function is called.
     * Passing an empty list restricts the Customer with `keys: []` (exercising the empty-keys branch).
     */
    static async restrictCustomer(
        app: INestApplicationContext,
        customerId: string,
        variantIds: string[],
    ): Promise<() => Promise<void>> {
        // The ids are the API's, so they are decoded to the database's
        const decode = (apiId: string) =>
            app.get(ConfigService).entityOptions.entityIdStrategy?.decodeId(apiId) ?? apiId;
        const id = String(decode(customerId));
        const key = `customer-${id}`;
        const repository = app
            .get(TransactionalConnection)
            .rawConnection.getRepository(TestSearchVisibilityMember);
        const ctx = await app.get(RequestContextService).create({ apiType: 'admin' });
        // The keys of a buyer are cached, so a change clears the cache, as a plugin does
        const invalidate = () => app.get(BuyerVisibilityService).invalidate(ctx);
        if (variantIds.length > 0) {
            await repository.save(
                variantIds.map(
                    variantId => new TestSearchVisibilityMember({ key, variantId: decode(variantId) }),
                ),
            );
            this.keys.set(id, [key]);
        } else {
            this.keys.set(id, []);
        }
        await invalidate();
        return async () => {
            this.keys.delete(id);
            await repository.delete({ key });
            await invalidate();
        };
    }
}
