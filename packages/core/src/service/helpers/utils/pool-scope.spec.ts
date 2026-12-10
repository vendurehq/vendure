import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import { Type } from '@vendure/common/lib/shared-types';
import { DataSource } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../../api/common/request-context';
import { ensureConfigLoaded } from '../../../config/config-helpers';
import { AutoIncrementIdStrategy } from '../../../config/entity/auto-increment-id-strategy';
import { initializeDataSource } from '../../../connection/initialize-data-source';
import { Channel } from '../../../entity/channel/channel.entity';
import { CustomerPool } from '../../../entity/customer-pool/customer-pool.entity';
import { Customer } from '../../../entity/customer/customer.entity';
import { coreEntitiesMap } from '../../../entity/entities';
import { registerPoolScopedEntity } from '../../../entity/pool/pool-scoped-registry';
import { setEntityIdStrategy } from '../../../entity/set-entity-id-strategy';
import { Store } from '../../../entity/store/store.entity';
import { searchIndexEntities } from '../../../plugin/default-search-plugin/entities/search-index-entities';

import { getActivePoolId, getReadPoolId, isInReadPool, isPoolScoped, restrictToReadPool } from './pool-scope';

class TestPoolRoot {}
class TestPoolRootSubclass extends TestPoolRoot {}
registerPoolScopedEntity(TestPoolRoot);

function metadata(target: any) {
    return {
        target,
        inheritanceTree: [target, Object.getPrototypeOf(target)].filter(t => t !== Function.prototype),
    } as any;
}

/** A global context is in the default Channel, and a Store has its Channel's id. */
function ctxWith(options: { store?: Store; isGlobal?: boolean; apiType?: 'admin' | 'shop' }) {
    return new RequestContext({
        apiType: options.apiType ?? 'admin',
        channel: new Channel({
            id: options.store?.id ?? 'T_2',
            code: options.isGlobal ? DEFAULT_CHANNEL_CODE : 'brand',
        }),
        store: options.store,
        isGlobal: options.isGlobal,
        isAuthorized: true,
        authorizedAsOwnerOnly: false,
    });
}

/** A connection whose Store rows have the given pools, and which holds the given pools. */
function connectionWith(opts: { storePoolId?: string; poolIds?: string[] }) {
    const findStore = vi.fn(async () =>
        opts.storePoolId ? { id: 'T_2', poolId: opts.storePoolId } : undefined,
    );
    const findPools = vi.fn(async () => (opts.poolIds ?? []).slice(0, 2).map(id => ({ id })));
    const connection = {
        getRepository: (_ctx: unknown, target: unknown) =>
            target === Store ? { findOne: findStore } : { find: findPools },
    } as any;
    return { connection, findStore, findPools };
}

describe('isPoolScoped()', () => {
    it('is true for a registered entity and its subclasses', () => {
        expect(isPoolScoped(metadata(TestPoolRoot))).toBe(true);
        expect(isPoolScoped(metadata(TestPoolRootSubclass))).toBe(true);
    });

    it('is false for other entities', () => {
        expect(isPoolScoped(metadata(class Other {}))).toBe(false);
    });
});

describe('getActivePoolId()', () => {
    it("is the pool of the context's Store, without a query", async () => {
        const { connection, findStore } = connectionWith({});
        const store = new Store({ id: 'T_2', poolId: 'P1', pool: new CustomerPool({ id: 'P1' }) });

        expect(await getActivePoolId(ctxWith({ store }), connection)).toBe('P1');
        expect(findStore).not.toHaveBeenCalled();
    });

    it('reads the pool of a Store which was built without it, once per context', async () => {
        const { connection, findStore } = connectionWith({ storePoolId: 'P2' });
        // Built from the Channel alone, as a RequestContext constructed by hand is
        const ctx = ctxWith({});

        expect(await getActivePoolId(ctx, connection)).toBe('P2');
        expect(await getActivePoolId(ctx, connection)).toBe('P2');
        expect(findStore).toHaveBeenCalledTimes(1);
    });

    it('uses the only pool in a context without a Store', async () => {
        const { connection } = connectionWith({ poolIds: ['P1'] });

        expect(await getActivePoolId(ctxWith({ isGlobal: true }), connection)).toBe('P1');
    });

    it('throws in a context without a Store when there are several pools', async () => {
        const { connection } = connectionWith({ poolIds: ['P1', 'P2'] });

        await expect(getActivePoolId(ctxWith({ isGlobal: true }), connection)).rejects.toThrow(
            'error.request-context-without-pool',
        );
    });
});

