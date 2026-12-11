import { Injectable } from '@nestjs/common';

import { ConfigService } from '../../config/config.service';
import { isDynamicModule } from '../../plugin/plugin-metadata';
import { analyzeCustomScheduledTasks } from '../helpers/cron-interval.helper';
import { capSmallCount, toRangeBucket } from '../helpers/range-bucket.helper';
import { getStrategyName } from '../helpers/strategy-name.helper';
import { TelemetryCloudReadiness, TelemetryPluginInfo } from '../telemetry.types';

const ALLOWED_EMAIL_TRANSPORTS = new Set(['smtp', 'ses', 'sendmail', 'file', 'testing']);

/**
 * Collects Vendure Cloud readiness, sizing, and migration-blocker signals
 * from configuration and loaded plugins. Never executes database queries —
 * DB-derived storage/version fields are merged by TelemetryService.
 */
@Injectable()
export class CloudReadinessCollector {
    constructor(private readonly configService: ConfigService) {}

    collect(plugins: TelemetryPluginInfo, cloudHostPackages: string[] = []): TelemetryCloudReadiness {
        const pluginClasses = this.getPluginClasses();
        const pluginNames = new Set(pluginClasses.map(cls => cls.name));
        const npmSet = new Set([...plugins.npm, ...cloudHostPackages]);

        const { customCount, minInterval } = this.getCustomScheduledTaskSummary();

        return {
            searchEngine: this.detectSearchEngine(pluginClasses, pluginNames, npmSet),
            emailTransport: this.detectEmailTransport(pluginClasses, pluginNames),
            dashboardStack: this.detectDashboardStack(pluginNames, npmSet),
            customScheduledTaskCount: customCount,
            minCustomScheduledTaskInterval: minInterval,
            usesSynchronize: this.getUsesSynchronize(),
            migrationCount: this.getMigrationCount(),
            hasCustomLogger: this.getHasCustomLogger(),
            hasMetadataModifiers: this.getHasMetadataModifiers(),
            middlewareCount: this.getMiddlewareCount(),
            usesDbos: this.getUsesDbos(npmSet),
        };
    }

    private getPluginClasses(): Array<new (...args: any[]) => any> {
        try {
            const plugins = this.configService.plugins;
            if (!Array.isArray(plugins)) {
                return [];
            }
            const classes: Array<new (...args: any[]) => any> = [];
            for (const plugin of plugins) {
                const cls = isDynamicModule(plugin) ? plugin.module : plugin;
                if (typeof cls === 'function') {
                    classes.push(cls);
                }
            }
            return classes;
        } catch {
            return [];
        }
    }

    private detectSearchEngine(
        pluginClasses: Array<new (...args: any[]) => any>,
        pluginNames: Set<string>,
        npmSet: Set<string>,
    ): TelemetryCloudReadiness['searchEngine'] {
        try {
            if (
                pluginNames.has('ElasticsearchPlugin') ||
                npmSet.has('@vendure-community/elasticsearch-plugin') ||
                npmSet.has('@vendure/elasticsearch-plugin')
            ) {
                return 'elasticsearch';
            }

            // AdvancedSearchPlugin (Vendure Platform) supports typesense, meilisearch, or database
            const advancedSearch = pluginClasses.find(cls => cls.name === 'AdvancedSearchPlugin');
            if (advancedSearch) {
                return detectAdvancedSearchEngine((advancedSearch as any).options);
            }

            const engineFromPackages = detectSearchEngineFromPackages(npmSet);
            if (engineFromPackages) {
                return engineFromPackages;
            }

            if (pluginNames.has('DefaultSearchPlugin')) {
                return 'database';
            }

            return 'none';
        } catch {
            return undefined;
        }
    }

    private detectEmailTransport(
        pluginClasses: Array<new (...args: any[]) => any>,
        pluginNames: Set<string>,
    ): TelemetryCloudReadiness['emailTransport'] {
        try {
            if (pluginNames.has('CloudEmailPlugin')) {
                return 'managed';
            }

            const emailPlugin = pluginClasses.find(cls => cls.name === 'EmailPlugin');
            if (!emailPlugin) {
                return 'none';
            }

            const options = (emailPlugin as any).options;
            if (!options || typeof options !== 'object') {
                return 'custom';
            }
            if (options.devMode === true) {
                return 'dev-mode';
            }
            if (options.emailSender) {
                return 'custom-sender';
            }
            const transport = options.transport;
            if (transport && typeof transport === 'object' && typeof transport.type === 'string') {
                const normalized = transport.type.toLowerCase();
                if (ALLOWED_EMAIL_TRANSPORTS.has(normalized)) {
                    return normalized as TelemetryCloudReadiness['emailTransport'];
                }
            }
            return 'custom';
        } catch {
            return undefined;
        }
    }

