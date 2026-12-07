import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';

import { ConfigModule } from '../config/config.module';
import { ConfigService } from '../config/config.service';
import { ConnectionModule } from '../connection/connection.module';
import { JobQueueModule } from '../job-queue/job-queue.module';
import { ProcessContext } from '../process-context/process-context';
import { ProcessContextModule } from '../process-context/process-context.module';
import { SettingsStoreService } from '../service/helpers/settings-store/settings-store.service';

import { ActivityCollector } from './collectors/activity.collector';
import { CloudReadinessCollector } from './collectors/cloud-readiness.collector';
import { ConfigCollector } from './collectors/config.collector';
import { DatabaseCollector } from './collectors/database.collector';
import { DeploymentCollector } from './collectors/deployment.collector';
import { FeaturesCollector } from './collectors/features.collector';
import { InstallationIdCollector } from './collectors/installation-id.collector';
import { PluginCollector } from './collectors/plugin.collector';
import { SystemInfoCollector } from './collectors/system-info.collector';
import { isTelemetryDisabled } from './helpers/is-telemetry-disabled.helper';
import { TelemetryService } from './telemetry.service';

/**
 * @description
 * The TelemetryModule provides anonymous usage data collection for Vendure.
 * It collects data on application startup and daily heartbeats, sending it
 * to the Vendure telemetry endpoint.
 *
 * **Privacy guarantees:**
 * - Installation ID is a random UUID
 * - Custom plugin and payment handler names are NOT collected
 * - Entity and activity counts use ranges, not exact numbers
 * - No PII or exact revenue/GMV data is collected (payment volume is a wide range)
 *
 * **Opt-out:**
 * Set `VENDURE_DISABLE_TELEMETRY=true` to disable.
 *
 * @docsCategory Telemetry
 * @since 3.6.0
 */
@Module({
    imports: [ProcessContextModule, ConfigModule, ConnectionModule, JobQueueModule],
    providers: [
        TelemetryService,
        SettingsStoreService,
        InstallationIdCollector,
        SystemInfoCollector,
        DatabaseCollector,
        PluginCollector,
        ConfigCollector,
        DeploymentCollector,
        FeaturesCollector,
        CloudReadinessCollector,
        ActivityCollector,
    ],
    exports: [TelemetryService],
})
export class TelemetryModule implements NestModule {
    constructor(
        private readonly configService: ConfigService,
        private readonly processContext: ProcessContext,
        private readonly activityCollector: ActivityCollector,
    ) {}

    configure(consumer: MiddlewareConsumer) {
        if (this.processContext.isWorker || isTelemetryDisabled()) {
            return;
        }
        const { shopApiPath, adminApiPath } = this.configService.apiOptions;
        if (shopApiPath) {
            consumer
                .apply((_req: unknown, _res: unknown, next: () => void) => {
                    this.activityCollector.recordShopApiRequest();
                    next();
                })
                .forRoutes(shopApiPath);
        }
        if (adminApiPath) {
            consumer
                .apply((_req: unknown, _res: unknown, next: () => void) => {
                    this.activityCollector.recordAdminApiRequest();
                    next();
                })
                .forRoutes(adminApiPath);
        }
    }
}
