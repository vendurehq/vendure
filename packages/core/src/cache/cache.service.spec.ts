import { JsonCompatible } from '@vendure/common/lib/shared-types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfigService } from '../config/config.service';
import { Logger } from '../config/logger/vendure-logger';
import { CacheStrategy, SetCacheKeyOptions } from '../config/system/cache-strategy';
import { InMemoryCacheStrategy } from '../config/system/in-memory-cache-strategy';

import { CacheService } from './cache.service';

class NamespacedCacheStrategy extends InMemoryCacheStrategy {
    get<T extends JsonCompatible<T>>(key: string) {
        return super.get<T>(`custom:${key}`);
    }

    set<T extends JsonCompatible<T>>(key: string, value: T, options?: SetCacheKeyOptions) {
        return super.set(`custom:${key}`, value, options);
    }

    delete(key: string) {
        return super.delete(`custom:${key}`);
    }
}

function createService(cacheStrategy: CacheStrategy) {
    return new CacheService({ systemOptions: { cacheStrategy } } as ConfigService);
}

describe('CacheService guarded writes', () => {
    let strategy: CacheStrategy;
    let service: CacheService;
    let setSpy: ReturnType<typeof vi.fn>;
    let errorSpy: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        setSpy = vi.fn().mockResolvedValue(undefined);
        strategy = {
            get: vi.fn().mockResolvedValue(undefined),
            set: setSpy,
            delete: vi.fn().mockResolvedValue(undefined),
            invalidateTags: vi.fn().mockResolvedValue(undefined),
        };
        service = createService(strategy);
        errorSpy = vi.fn(() => undefined);
        vi.spyOn(Logger, 'error').mockImplementation(errorSpy);
    });

    afterEach(() => vi.restoreAllMocks());

    it('does not manufacture an unsafe fallback for unsupported strategies', async () => {
        expect(await service.prepareWrite('session')).toBeUndefined();
        expect(setSpy).not.toHaveBeenCalled();
    });

    it('preserves guarded writes for an unchanged backend subclass', async () => {
        class Unchanged extends InMemoryCacheStrategy {}
        service = createService(new Unchanged());
        const refill = await service.prepareWrite<number>('session');

        expect(await refill?.set(123)).toBe(true);
        expect(await service.get('session')).toBe(123);
    });

    it('declines inherited preparation after namespacing overrides while preserving ordinary operations', async () => {
        const prepare = vi.spyOn(InMemoryCacheStrategy.prototype, 'prepareWrite');
        service = createService(new NamespacedCacheStrategy());

        expect(await service.prepareWrite('session')).toBeUndefined();
        expect(prepare).not.toHaveBeenCalled();
        await service.set('session', 123);
        expect(await service.get('session')).toBe(123);
        await service.delete('session');
        expect(await service.get('session')).toBeUndefined();
    });

    it('declines inherited preparation when an invalidation override depends on visible payloads', async () => {
        class DeleteIfPresent extends InMemoryCacheStrategy {
            async delete(key: string) {
                if ((await this.get(key)) !== undefined) {
                    await super.delete(key);
                }
            }
        }
        service = createService(new DeleteIfPresent());

        expect(await service.prepareWrite('session')).toBeUndefined();
        await service.set('session', 123);
        await service.delete('session');
        expect(await service.get('session')).toBeUndefined();
    });

    it('uses the same key for an explicitly opted-in namespaced refill and invalidation', async () => {
        class Audited extends NamespacedCacheStrategy {
            prepareWrite<T extends JsonCompatible<T>>(key: string, options?: SetCacheKeyOptions) {
                return super.prepareWrite<T>(`custom:${key}`, options);
            }
        }
        service = createService(new Audited());
        const revoked = await service.prepareWrite<number>('session');
        await service.delete('session');

        expect(await revoked?.set(1)).toBe(false);
        const current = await service.prepareWrite<number>('session');
        expect(await current?.set(123)).toBe(true);
        expect(await service.get('session')).toBe(123);
    });

    it('keeps guarded writes usable through a thin instrumentation proxy', async () => {
        class Instrumented extends InMemoryCacheStrategy {}
        const backend = new Proxy(new Instrumented(), {
            get(target, property, receiver) {
                const value = Reflect.get(target, property, receiver);
                return typeof value === 'function' ? value.bind(receiver) : value;
            },
        });
        service = createService(backend);
        const refill = await service.prepareWrite<number>('session', { tags: ['sessions'] });

        expect(await refill?.set(123)).toBe(true);
        expect(await service.get('session')).toBe(123);
        await service.invalidateTags(['sessions']);
        expect(await service.get('session')).toBeUndefined();
    });

    it('does not publish unconditionally when the backend rejects a reserved write', async () => {
        strategy.prepareWrite = vi.fn().mockResolvedValue({ set: vi.fn().mockResolvedValue(false) });
        const refill = await service.prepareWrite<number>('session');

        expect(await refill?.set(123)).toBe(false);
        expect(setSpy).not.toHaveBeenCalled();
        expect(errorSpy).not.toHaveBeenCalled();
    });

    it('logs preparation errors and returns no publication permission', async () => {
        const error = new Error('cache unavailable');
        strategy.prepareWrite = vi.fn().mockRejectedValue(error);

        expect(await service.prepareWrite('session')).toBeUndefined();
        expect(errorSpy).toHaveBeenCalledWith(
            'Could not reserve key [session] in CacheService',
            undefined,
            error.stack,
        );
        expect(setSpy).not.toHaveBeenCalled();
    });

    it('also handles backend rejections which are not Error objects', async () => {
        strategy.prepareWrite = vi.fn().mockRejectedValue(null);
        expect(await service.prepareWrite('session')).toBeUndefined();

        strategy.prepareWrite = vi.fn().mockResolvedValue({ set: vi.fn().mockRejectedValue(null) });
        const refill = await service.prepareWrite<number>('session');
        expect(await refill?.set(123)).toBe(false);
    });

    it('handles a preparation rejection after its caller stops waiting', async () => {
        let reject!: (error: Error) => void;
        strategy.prepareWrite = vi.fn().mockImplementation(() => new Promise((_, fail) => (reject = fail)));
        const pending = service.prepareWrite('session');
        await Promise.race([pending, Promise.resolve(undefined)]);

        const error = new Error('late preparation failure');
        reject(error);
        expect(await pending).toBeUndefined();
        expect(errorSpy).toHaveBeenCalledWith(
            'Could not reserve key [session] in CacheService',
            undefined,
            error.stack,
        );
    });

    it('logs a publication rejection even after its caller stops waiting', async () => {
        let reject!: (error: Error) => void;
        strategy.prepareWrite = vi.fn().mockResolvedValue({
            set: () => new Promise<boolean>((_, fail) => (reject = fail)),
        });
        const refill = await service.prepareWrite<number>('session');
        const pending = refill?.set(123);
        await Promise.race([pending, Promise.resolve(undefined)]);

        const error = new Error('late publication failure');
        reject(error);
        expect(await pending).toBe(false);
        expect(errorSpy).toHaveBeenCalledWith(
            'Could not publish reserved key [session] in CacheService',
            undefined,
            error.stack,
        );
        expect(setSpy).not.toHaveBeenCalled();
    });
});
