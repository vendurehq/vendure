import { describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../../api/common/request-context';
import { RequestContextCacheService } from '../../../cache/request-context-cache.service';
import { Asset } from '../../../entity/asset/asset.entity';
import { Seller } from '../../../entity/seller/seller.entity';

import { EntityLoaderService } from './entity-loader.service';

describe('EntityLoaderService', () => {
    function setup(found: Seller[]) {
        const find = vi.fn().mockResolvedValue(found);
        const connection = { getRepository: vi.fn(() => ({ find })) };
        const service = new EntityLoaderService(connection as any, new RequestContextCacheService());
        return { find, connection, service };
    }

    it('fetches the ids of one tick with one query and maps them by id', async () => {
        const { find, service } = setup([new Seller({ id: 1 }), new Seller({ id: 3 })]);
        const ctx = {} as RequestContext;

        const [a, b, c] = await Promise.all([
            service.byId(ctx, Seller).load(1),
            service.byId(ctx, Seller).load('2'),
            service.byId(ctx, Seller).load(3),
        ]);

        expect(a?.id).toBe(1);
        expect(b).toBeUndefined();
        expect(c?.id).toBe(3);
        expect(find).toHaveBeenCalledTimes(1);
    });

    it('serves a repeated id from the cache of the request', async () => {
        const { find, service } = setup([new Seller({ id: 1 })]);
        const ctx = {} as RequestContext;

        await service.byId(ctx, Seller).load(1);
        await service.byId(ctx, Seller).load(1);
        await service.byId(ctx, Seller).load('1');

        expect(find).toHaveBeenCalledTimes(1);
    });

    it('keeps a loader per entity and per option set, and per request', async () => {
        const { find, service } = setup([new Seller({ id: 1 })]);
        const ctx = {} as RequestContext;

        await service.byId(ctx, Seller).load(1);
        await service.byId(ctx, Seller, { withDeleted: true }).load(1);
        await service.byId(ctx, Seller, { relations: { channels: true } as any }).load(1);
        await service.byId(ctx, Asset).load(1);
        await service.byId({} as RequestContext, Seller).load(1);

        expect(find).toHaveBeenCalledTimes(5);
        expect(find.mock.calls[1][0]).toMatchObject({ withDeleted: true });
        expect(find.mock.calls[0][0].withDeleted).toBeUndefined();
    });

    it('shares a loader between relation trees that differ only in key order', async () => {
        const { find, service } = setup([new Seller({ id: 1 })]);
        const ctx = {} as RequestContext;

        await service.byId(ctx, Seller, { relations: { a: true, b: { c: true, d: true } } as any }).load(1);
        await service.byId(ctx, Seller, { relations: { b: { d: true, c: true }, a: true } as any }).load(1);

        expect(find).toHaveBeenCalledTimes(1);
    });

    it('keeps apart two entity classes with the same name', async () => {
        const { find, service } = setup([new Seller({ id: 1 })]);
        const ctx = {} as RequestContext;
        const Other = { [Seller.name]: class extends Seller {} }[Seller.name];

        await service.byId(ctx, Seller).load(1);
        await service.byId(ctx, Other).load(1);

        expect(find).toHaveBeenCalledTimes(2);
    });
});
