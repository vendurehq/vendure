import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ConfigService } from '../../config/config.service';

import { CloudReadinessCollector } from './cloud-readiness.collector';

describe('CloudReadinessCollector', () => {
    let collector: CloudReadinessCollector;
    let mockConfigService: Record<string, any>;
    const originalEnv = { ...process.env };

    beforeEach(() => {
        delete process.env.VC_MANAGED_SEARCH;
        delete process.env.VC_DURABLE_EXECUTION_ADMITTED;

        class DefaultSearchPlugin {}
        class DashboardPlugin {}

        mockConfigService = {
            plugins: [DefaultSearchPlugin, DashboardPlugin],
            schedulerOptions: {
                tasks: [
                    { id: 'price-list-validity', options: { schedule: '* * * * *' } },
                    { id: 'sync-erp', options: { schedule: '*/10 * * * *' } },
                ],
            },
            dbConnectionOptions: {
                synchronize: false,
                migrations: [class M1 {}, class M2 {}],
            },
            logger: { constructor: { name: 'DefaultLogger' } },
            entityOptions: {
                metadataModifiers: [],
            },
            apiOptions: {
                middleware: [{ route: '/health', handler: () => undefined }],
            },
        };

        collector = new CloudReadinessCollector(mockConfigService as ConfigService);
    });

    afterEach(() => {
        process.env = { ...originalEnv };
    });

    it('collects core cloud readiness signals accurately', () => {
        const result = collector.collect(
            { npm: ['@vendure/core', '@vendure/dashboard'], customCount: 0 },
            ['@vendure/cloud'],
        );

        expect(result).toEqual({
            searchEngine: 'database',
            emailTransport: 'none',
            dashboardStack: 'v4-dashboard',
            customScheduledTaskCount: 1,
            minCustomScheduledTaskInterval: '5-15m',
            usesSynchronize: false,
            migrationCount: '1-100',
            hasCustomLogger: false,
            hasMetadataModifiers: false,
            middlewareCount: 1,
            usesDbos: false,
        });
    });

    it('detects EmailPlugin transport categories without importing email-plugin', () => {
        class EmailPlugin {
            static options: any = { transport: { type: 'smtp' } };
        }
        mockConfigService.plugins = [EmailPlugin];
        expect(collector.collect({ npm: [], customCount: 0 }).emailTransport).toBe('smtp');

        EmailPlugin.options = { devMode: true };
        expect(collector.collect({ npm: [], customCount: 0 }).emailTransport).toBe('dev-mode');

        EmailPlugin.options = { emailSender: { send: () => undefined }, transport: { type: 'smtp' } };
        expect(collector.collect({ npm: [], customCount: 0 }).emailTransport).toBe('custom-sender');

        class CloudEmailPlugin {}
        mockConfigService.plugins = [CloudEmailPlugin];
        expect(collector.collect({ npm: [], customCount: 0 }).emailTransport).toBe('managed');
    });

    it('detects Elasticsearch, Typesense, and Meilisearch engines', () => {
        class ElasticsearchPlugin {}
        mockConfigService.plugins = [ElasticsearchPlugin];
        expect(collector.collect({ npm: [], customCount: 0 }).searchEngine).toBe('elasticsearch');

        class AdvancedSearchPlugin {
            static options: any = { typeSenseClientOptions: {} };
        }
        mockConfigService.plugins = [AdvancedSearchPlugin];
        expect(collector.collect({ npm: [], customCount: 0 }).searchEngine).toBe('typesense');

        AdvancedSearchPlugin.options = { engine: 'database' };
        expect(collector.collect({ npm: [], customCount: 0 }).searchEngine).toBe('database');

        AdvancedSearchPlugin.options = { engine: 'meilisearch' };
        expect(collector.collect({ npm: [], customCount: 0 }).searchEngine).toBe('meilisearch');
    });

    it('detects legacy AdminUiPlugin, custom logger, synchronize, metadata modifiers, and DBOS', () => {
        class AdminUiPlugin {}
        mockConfigService.plugins = [AdminUiPlugin];
        mockConfigService.dbConnectionOptions = { synchronize: true, migrations: [] };
        mockConfigService.logger = { constructor: { name: 'PinoVendureLogger' } };
        mockConfigService.entityOptions = { metadataModifiers: [() => undefined] };

        const result = collector.collect(
            { npm: ['@vendure/admin-ui-plugin'], customCount: 0 },
            ['@dbos-inc/dbos-sdk'],
        );

        expect(result.dashboardStack).toBe('legacy-admin-ui');
        expect(result.usesSynchronize).toBe(true);
        expect(result.migrationCount).toBe('0');
        expect(result.hasCustomLogger).toBe(true);
        expect(result.hasMetadataModifiers).toBe(true);
        expect(result.usesDbos).toBe(true);
    });
});
