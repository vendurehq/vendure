import { Injectable, OnApplicationBootstrap, OnApplicationShutdown, Optional } from '@nestjs/common';

import { ProcessContext } from '../process-context/process-context';
import { VENDURE_VERSION } from '../version';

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
import { isConsoleLinkedProject, isPaymentVolumeTelemetryDisabled } from './helpers/payment-volume.helper';
import {
    KnownPsp,
    SendReason,
    TelemetryCloudReadiness,
    TelemetryPayload,
    TelemetryPaymentMetrics,
} from './telemetry.types';

const TELEMETRY_ENDPOINT = 'https://telemetry.vendure.io/api/v1/collect';
const TELEMETRY_TIMEOUT_MS = 5000;
const TELEMETRY_SCHEMA_VERSION = 3;
const STARTUP_DELAY_MS = 5000;
const HEARTBEAT_INTERVAL_MS = 24 * 60 * 60 * 1000;
// Up to one hour of random jitter is added to each heartbeat delay so that a
// fleet of servers restarted together does not fire their daily heartbeats at
// the same instant (which would spike load on the telemetry endpoint).
const HEARTBEAT_MAX_JITTER_MS = 60 * 60 * 1000;

/**
 * @description
 * The TelemetryService collects anonymous usage data from Vendure applications and
 * sends it to the Vendure telemetry endpoint. This data helps the Vendure team
 * understand how the framework is being used and prioritize development efforts.
 *
 * **Timing:**
 * An initial event is sent shortly after startup, and a further "heartbeat" event
 * is then sent roughly every 24 hours for as long as the server is running.
 *
 * **What is collected:**
 * Version and runtime information (Vendure/Node versions, platform, JS runtime,
 * package manager, module format, CPU/memory shape and process RSS bucket),
 * database type/major version and bucketed storage sizes, plugin package names
 * (custom plugin names are never collected), range-bucketed entity counts
 * including indexed 30-day order lifecycle counts, internationalization and
 * allowlisted currency breadth, deployment/cloud detection (including Vendure
 * Cloud and coarse macro-region), cloud readiness signals, privacy-safe payment
 * capability and allowlisted PSP signals (an annualised payment volume range,
 * never exact GMV, AOV, or decline/refund rates), lightweight 24-hour API/job activity buckets, and a configuration
 * summary reduced to booleans, enums and strategy/customization indicators.
 * See the Telemetry guide for the full, authoritative list.
 *
 * **Privacy guarantees:**
 * - Installation ID is a random UUID, not derived from any system information
 * - Custom plugin names and custom payment handler names are NOT collected (only counts)
 * - Entity and activity counts use ranges, not exact numbers (except capped small config tables)
 * - Payment volume is only sent as a wide range, never for Console-linked projects, and has its own opt-out
 * - No PII (no hostnames, IPs, user data), no exact revenue/GMV/AOV, secrets, credentials or file paths
 * - Custom strategy class names are never sent (only the config paths that were customized)
 * - All failures are silently ignored
 *
 * **Opt-out:**
 * Set the environment variable `VENDURE_DISABLE_TELEMETRY=true` to disable telemetry.
 *
 * **CI environments:**
 * Telemetry is automatically disabled in CI environments.
 *
 * @docsCategory Telemetry
 * @since 3.6.0
 */
@Injectable()
export class TelemetryService implements OnApplicationBootstrap, OnApplicationShutdown {
    private delayTimeout: ReturnType<typeof setTimeout> | undefined;
    private heartbeatTimeout: ReturnType<typeof setTimeout> | undefined;
    private hasBootstrapped = false;

    constructor(
        private readonly processContext: ProcessContext,
        private readonly installationIdCollector: InstallationIdCollector,
        private readonly systemInfoCollector: SystemInfoCollector,
        private readonly databaseCollector: DatabaseCollector,
        private readonly pluginCollector: PluginCollector,
        private readonly configCollector: ConfigCollector,
        private readonly deploymentCollector: DeploymentCollector,
        private readonly featuresCollector: FeaturesCollector,
        @Optional() private readonly cloudReadinessCollector?: CloudReadinessCollector,
        @Optional() private readonly activityCollector?: ActivityCollector,
    ) {}

    onApplicationBootstrap() {
        if (this.hasBootstrapped) {
            return;
        }

        // Skip if worker process - only run from server
        if (this.processContext.isWorker) {
            return;
        }

        // Skip if disabled or CI environment
        if (isTelemetryDisabled()) {
            return;
        }

        this.hasBootstrapped = true;

        // Delay telemetry collection to allow user bootstrap code to complete
        // This ensures JobQueueService.start() has been called (if it will be)
        // before we check worker mode
        this.delayTimeout = setTimeout(() => {
            this.delayTimeout = undefined;
            this.sendTelemetry('startup').catch(() => {
                // Silently ignore all errors
            });
            this.scheduleHeartbeat();
        }, STARTUP_DELAY_MS);
    }

    onApplicationShutdown() {
        if (this.delayTimeout) {
            clearTimeout(this.delayTimeout);
            this.delayTimeout = undefined;
        }
        if (this.heartbeatTimeout) {
            clearTimeout(this.heartbeatTimeout);
            this.heartbeatTimeout = undefined;
        }
        this.hasBootstrapped = false;
    }