    private detectDashboardStack(
        pluginNames: Set<string>,
        npmSet: Set<string>,
    ): TelemetryCloudReadiness['dashboardStack'] {
        try {
            if (
                pluginNames.has('DashboardPlugin') ||
                pluginNames.has('CloudDashboardPlugin') ||
                npmSet.has('@vendure/dashboard')
            ) {
                return 'v4-dashboard';
            }
            if (pluginNames.has('AdminUiPlugin') || npmSet.has('@vendure/admin-ui-plugin')) {
                return 'legacy-admin-ui';
            }
            return 'none';
        } catch {
            return undefined;
        }
    }

    private getCustomScheduledTaskSummary() {
        try {
            const tasks = this.configService.schedulerOptions?.tasks;
            if (!Array.isArray(tasks)) {
                return { customCount: 0, minInterval: 'none' as const };
            }
            return analyzeCustomScheduledTasks(tasks);
        } catch {
            return { customCount: 0, minInterval: 'none' as const };
        }
    }

    private getUsesSynchronize(): boolean | undefined {
        try {
            return Boolean(
                (this.configService.dbConnectionOptions as { synchronize?: unknown })?.synchronize,
            );
        } catch {
            return undefined;
        }
    }

    private getMigrationCount(): TelemetryCloudReadiness['migrationCount'] {
        try {
            const migrations = (this.configService.dbConnectionOptions as { migrations?: unknown })
                ?.migrations;
            if (Array.isArray(migrations)) {
                return toRangeBucket(migrations.length);
            }
            if (migrations && typeof migrations === 'object') {
                return toRangeBucket(Object.keys(migrations).length);
            }
            return '0';
        } catch {
            return undefined;
        }
    }

    private getHasCustomLogger(): boolean | undefined {
        try {
            const name = getStrategyName(this.configService.logger);
            if (name === 'unknown') {
                return undefined;
            }
            return name !== 'DefaultLogger' && name !== 'NoopLogger';
        } catch {
            return undefined;
        }
    }

    private getHasMetadataModifiers(): boolean | undefined {
        try {
            const modifiers = this.configService.entityOptions?.metadataModifiers;
            return Array.isArray(modifiers) && modifiers.length > 0;
        } catch {
            return undefined;
        }
    }

    private getMiddlewareCount(): number | undefined {
        try {
            const middleware = this.configService.apiOptions?.middleware;
            return Array.isArray(middleware) ? capSmallCount(middleware.length) : 0;
        } catch {
            return undefined;
        }
    }

    private getUsesDbos(npmSet: Set<string>): boolean {
        try {
            return npmSet.has('@dbos-inc/dbos-sdk') || process.env.VC_DURABLE_EXECUTION_ADMITTED === 'true';
        } catch {
            return false;
        }
    }
}

function detectAdvancedSearchEngine(opts: any): TelemetryCloudReadiness['searchEngine'] {
    const engine = typeof opts?.engine === 'string' ? opts.engine.toLowerCase() : undefined;
    if (engine === 'database') {
        return 'database';
    }
    if (engine === 'meilisearch' || opts?.meilisearchClientOptions) {
        return 'meilisearch';
    }
    if (
        engine === 'typesense' ||
        opts?.typeSenseClientOptions ||
        opts?.typesenseClientOptions ||
        process.env.VC_MANAGED_SEARCH === 'granted'
    ) {
        return 'typesense';
    }
    return 'custom';
}

const SEARCH_ENGINE_PACKAGE_HINTS: Array<{ hint: string; engine: TelemetryCloudReadiness['searchEngine'] }> =
    [
        { hint: 'typesense', engine: 'typesense' },
        { hint: 'meilisearch', engine: 'meilisearch' },
        { hint: 'elasticsearch', engine: 'elasticsearch' },
        { hint: 'algolia', engine: 'custom' },
    ];

function detectSearchEngineFromPackages(
    npmSet: Set<string>,
): TelemetryCloudReadiness['searchEngine'] | undefined {
    for (const pkg of npmSet) {
        const match = SEARCH_ENGINE_PACKAGE_HINTS.find(({ hint }) => pkg.includes(hint));
        if (match) {
            return match.engine;
        }
    }
    return undefined;
}
