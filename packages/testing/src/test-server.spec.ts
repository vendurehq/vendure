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