    /**
     * Schedules the next heartbeat send roughly 24 hours out, with random jitter
     * so that co-restarted servers desynchronize. The timer reschedules itself
     * after firing, is unref'ed so it never keeps the process alive, and is
     * cleared on shutdown.
     */
    private scheduleHeartbeat(): void {
        // This jitter only spreads background telemetry load; it has no security purpose.
        const jitter = Math.floor(Math.random() * HEARTBEAT_MAX_JITTER_MS); // NOSONAR
        const delay = HEARTBEAT_INTERVAL_MS + jitter;
        this.heartbeatTimeout = setTimeout(() => {
            this.heartbeatTimeout = undefined;
            this.sendTelemetry('heartbeat').catch(() => {
                // Silently ignore all errors
            });
            this.scheduleHeartbeat();
        }, delay);
        this.heartbeatTimeout.unref?.();
    }

    /**
     * Collects and sends telemetry data. Guards are re-checked on every send so
     * they apply to both the startup send and each heartbeat.
     */
    private async sendTelemetry(sendReason: SendReason): Promise<void> {
        if (this.processContext.isWorker || isTelemetryDisabled()) {
            return;
        }
        const payload = await this.collectPayload(sendReason);
        await this.send(payload);
    }

    /**
     * Collects all telemetry data from the various collectors.
     */
    private async collectPayload(sendReason: SendReason): Promise<TelemetryPayload> {
        const isHeartbeat = sendReason === 'heartbeat';

        // Both collectors may access the database. Keep them sequential so the
        // telemetry sweep does not increase peak database concurrency.
        const installationId = await this.installationIdCollector.collect();
        const databaseInfo = await this.databaseCollector.collect({
            includeOrderMetrics: isHeartbeat,
            includePaymentMetrics: isHeartbeat,
            includePaymentVolume:
                isHeartbeat && !isPaymentVolumeTelemetryDisabled() && !isConsoleLinkedProject(),
            includeStorageMetrics: isHeartbeat,
        });

        const systemInfo = this.systemInfoCollector.collect();
        const plugins = this.pluginCollector.collect();
        const cloudHostPackages =
            typeof this.pluginCollector.getDeclaredCloudHostPackages === 'function'
                ? this.pluginCollector.getDeclaredCloudHostPackages()
                : [];
        const collectedConfig = this.configCollector.collect();
        const deployment = this.deploymentCollector.collect();

        // Merge scale indicator counts from already-collected entity metrics
        // into a new object to avoid mutating the collector's return value
        const entities = databaseInfo.metrics?.entities ?? {};
        const config = {
            ...collectedConfig,
            channelCount: entities.Channel ?? collectedConfig.channelCount,
            paymentMethodCount: entities.PaymentMethod ?? collectedConfig.paymentMethodCount,
            shippingMethodCount: entities.ShippingMethod ?? collectedConfig.shippingMethodCount,
        };

        // FeaturesCollector derives flags from already-collected config and the
        // already-collected i18n currency count to avoid duplicating iteration
        // or querying logic
        const features = await this.featuresCollector.collect(config, databaseInfo.metrics?.i18n?.currencies);

        // Merge config/plugin cloud readiness with DB-derived storage/version metrics
        const configCloudReadiness = this.cloudReadinessCollector?.collect(plugins, cloudHostPackages);
        const cloudReadiness: TelemetryCloudReadiness | undefined =
            configCloudReadiness || databaseInfo.storage
                ? {
                      ...configCloudReadiness,
                      ...databaseInfo.storage,
                  }
                : undefined;

        // Merge config-derived payment signals with heartbeat DB payment metrics
        const payments = this.buildPaymentMetrics(config, databaseInfo.payments);

        // Lightweight 24-hour in-memory counters are heartbeat-only
        const activity24h = isHeartbeat ? this.activityCollector?.collectAndReset() : undefined;

        return {
            // Required fields
            schemaVersion: TELEMETRY_SCHEMA_VERSION,
            installationId,
            timestamp: new Date().toISOString(),
            vendureVersion: VENDURE_VERSION,
            nodeVersion: systemInfo.nodeVersion,
            databaseType: databaseInfo.databaseType,

            // Optional fields
            sendReason,
            uptimeSeconds: Math.floor(process.uptime()),
            environment: process.env.NODE_ENV,
            platform: systemInfo.platform,
            runtime: systemInfo.runtime,
            plugins,
            metrics: databaseInfo.metrics,
            deployment,
            config,
            features,
            ...(cloudReadiness && { cloudReadiness }),
            ...(payments && { payments }),
            ...(activity24h && { activity24h }),
        };
    }

    private buildPaymentMetrics(
        config: ReturnType<ConfigCollector['collect']>,
        dbPayments: TelemetryPaymentMetrics | undefined,
    ): TelemetryPaymentMetrics | undefined {
        const result: TelemetryPaymentMetrics = { ...dbPayments };
        if (Array.isArray(config.paymentHandlerCodes)) {
            result.registeredPsps = config.paymentHandlerCodes as KnownPsp[];
        }
        if (config.customPaymentHandlerCount !== undefined) {
            result.customHandlerCount = config.customPaymentHandlerCount;
        }
        if (config.paymentEligibilityCheckerCount !== undefined) {
            result.eligibilityCheckerCount = config.paymentEligibilityCheckerCount;
        }
        if (config.refundDestinationCount !== undefined) {
            result.refundDestinationCount = config.refundDestinationCount;
        }
        if (config.hasCustomRefundProcess !== undefined) {
            result.hasCustomRefundProcess = config.hasCustomRefundProcess;
        }
        return Object.keys(result).length > 0 ? result : undefined;
    }

    /**
     * Sends the telemetry payload to the collection endpoint.
     * Uses a 5-second timeout to prevent blocking.
     */
    private async send(payload: TelemetryPayload): Promise<void> {
        const endpoint = TELEMETRY_ENDPOINT;
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), TELEMETRY_TIMEOUT_MS);

        try {
            await fetch(endpoint, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify(payload),
                signal: controller.signal,
            });
        } finally {
            clearTimeout(timeoutId);
        }
    }
}
