import { INestApplicationContext } from '@nestjs/common';
import { ID } from '@vendure/common/lib/shared-types';
import {
    bootstrap,
    ConfigService,
    defaultConfig,
    JobQueueService,
    mergeConfig,
    RequestContextService,
    TransactionalConnection,
    User,
    VendureConfig,
} from '@vendure/core';
import { populate } from '@vendure/core/cli';
import { clearAllTables } from '@vendure/testing';
import path from 'path';

import { initialData } from '../../../core/mock-data/data-sources/initial-data';
import { getDevConfig } from '../../dev-config';
import { ScenarioContext } from '../types';

export function buildPopulateConfig(
    scenarioId?: string,
    customizeConfig?: (config: VendureConfig) => VendureConfig,
): VendureConfig {
    const base = mergeConfig(
        defaultConfig,
        mergeConfig(getDevConfig(scenarioId), {
            apiOptions: {
                port: 0,
            },
            authOptions: {
                tokenMethod: ['bearer', 'cookie', 'api-key'] as const,
                requireVerification: false,
            },
            importExportOptions: {
                importAssetsDir: path.join(__dirname, '../../../core/mock-data/assets'),
            },
        }),
    );
    return customizeConfig ? customizeConfig(base) : base;
}

export async function bootstrapBaseScenario(options: {
    scenarioId?: string;
    importSampleProducts?: boolean;
    customizeConfig?: (config: VendureConfig) => VendureConfig;
}): Promise<ScenarioContext> {
    const populateConfig = buildPopulateConfig(options.scenarioId, options.customizeConfig);
    await clearAllTables(populateConfig, true);

    const csvPath =
        options.importSampleProducts === false
            ? undefined
            : path.join(__dirname, '../../../core/mock-data/data-sources/products.csv');

    const app = await populate(
        () =>
            bootstrap(populateConfig).then(async bootstrappedApp => {
                await bootstrappedApp.get(JobQueueService).start();
                return bootstrappedApp;
            }),
        initialData,
        csvPath,
    );

    return createScenarioContext(app);
}

export async function createScenarioContext(app: INestApplicationContext): Promise<ScenarioContext> {
    const configService = app.get(ConfigService);
    const connection = app.get(TransactionalConnection);
    const requestContextService = app.get(RequestContextService);

    const { identifier } = configService.authOptions.superadminCredentials;
    const superAdminUser = await connection.rawConnection.getRepository(User).findOneOrFail({
        where: { identifier },
    });

    const createAdminCtx = (options?: { storeId?: ID; marketCode?: string; isGlobal?: boolean }) =>
        requestContextService.create({
            apiType: 'admin',
            user: superAdminUser,
            store: options?.storeId,
            marketCode: options?.marketCode,
            isGlobal: options?.isGlobal,
        });

    const globalCtx = await createAdminCtx({ isGlobal: true });

    return {
        app,
        superAdminUser,
        globalCtx,
        createAdminCtx,
    };
}
