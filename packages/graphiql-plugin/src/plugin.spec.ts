/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Logger, PluginCommonModule, ProcessContext } from '@vendure/core';
import { TestingLogger } from '@vendure/testing';
import fs from 'fs';
import { afterEach, beforeEach, describe, expect, it, Mock, vi } from 'vitest';

import { PLUGIN_INIT_OPTIONS } from './constants';
import { GraphiQLService } from './graphiql.service';
import { GraphiqlPlugin } from './plugin';
import { GraphiqlPluginOptions } from './types';

// Use this type instead of NestJS's MiddlewareConsumer which is not exported
interface MockMiddlewareConsumer {
    apply: Mock;
    forRoutes: Mock;
}

describe('GraphiQLPlugin', () => {
    let moduleRef: TestingModule;
    let testingLogger: TestingLogger<Mock>;

    beforeEach(() => {
        testingLogger = new TestingLogger<Mock>((...args) => vi.fn(...args));
    });

    afterEach(async () => {
        if (moduleRef) {
            await moduleRef.close();
        }
    });

    async function createPlugin(options?: Partial<GraphiqlPluginOptions>, isServer = true) {
        const plugin = GraphiqlPlugin.init(options);
        moduleRef = await Test.createTestingModule({
            imports: [
                TypeOrmModule.forRoot({
                    type: 'sqljs',
                    retryAttempts: 0,
                }),
                PluginCommonModule,
            ],
            providers: [
                GraphiQLService,
                {
                    provide: PLUGIN_INIT_OPTIONS,
                    useValue: GraphiqlPlugin.options,
                },
                {
                    provide: ProcessContext,
                    useValue: {
                        isServer,
                    },
                },
                plugin,
            ],
        }).compile();

        Logger.useLogger(testingLogger);
        moduleRef.useLogger(new Logger());

        return moduleRef.get(plugin);
    }

    describe('initialization', () => {
        it('should initialize with default options', async () => {
            const plugin = await createPlugin();
            expect(plugin).toBeDefined();
            expect(GraphiqlPlugin.options.route).toBe('graphiql');
        });

        it('should initialize with custom route', async () => {
            const plugin = await createPlugin({ route: 'custom-graphiql' });
            expect(plugin).toBeDefined();
            expect(GraphiqlPlugin.options.route).toBe('custom-graphiql');
        });
    });

    describe('configure middleware', () => {
        it('should not configure middleware if not running in server', async () => {
            const plugin = await createPlugin(undefined, false);
            const consumer = createMockConsumer();

            plugin.configure(consumer);

            expect(consumer.apply).not.toHaveBeenCalled();
        });

        it('should configure middleware for admin and shop routes', async () => {
            const plugin = await createPlugin();
            const consumer = createMockConsumer();

            plugin.configure(consumer);

            // Should register middleware for admin and shop routes, plus assets route
            expect(consumer.apply).toHaveBeenCalledTimes(3);
            expect(consumer.forRoutes).toHaveBeenCalledWith('/graphiql/admin');
            expect(consumer.forRoutes).toHaveBeenCalledWith('/graphiql/shop');
            expect(consumer.forRoutes).toHaveBeenCalledWith('/graphiql/assets/*path');
        });

        it('should serve the assets under a custom route', async () => {
            const plugin = await createPlugin({ route: '/tools/graphiql/' });
            const consumer = createMockConsumer();

            plugin.configure(consumer);

            expect(consumer.forRoutes).toHaveBeenCalledWith('/tools/graphiql/admin');
            expect(consumer.forRoutes).toHaveBeenCalledWith('/tools/graphiql/shop');
            expect(consumer.forRoutes).toHaveBeenCalledWith('/tools/graphiql/assets/*path');
        });

        it('should mount at the site root when the route is "/"', async () => {
            const plugin = await createPlugin({ route: '/' });
            const consumer = createMockConsumer();

            plugin.configure(consumer);

            expect(consumer.forRoutes).toHaveBeenCalledWith('/admin');
            expect(consumer.forRoutes).toHaveBeenCalledWith('/shop');
            expect(consumer.forRoutes).toHaveBeenCalledWith('/assets/*path');
        });
    });

    describe('served HTML', () => {
        const builtHtml =
            '<html><head><script type="module" crossorigin src="./assets/index-abc.js"></script>' +
            '<link rel="stylesheet" crossorigin href="./assets/index-abc.css"></head><body></body></html>';

        function render(plugin: GraphiqlPlugin, assetsPrefix: string): string {
            const existsSyncSpy = vi.spyOn(fs, 'existsSync').mockReturnValue(true);
            const readFileSyncSpy = vi.spyOn(fs, 'readFileSync').mockReturnValue(builtHtml);
            const res = { send: vi.fn(), status: vi.fn().mockReturnThis() };
            try {
                (plugin as any).createStaticServer(assetsPrefix)({}, res);
            } finally {
                existsSyncSpy.mockRestore();
                readFileSyncSpy.mockRestore();
            }
            expect(res.status).not.toHaveBeenCalled();
            return res.send.mock.calls[0][0];
        }

        it('should point the asset URLs at the configured route', async () => {
            const plugin = await createPlugin({ route: 'tools/graphiql' });

            const html = render(plugin, '/tools/graphiql/assets/');

            expect(html).toContain('src="/tools/graphiql/assets/index-abc.js"');
            expect(html).toContain('href="/tools/graphiql/assets/index-abc.css"');
            expect(html).not.toContain('./assets/');
        });

        it('should use a single leading slash for an empty route', async () => {
            const plugin = await createPlugin({ route: '/' });

            const html = render(plugin, '/assets/');

            expect(html).toContain('src="/assets/index-abc.js"');
            expect(html).not.toContain('//assets/');
        });

        it('should inject relative API URLs', async () => {
            const plugin = await createPlugin();

            const html = render(plugin, '/graphiql/assets/');

            expect(html).toContain('adminApiUrl: "/admin-api"');
            expect(html).toContain('shopApiUrl: "/shop-api"');
        });

        it('should respond with status 500 when the built page is missing', async () => {
            const plugin = await createPlugin();
            const existsSyncSpy = vi.spyOn(fs, 'existsSync').mockReturnValue(false);
            const res = { send: vi.fn(), status: vi.fn().mockReturnThis() };

            (plugin as any).createStaticServer('/graphiql/assets/')({}, res);
            existsSyncSpy.mockRestore();

            expect(res.status).toHaveBeenCalledWith(500);
            expect(res.send).toHaveBeenCalledWith('An error occurred while rendering GraphiQL');
        });
    });
});

// Helper functions
function createMockConsumer(): MockMiddlewareConsumer {
    return {
        apply: vi.fn().mockReturnThis(),
        forRoutes: vi.fn().mockReturnThis(),
    };
}
