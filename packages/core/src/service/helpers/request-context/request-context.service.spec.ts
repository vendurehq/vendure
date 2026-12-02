import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import { describe, expect, it, vi } from 'vitest';

import { RequestContext, RequestContextScope } from '../../../api/common/request-context';
import { Channel } from '../../../entity/channel/channel.entity';
import { CustomerPool } from '../../../entity/customer-pool/customer-pool.entity';
import { Market } from '../../../entity/market/market.entity';
import { SalesChannel } from '../../../entity/sales-channel/sales-channel.entity';
import { Store } from '../../../entity/store/store.entity';

import { RequestContextService } from './request-context.service';

const channel = new Channel({
    id: '1',
    code: 'channel-1',
    token: 'token-1',
    defaultLanguageCode: LanguageCode.en,
    defaultCurrencyCode: CurrencyCode.EUR,
    availableCurrencyCodes: [CurrencyCode.EUR],
    pricesIncludeTax: false,
});

function fullMirror(): Required<RequestContextScope> {
    return {
        store: new Store({
            id: '1',
            code: 'channel-1',
            defaultLanguageCode: LanguageCode.de,
            pool: new CustomerPool({ id: 'P1', code: 'default' }),
            poolId: 'P1',
            customFields: { brand: 'acme' },
        }),
        market: new Market({ id: '1', storeId: '1', code: 'channel-1', currencyCode: CurrencyCode.EUR }),
        salesChannel: new SalesChannel({ id: '1', storeId: '1', code: 'channel-1', token: 'token-1' }),
    };
}

function createService(mirror: RequestContextScope) {
    const channelService = {
        getDefaultChannel: vi.fn(() => Promise.resolve(channel)),
        getChannelFromToken: vi.fn(() => Promise.resolve(channel)),
        getStoreMirror: vi.fn(() => Promise.resolve(mirror)),
    };
    const configService = { defaultLanguageCode: LanguageCode.fr, apiOptions: { channelTokenKey: 'vt' } };
    const service = new RequestContextService(channelService as any, configService as any, {} as any);
    return { service, channelService };
}

describe('RequestContextService', () => {
    describe('create()', () => {
        it('fills the scope from the mirror', async () => {
            const { service } = createService(fullMirror());
            const ctx = await service.create({ apiType: 'admin' });
            expect(ctx.storeId).toBe('1');
            expect(ctx.pool?.code).toBe('default');
            expect(ctx.languageCode).toBe(LanguageCode.de);
            expect(ctx.isGlobal).toBe(false);
        });

        it('looks the mirror up through the given context, so it sees its transaction', async () => {
            const { service, channelService } = createService(fullMirror());
            const callerCtx = RequestContext.empty();
            await service.create({ apiType: 'admin', ctx: callerCtx });
            expect(channelService.getStoreMirror).toHaveBeenCalledWith(callerCtx, '1');
        });

        it('gives a global context no scope and the config default language', async () => {
            const { service, channelService } = createService(fullMirror());
            const ctx = await service.create({ apiType: 'admin', isGlobal: true });
            expect(ctx.isGlobal).toBe(true);
            expect(ctx.store).toBeUndefined();
            expect(ctx.languageCode).toBe(LanguageCode.fr);
            expect(channelService.getStoreMirror).not.toHaveBeenCalled();
        });

        // A Channel with an id but no mirror is a data error, which a fallback would hide
        it('throws when the Channel has no mirror', async () => {
            const { service } = createService({});
            await expect(service.create({ apiType: 'admin' })).rejects.toThrow(
                'error.store-mirror-not-found',
            );
        });

        it('throws when part of the mirror is missing', async () => {
            const { store, market } = fullMirror();
            const { service } = createService({ store, market });
            await expect(service.create({ apiType: 'admin' })).rejects.toThrow(
                'error.store-mirror-not-found',
            );
        });
    });

    describe('fromRequest()', () => {
        it('throws when the Channel has no mirror', async () => {
            const { service } = createService({});
            await expect(service.fromRequest({ query: {}, headers: {} } as any)).rejects.toThrow(
                'error.store-mirror-not-found',
            );
        });
    });

    describe('deserialize()', () => {
        function serialized(options: Partial<ConstructorParameters<typeof RequestContext>[0]> = {}) {
            const ctx = new RequestContext({
                apiType: 'admin',
                channel,
                ...fullMirror(),
                isAuthorized: true,
                authorizedAsOwnerOnly: false,
                ...options,
            });
            return JSON.parse(JSON.stringify(ctx.serialize()));
        }

        it('loads the full rows of the serialized scope', async () => {
            const { service, channelService } = createService(fullMirror());
            const ctx = await service.deserialize(serialized());
            expect(channelService.getStoreMirror).toHaveBeenCalledWith(expect.anything(), '1');
            expect(ctx.store?.customFields).toEqual({ brand: 'acme' });
            expect(ctx.salesChannel?.token).toBe('token-1');
            expect(ctx.pool?.code).toBe('default');
        });

        it('loads the full rows of a context serialized before the scope fields existed', async () => {
            const { service } = createService(fullMirror());
            const data = serialized();
            for (const key of ['_store', '_market', '_salesChannel', '_isGlobal']) {
                delete data[key];
            }
            const ctx = await service.deserialize(data);
            expect(ctx.storeId).toBe('1');
            expect(ctx.pool?.code).toBe('default');
        });

        it('keeps the language and currency the job was enqueued in', async () => {
            const { service } = createService(fullMirror());
            const ctx = await service.deserialize(
                serialized({ languageCode: LanguageCode.fr, currencyCode: CurrencyCode.USD }),
            );
            expect(ctx.storeId).toBe('1');
            expect(ctx.store?.customFields).toEqual({ brand: 'acme' });
            expect(ctx.languageCode).toBe(LanguageCode.fr);
            expect(ctx.currencyCode).toBe(CurrencyCode.USD);
        });

        it('keeps the serialized columns when the mirror is missing', async () => {
            const { service } = createService({});
            const ctx = await service.deserialize(serialized());
            expect(ctx.storeId).toBe('1');
            expect(ctx.salesChannel?.token).toBeUndefined();
        });

        it('gives a global context no scope', async () => {
            const { service, channelService } = createService(fullMirror());
            const ctx = await service.deserialize(serialized({ isGlobal: true, store: undefined }));
            expect(ctx.store).toBeUndefined();
            expect(channelService.getStoreMirror).not.toHaveBeenCalled();
        });
    });
});
