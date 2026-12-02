import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RequestContextScope } from '../../../api/common/request-context';
import { Logger } from '../../../config/logger/vendure-logger';
import { Channel } from '../../../entity/channel/channel.entity';
import { Market } from '../../../entity/market/market.entity';
import { SalesChannel } from '../../../entity/sales-channel/sales-channel.entity';
import { Store } from '../../../entity/store/store.entity';

import { RequestContextService } from './request-context.service';

/**
 * The single-Store rule: a context which names no Store gets the only Store. With several Stores,
 * it falls back to the default Channel's Store, a deprecated path which is logged once.
 */
describe('RequestContextService single-Store rule', () => {
    const defaultChannel = new Channel({
        id: 1,
        code: DEFAULT_CHANNEL_CODE,
        token: 'default-token',
        defaultLanguageCode: LanguageCode.de,
        defaultCurrencyCode: CurrencyCode.EUR,
        availableCurrencyCodes: [CurrencyCode.EUR],
    });
    const secondChannel = new Channel({
        id: 2,
        code: 'second',
        token: 'second-token',
        defaultLanguageCode: LanguageCode.fr,
        defaultCurrencyCode: CurrencyCode.EUR,
        availableCurrencyCodes: [CurrencyCode.EUR],
    });

    let storeCount: number;
    let channelService: any;
    let service: RequestContextService;
    let warn: ReturnType<typeof vi.spyOn>;

    function mirror(channel: Channel): RequestContextScope {
        return {
            market: new Market({ id: channel.id, storeId: channel.id, code: channel.code }),
            salesChannel: new SalesChannel({ id: channel.id, storeId: channel.id, code: channel.code }),
            store: new Store({
                id: channel.id,
                code: channel.code,
                defaultLanguageCode: channel.defaultLanguageCode,
            }),
        };
    }

    function request(token?: string) {
        return { query: {}, headers: token ? { 'vendure-token': token } : {} } as any;
    }

    beforeEach(() => {
        storeCount = 1;
        channelService = {
            getStoreCount: vi.fn(() => Promise.resolve(storeCount)),
            getDefaultChannel: vi.fn(() => Promise.resolve(defaultChannel)),
            getChannelFromToken: vi.fn((token: string) =>
                Promise.resolve(token === 'second-token' ? secondChannel : defaultChannel),
            ),
            getStoreMirror: vi.fn((_ctx: unknown, id: number) =>
                Promise.resolve(mirror(id === 2 ? secondChannel : defaultChannel)),
            ),
        };
        const configService = {
            defaultLanguageCode: LanguageCode.en,
            apiOptions: { channelTokenKey: 'vendure-token' },
        };
        service = new RequestContextService(channelService, configService as any, {} as any);
        warn = vi.spyOn(Logger, 'warn').mockImplementation(() => undefined);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    describe('with one Store', () => {
        it('create() without a Channel gives a global context with the Store', async () => {
            const ctx = await service.create({ apiType: 'admin' });
            expect(ctx.isGlobal).toBe(true);
            expect(ctx.storeId).toBe(1);
            expect(ctx.languageCode).toBe(LanguageCode.de);
            expect(warn).not.toHaveBeenCalled();
        });

        it('create() with isGlobal gives the Store too', async () => {
            const ctx = await service.create({ apiType: 'admin', isGlobal: true });
            expect(ctx.isGlobal).toBe(true);
            expect(ctx.storeId).toBe(1);
            expect(ctx.languageCode).toBe(LanguageCode.de);
        });

        it('a request without a token gives a global context with the Store', async () => {
            const ctx = await service.fromRequest(request());
            expect(ctx.isGlobal).toBe(true);
            expect(ctx.storeId).toBe(1);
            expect(warn).not.toHaveBeenCalled();
        });
    });

    describe('with several Stores', () => {
        beforeEach(() => {
            storeCount = 2;
        });

        it('create() without a Channel falls back to the default Channel and logs it once', async () => {
            const first = await service.create({ apiType: 'admin' });
            await service.create({ apiType: 'admin' });
            expect(first.isGlobal).toBe(true);
            expect(first.storeId).toBe(1);
            expect(warn).toHaveBeenCalledTimes(1);
            expect(warn.mock.calls[0][0]).toContain('isGlobal: true');
        });

        it('create() with isGlobal has no Store, and its accessors name the Store header', async () => {
            const ctx = await service.create({ apiType: 'admin', isGlobal: true });
            expect(ctx.isGlobal).toBe(true);
            expect(ctx.store).toBeUndefined();
            expect(ctx.languageCode).toBe(LanguageCode.en);
            expect(() => ctx.storeId).toThrow('error.request-context-global-without-store');
            expect(warn).not.toHaveBeenCalled();
        });

        it('create() rejects isGlobal with a non-default Channel', async () => {
            await expect(
                service.create({ apiType: 'admin', isGlobal: true, channelOrToken: secondChannel }),
            ).rejects.toThrow('error.global-context-in-non-default-channel');
            await expect(
                service.create({ apiType: 'admin', isGlobal: true, channelOrToken: 'second-token' }),
            ).rejects.toThrow('error.global-context-in-non-default-channel');
            expect(channelService.getStoreMirror).not.toHaveBeenCalled();
        });

        it('create() with a Channel uses its Store without logging', async () => {
            const ctx = await service.create({ apiType: 'admin', channelOrToken: secondChannel });
            expect(ctx.isGlobal).toBe(false);
            expect(ctx.storeId).toBe(2);
            expect(ctx.languageCode).toBe(LanguageCode.fr);
            expect(channelService.getStoreCount).not.toHaveBeenCalled();
            expect(warn).not.toHaveBeenCalled();
        });

        it('a request without a token falls back to the default Channel and logs the header', async () => {
            const ctx = await service.fromRequest(request());
            await service.fromRequest(request());
            expect(ctx.isGlobal).toBe(true);
            expect(ctx.storeId).toBe(1);
            expect(warn).toHaveBeenCalledTimes(1);
            expect(warn.mock.calls[0][0]).toContain('"vendure-token" header');
        });

        it('a request with a token uses its Store without counting the Stores', async () => {
            const ctx = await service.fromRequest(request('second-token'));
            expect(ctx.isGlobal).toBe(false);
            expect(ctx.storeId).toBe(2);
            expect(channelService.getStoreCount).not.toHaveBeenCalled();
        });
    });
});