describe('getReadPoolId()', () => {
    const store = new Store({ id: 'T_2', poolId: 'P1' });

    it('reads every pool in a global admin context', async () => {
        const { connection } = connectionWith({});

        expect(await getReadPoolId(ctxWith({ store, isGlobal: true }), connection)).toBe(undefined);
    });

    it('reads its own pool in a global Shop API context', async () => {
        const { connection } = connectionWith({});

        expect(await getReadPoolId(ctxWith({ store, isGlobal: true, apiType: 'shop' }), connection)).toBe(
            'P1',
        );
    });

    it("reads the Store's pool in a Store context", async () => {
        const { connection } = connectionWith({});

        expect(await getReadPoolId(ctxWith({ store }), connection)).toBe('P1');
    });
});

describe('isInReadPool()', () => {
    const store = new Store({ id: 'T_2', poolId: 'P1' });

    it("is true for an entity of the Store's pool, and false for another pool", async () => {
        const { connection } = connectionWith({});
        const ctx = ctxWith({ store });

        expect(await isInReadPool(ctx, connection, { poolId: 'P1' })).toBe(true);
        expect(await isInReadPool(ctx, connection, { poolId: 'P2' })).toBe(false);
    });

    it('is true for any pool in a global admin context', async () => {
        const { connection } = connectionWith({});

        expect(
            await isInReadPool(ctxWith({ store, isGlobal: true }), connection, {
                poolId: 'P2',
            }),
        ).toBe(true);
    });
});

// The list filter and getReadPoolId() follow one rule. A context without a Store, such as one a job
// or plugin builds from a Channel alone, uses the only pool, as getActivePoolId() does.
describe('restrictToReadPool()', () => {
    let dataSource: DataSource;
    let firstPool: CustomerPool;

    beforeAll(async () => {
        await ensureConfigLoaded();
        const entities = [...Object.values(coreEntitiesMap), ...searchIndexEntities] as Array<Type<any>>;
        setEntityIdStrategy(new AutoIncrementIdStrategy(), entities);
        dataSource = await initializeDataSource({ type: 'sqljs', entities, synchronize: true });
        firstPool = await dataSource.getRepository(CustomerPool).save(new CustomerPool({ code: 'first' }));
        await dataSource.getRepository(Customer).save(
            new Customer({
                firstName: 'Ann',
                lastName: 'One',
                emailAddress: 'ann@example.com',
                poolId: firstPool.id,
            }),
        );
    });

    afterAll(async () => {
        await dataSource.destroy();
    });

    function namesIn(ctx: RequestContext) {
        const qb = dataSource.getRepository(Customer).createQueryBuilder('customer');
        return restrictToReadPool(qb, 'customer', ctx)
            .getMany()
            .then(customers => customers.map(c => c.firstName).sort());
    }

    // A Shop API context without a Store is limited to a pool
    it('uses the only pool in a context without a Store, as getReadPoolId() does', async () => {
        const ctx = new RequestContext({
            apiType: 'shop',
            channel: new Channel(),
            isAuthorized: true,
            authorizedAsOwnerOnly: false,
        });
        expect(ctx.store).toBeUndefined();
        expect(await namesIn(ctx)).toEqual(['Ann']);
        const { connection } = connectionWith({ poolIds: [String(firstPool.id)] });
        expect(await getReadPoolId(ctx, connection)).toBe(String(firstPool.id));
    });

    it('limits a context with a pool to that pool, and reads every pool in a global admin context', async () => {
        const second = await dataSource
            .getRepository(CustomerPool)
            .save(new CustomerPool({ code: 'second' }));
        await dataSource.getRepository(Customer).save(
            new Customer({
                firstName: 'Bea',
                lastName: 'Two',
                emailAddress: 'bea@example.com',
                poolId: second.id,
            }),
        );
        const inSecond = ctxWith({ store: new Store({ id: 'T_3', poolId: second.id }) });
        expect(await namesIn(inSecond)).toEqual(['Bea']);
        expect(await namesIn(ctxWith({ isGlobal: true }))).toEqual(['Ann', 'Bea']);
    });

    it('finds nothing in a context without a Store when there are several pools', async () => {
        const ctx = new RequestContext({
            apiType: 'shop',
            channel: new Channel(),
            isAuthorized: true,
            authorizedAsOwnerOnly: false,
        });
        expect(await namesIn(ctx)).toEqual([]);
    });
});
