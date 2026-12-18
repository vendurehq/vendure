import { VendureConfig } from '@vendure/core';
import { describe, expect, it, vi } from 'vitest';

import { registerInitializer } from './initializers/initializers';
import { TestDbInitializer } from './initializers/test-db-initializer';
import { TestServer } from './test-server';
import { TestServerOptions } from './types';

describe('TestServer.init()', () => {
    const initializer = {
        init: vi.fn(),
        populate: vi.fn(),
        destroy: vi.fn(),
    } satisfies TestDbInitializer<any>;

    async function initServer(options: Partial<TestServerOptions>) {
        registerInitializer('sqljs', initializer);
        const server = new TestServer({
            apiOptions: { port: 0 },
            dbConnectionOptions: { type: 'sqljs' },
        } as Required<VendureConfig>);
        vi.spyOn(server, 'bootstrap').mockResolvedValue();
        await server.init({ initialData: {} as TestServerOptions['initialData'], ...options });
    }

    it('names the database after the calling file by default', async () => {
        await initServer({});

        expect(initializer.init).toHaveBeenLastCalledWith(__filename, { type: 'sqljs' });
    });

    it('names the database after the databaseName option', async () => {
        await initServer({ databaseName: 'my_database' });

        expect(initializer.init).toHaveBeenLastCalledWith('my_database', { type: 'sqljs' });
    });
});

describe('TestServer.bootstrap()', () => {
    function fakeApp(port: number) {
        const configService = { apiOptions: { port: 0 } };
        return {
            getHttpServer: () => ({ address: () => ({ port }) }),
            get: () => configService,
            configService,
        };
    }

    it('listens on the port from the operating system and keeps it on a restart', async () => {
        const config = { apiOptions: { port: 0 } } as Required<VendureConfig>;
        const server = new TestServer(config);
        const first = fakeApp(41234);
        const bootstrapForTesting = vi
            .spyOn(server as any, 'bootstrapForTesting')
            .mockResolvedValueOnce(first)
            .mockResolvedValueOnce(fakeApp(41234));

        await server.bootstrap();

        expect(bootstrapForTesting.mock.calls[0][0]).toMatchObject({ apiOptions: { port: 0 } });
        expect(config.apiOptions.port).toBe(41234);
        expect(first.configService.apiOptions.port).toBe(41234);

        await server.bootstrap();

        expect(bootstrapForTesting.mock.calls[1][0]).toMatchObject({ apiOptions: { port: 41234 } });
    });
});
