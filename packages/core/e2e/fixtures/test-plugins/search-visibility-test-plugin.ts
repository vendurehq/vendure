import { INestApplicationContext } from '@nestjs/common';
import {
    BuyerVisibilityResult,
    BuyerVisibilityService,
    BuyerVisibilityStrategy,
    ConfigService,
    DeepPartial,
    EntityId,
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
 * Restricts the Users given to {@link TestSearchVisibilityPlugin.restrictUser} to one key each, and
 * leaves everyone else unrestricted.
 */
export class TestSearchVisibilityStrategy implements BuyerVisibilityStrategy {
    readonly code = 'test-search-visibility';

    getVisibility(ctx: RequestContext): Promise<BuyerVisibilityResult> {
        const key = ctx.activeUserId != null && TestSearchVisibilityPlugin.keys.get(String(ctx.activeUserId));
        return Promise.resolve(
            key ? { unrestricted: false, keys: [{ key, version: '1' }] } : { unrestricted: true },
        );
    }

    getMembership() {
        return { entity: TestSearchVisibilityMember, keyColumn: 'key', variantIdColumn: 'variantId' };
    }
}

/**
 * A buyer visibility for the search tests: a User restricted to a list of variants sees only them.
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
    /** The visibility key of each restricted User, by User id */
    static keys = new Map<string, string>();

    /**
     * Restricts the User to the variants, until the returned function is called.
     */
    static async restrictUser(
        app: INestApplicationContext,
        userId: string,
        variantIds: string[],
    ): Promise<() => Promise<void>> {
        // The ids are the API's, so they are decoded to the database's
        const decode = (apiId: string) =>
            app.get(ConfigService).entityOptions.entityIdStrategy?.decodeId(apiId) ?? apiId;
        const id = String(decode(userId));
        const key = `user-${id}`;
        const repository = app
            .get(TransactionalConnection)
            .rawConnection.getRepository(TestSearchVisibilityMember);
        const ctx = await app.get(RequestContextService).create({ apiType: 'admin' });
        // The keys of a buyer are cached, so a change clears the cache, as a plugin does
        const invalidate = () => app.get(BuyerVisibilityService).invalidate(ctx);
        await repository.save(
            variantIds.map(
                variantId => new TestSearchVisibilityMember({ key, variantId: decode(variantId) }),
            ),
        );
        this.keys.set(id, key);
        await invalidate();
        return async () => {
            this.keys.delete(id);
            await repository.delete({ key });
            await invalidate();
        };
    }
}
