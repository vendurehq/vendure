import { Injectable } from '@nestjs/common';
import fs from 'node:fs';

import { ConfigService } from '../../config/config.service';
import { getBaseStrategy } from '../../config/strategy-layer/compose-strategy';
import { InMemoryJobQueueStrategy } from '../../job-queue/in-memory-job-queue-strategy';
import { JobQueueService } from '../../job-queue/job-queue.service';
import { ProcessContext } from '../../process-context/process-context';
import { detectHostingVendor } from '../helpers/hosting-vendor.helper';
import { detectMacroRegion } from '../helpers/region.helper';
import { TelemetryDeployment } from '../telemetry.types';

/**
 * Cloud provider detection based on environment variables.
 * Ordered by specificity: Vendure Cloud runs on AWS ECS Fargate and sets both
 * `VC_ENVIRONMENT_ID` and `AWS_REGION`, so `vendure-cloud` must precede `aws`.
 * Exported for testing purposes.
 */
export const CLOUD_PROVIDERS: Array<{ name: string; envVars: string[] }> = [
    { name: 'vendure-cloud', envVars: ['VC_ENVIRONMENT_ID'] },
    { name: 'aws', envVars: ['AWS_REGION', 'AWS_LAMBDA_FUNCTION_NAME', 'AWS_EXECUTION_ENV'] },
    { name: 'gcp', envVars: ['GOOGLE_CLOUD_PROJECT', 'GCLOUD_PROJECT', 'GCP_PROJECT'] },
    { name: 'azure', envVars: ['AZURE_FUNCTIONS_ENVIRONMENT', 'WEBSITE_SITE_NAME'] },
    { name: 'vercel', envVars: ['VERCEL', 'VERCEL_ENV'] },
    { name: 'railway', envVars: ['RAILWAY_ENVIRONMENT', 'RAILWAY_PROJECT_ID'] },
    { name: 'render', envVars: ['RENDER', 'RENDER_SERVICE_ID'] },
    { name: 'fly', envVars: ['FLY_APP_NAME', 'FLY_REGION'] },
    { name: 'heroku', envVars: ['DYNO', 'HEROKU_APP_NAME'] },
    { name: 'digitalocean', envVars: ['DIGITALOCEAN_APP_NAME', 'DO_APP_PLATFORM'] },
    { name: 'northflank', envVars: ['NORTHFLANK_APP_NAME', 'NF_PROJECT_NAME'] },
];

/**
 * Serverless environment detection.
 * Exported for testing purposes.
 */
export const SERVERLESS_ENV_VARS = [
    'AWS_LAMBDA_FUNCTION_NAME',
    'FUNCTION_NAME', // GCP Cloud Functions
    'AZURE_FUNCTIONS_ENVIRONMENT',
    'VERCEL_ENV',
    'NETLIFY_FUNCTIONS',
];

/**
 * Collects deployment environment information for telemetry.
 */
@Injectable()
export class DeploymentCollector {
    constructor(
        private readonly processContext: ProcessContext,
        private readonly configService: ConfigService,
        private readonly jobQueueService: JobQueueService,
    ) {}

    collect(): TelemetryDeployment {
        const cloudProvider = this.detectCloudProvider();
        const macroRegion = detectMacroRegion();
        const deployment: TelemetryDeployment = {
            containerized: this.isContainerized(),
            cloudProvider,
            workerMode: this.getWorkerMode(),
            serverless: this.isServerless(),
            kubernetes: Boolean(process.env.KUBERNETES_SERVICE_HOST),
        };
        if (macroRegion) {
            deployment.macroRegion = macroRegion;
        }
        const hostingVendor = detectHostingVendor();
        if (hostingVendor) {
            deployment.hostingVendor = hostingVendor;
        }
        if (cloudProvider === 'vendure-cloud') {
            deployment.vendureCloudDurableExecution = process.env.VC_DURABLE_EXECUTION_ADMITTED === 'true';
        }
        return deployment;
    }

    private isContainerized(): boolean {
        // Check for Docker
        if (fs.existsSync('/.dockerenv')) {
            return true;
        }

        // Check for Kubernetes
        if (process.env.KUBERNETES_SERVICE_HOST) {
            return true;
        }

        // Check cgroup for containerization (Linux only)
        try {
            if (fs.existsSync('/proc/1/cgroup')) {
                const cgroup = fs.readFileSync('/proc/1/cgroup', 'utf-8');
                if (
                    cgroup.includes('docker') ||
                    cgroup.includes('kubepods') ||
                    cgroup.includes('containerd')
                ) {
                    return true;
                }
            }
        } catch {
            // Ignore errors
        }

        return false;
    }

    private detectCloudProvider(): string | undefined {
        for (const provider of CLOUD_PROVIDERS) {
            const hasEnvVar = provider.envVars.some(envVar => {
                const value = process.env[envVar];
                return value !== undefined && value !== '';
            });

            if (hasEnvVar) {
                return provider.name;
            }
        }

        return undefined;
    }

    private getWorkerMode(): 'integrated' | 'separate' {
        // If we're in a worker process, definitely separate
        if (this.processContext.isWorker) {
            return 'separate';
        }

        // Check JobQueueStrategy type - InMemoryJobQueueStrategy CANNOT work with separate workers
        const strategy = this.configService.jobQueueOptions.jobQueueStrategy;
        if (getBaseStrategy(strategy) instanceof InMemoryJobQueueStrategy) {
            return 'integrated';
        }

        // For external queue strategies, check if job queue was started in this server process
        // If started here → integrated mode (server is processing jobs)
        // If not started here → separate mode (a separate worker process handles jobs)
        return this.jobQueueService.started ? 'integrated' : 'separate';
    }

    private isServerless(): boolean {
        return SERVERLESS_ENV_VARS.some(envVar => {
            const value = process.env[envVar];
            return value !== undefined && value !== '';
        });
    }
}
