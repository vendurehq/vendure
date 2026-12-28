import {
    DynamicModule,
    INestApplication,
    INestApplicationContext,
    NestApplicationOptions,
} from '@nestjs/common';
import { NestApplicationContextOptions } from '@nestjs/common/interfaces/nest-application-context-options.interface';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { getConnectionToken } from '@nestjs/typeorm';
import { DEFAULT_COOKIE_NAME } from '@vendure/common/lib/shared-constants';
import { Type } from '@vendure/common/lib/shared-types';
import { coerce, Range, satisfies, validRange } from 'semver';
import { DataSource, DataSourceOptions, EntitySubscriberInterface } from 'typeorm';
import cookieSession = require('cookie-session');

import { REQUEST_ID_HEADER } from './api/common/request-id';
import { tokenMethodIncludes } from './api/common/token-method-includes';
import { getReusedPermissionNames } from './common/constants';
import { CORE_STARTUP_ERROR_CODES } from './common/error/core-startup-error-codes';
import { InternalServerError } from './common/error/errors';
import { writeStartupErrorEvent } from './common/error/startup-error-event';
import { VendureStartupError } from './common/error/vendure-startup-error';
import { writeReadyEvent } from './common/ready-event';
import { getConfig, setConfig } from './config/config-helpers';
import {
    assertActiveOrderStrategyList,
    findListOptionEntries,
    warnOnDroppedListEntries,
} from './config/config-list-checks';
import { DefaultLogger } from './config/logger/default-logger';
import { Logger } from './config/logger/vendure-logger';
import {
    findStrategyChains,
    logStrategyChains,
    warnOnDroppedLayers,
} from './config/strategy-layer/strategy-chain-checks';
import { RuntimeVendureConfig, VendureConfig } from './config/vendure-config';
import { checkBinaryLogFormat } from './connection/check-binary-log-format';
import { checkDatabaseTimezone } from './connection/check-database-timezone';
import { Administrator } from './entity/administrator/administrator.entity';
import { coreEntitiesMap } from './entity/entities';
import {
    getEntityNamesWithCustomFields,
    registerCustomEntityFields,
} from './entity/register-custom-entity-fields';
import { registerTranslationEntityUniqueConstraints } from './entity/register-translation-unique-constraints';
import { runEntityMetadataModifiers } from './entity/run-entity-metadata-modifiers';
import { setEntityIdStrategy } from './entity/set-entity-id-strategy';
import { setMoneyStrategy } from './entity/set-money-strategy';
import { setTimestampColumnTypes } from './entity/set-timestamp-column-types';
import { patchTypeOrmDeepValue } from './entity/typeorm-deep-value-fix';
import { patchTypeOrmDuplicateEagerLoad } from './entity/typeorm-duplicate-eager-load-fix';
import { patchTypeOrmEagerRelationJoins } from './entity/typeorm-eager-relation-join-fix';
import { patchTypeOrmEmbeddedRelationColumns } from './entity/typeorm-embedded-relation-fix';
import { patchTypeOrmRelationIdLoader } from './entity/typeorm-relation-id-loader-fix';
import { validateCustomFieldsConfig } from './entity/validate-custom-fields-config';
import { EventBus } from './event-bus';
import { BootstrappedEvent } from './event-bus/events/bootstrapped-event';
import { warnAboutInsecureApiConfig } from './get-api-security-warnings';
import {
    flattenPlugins,
    getCompatibility,
    getConfigurationFunction,
    getEntitiesFromPlugins,
} from './plugin/plugin-metadata';
import { getPluginStartupMessages } from './plugin/plugin-utils';
import { setProcessContext } from './process-context/process-context';
import { isTelemetryDisabled } from './telemetry/helpers/is-telemetry-disabled.helper';
import { VENDURE_VERSION } from './version';
import { VendureWorker } from './worker/vendure-worker';
import { wrapEarlyMiddlewareHandler } from './wrap-early-middleware-handler';

export type VendureBootstrapFunction = (config: VendureConfig) => Promise<INestApplication>;

/**
 * @description
 * Additional options that can be used to configure the bootstrap process of the
 * Vendure server.
 *
 * @since 2.2.0
 * @docsCategory common
 * @docsPage bootstrap
 */
export interface BootstrapOptions {
    /**
     * @description
     * These options get passed directly to the `NestFactory.create()` method.
     */
    nestApplicationOptions?: NestApplicationOptions;
    /**
     * @description
     * By default, if a plugin specifies a compatibility range which does not include the current
     * Vendure version, the bootstrap process will fail. This option allows you to ignore compatibility
     * errors for specific plugins.
     *
     * This setting should be used with caution, only if you are sure that the plugin will still
     * work as expected with the current version of Vendure.
     *
     * @example
     * ```ts
     * import { bootstrap } from '\@vendure/core';
     * import { config } from './vendure-config';
     * import { MyPlugin } from './plugins/my-plugin';
     *
     * bootstrap(config, {
     *  ignoreCompatibilityErrorsForPlugins: [MyPlugin],
     * });
     * ```
     *
     * @default []
     * @since 3.1.0
     */
    ignoreCompatibilityErrorsForPlugins?: Array<DynamicModule | Type<any>>;

    /**
     * @description
     * A function which is called before the app starts listening. This can be used to perform any final configuration of the Nest application.
     * E.g., to set up OpenAPI specification with Swagger.
     *
     * @example
     * ```ts
     * import { bootstrap } from '\@vendure/core';
     * import { config } from './vendure-config';
     * import { SwaggerModule, DocumentBuilder } from '\@nestjs/swagger';
     *
     * bootstrap(config, {
     *  onBeforeAppListen: async (app) => {
     *    const config = new DocumentBuilder()
     *      .setTitle('Cats example')
     *      .setDescription('The cats API description')
     *      .setVersion('1.0')
     *      .addTag('cats')
     *      .build();
     *    const documentFactory = () => SwaggerModule.createDocument(app, config);
     *    SwaggerModule.setup('api', app, documentFactory);
     *  }
     * });
     * ```
     * @default undefined
     * @since 3.6.0
     */
    onBeforeAppListen?: (app: INestApplication) => void | Promise<void>;
}

/**
 * @description
 * Additional options that can be used to configure the bootstrap process of the
 * Vendure worker.
 *
 * @since 2.2.0
 * @docsCategory worker
 * @docsPage bootstrapWorker
 */
export interface BootstrapWorkerOptions {
    /**
     * @description
     * These options get passed directly to the `NestFactory.createApplicationContext` method.
     */
    nestApplicationContextOptions?: NestApplicationContextOptions;
    /**
     * @description
     * See the `ignoreCompatibilityErrorsForPlugins` option in {@link BootstrapOptions}.
     *
     * @default []
     * @since 3.1.0
     */
    ignoreCompatibilityErrorsForPlugins?: Array<DynamicModule | Type<any>>;
}

/**
 * @description
 * Bootstraps the Vendure server. This is the entry point to the application.
 *
 * @example
 * ```ts
 * import { bootstrap } from '\@vendure/core';
 * import { config } from './vendure-config';
 *
 * bootstrap(config).catch(err => {
 *   console.log(err);
 *   process.exit(1);
 * });
 * ```
 *
 * ### Passing additional options
 *
 * Since v2.2.0, you can pass additional options to the NestJs application via the `options` parameter.
 * For example, to integrate with the [Nest Devtools](https://docs.nestjs.com/devtools/overview), you need to
 * pass the `snapshot` option:
 *
 * ```ts
 * import { bootstrap } from '\@vendure/core';
 * import { config } from './vendure-config';
 *
 * bootstrap(config, {
 *   nestApplicationOptions: { // [!code highlight]
 *     snapshot: true, // [!code highlight]
 *   } // [!code highlight]
 * }).catch(err => {
 *   console.log(err);
 *   process.exit(1);
 * });
 * ```
 *
 * ### Ignoring compatibility errors for plugins
 *
 * Since v3.1.0, you can ignore compatibility errors for specific plugins by passing the `ignoreCompatibilityErrorsForPlugins` option.
 *
 * This should be used with caution, only if you are sure that the plugin will still work as expected with the current version of Vendure.
 *
 * @example
 * ```ts
 * import { bootstrap } from '\@vendure/core';
 * import { config } from './vendure-config';
 * import { MyPlugin } from './plugins/my-plugin';
 *
 * bootstrap(config, {
 *   // Let's say that `MyPlugin` is not yet compatible with the current version of Vendure
 *   // but we know that it will still work as expected, and we are not able to publish
 *   // a new version of the plugin right now.
 *   ignoreCompatibilityErrorsForPlugins: [MyPlugin],
 * });
 * ```
 *
 * If the server fails to start, `bootstrap` writes one line of JSON to stderr which names the error's code
 * and fixes, then rethrows the error. See {@link VendureStartupError}. Once the server listens, it writes
 * one line of JSON to stderr, `{"vendure":"event","event":"ready","process":"server",...}`, with the
 * API URLs and the routes plugins register, so that a supervising process such as `vendure dev` can
 * tell that it is ready. It writes this line on every start.
 *
 * @docsCategory common
 * @docsPage bootstrap
 * @docsWeight 0
 * */
export async function bootstrap(
    userConfig: Partial<VendureConfig>,
    options?: BootstrapOptions,
): Promise<INestApplication> {
    try {
        return await startServer(userConfig, options);
    } catch (e) {
        writeStartupErrorEvent(e);
        throw e;
    }
}

async function startServer(
    userConfig: Partial<VendureConfig>,
    options?: BootstrapOptions,
): Promise<INestApplication> {
    const config = await preBootstrapConfig(userConfig);
    Logger.useLogger(config.logger);
    Logger.info(`Bootstrapping Vendure Server (pid: ${process.pid})...`);
    warnAboutInsecureApiConfig(config);
    checkPluginCompatibility(config, options?.ignoreCompatibilityErrorsForPlugins);

    // The AppModule *must* be loaded only after the entities have been set in the
    // config, so that they are available when the AppModule decorator is evaluated.
    // eslint-disable-next-line
    const appModule = await import('./app.module.js');
    setProcessContext('server');
    const { hostname, port, cors, middleware, trustProxy } = config.apiOptions;
    DefaultLogger.hideNestBoostrapLogs();
    const app = await NestFactory.create<NestExpressApplication>(appModule.AppModule, {
        cors,
        logger: new Logger(),
        ...options?.nestApplicationOptions,
    });
    DefaultLogger.restoreOriginalLogLevel();
    app.useLogger(new Logger());
    app.set('trust proxy', trustProxy);
    if (tokenMethodIncludes(config.authOptions.tokenMethod, 'cookie')) {
        configureSessionCookies(app, config);
    }
    const earlyMiddlewares = middleware.filter(mid => mid.beforeListen);
    earlyMiddlewares.forEach(mid => {
        const handler = wrapEarlyMiddlewareHandler(mid);
        if (handler !== mid.handler) {
            Logger.info(
                `Wrapped route-scoped "beforeListen" middleware on route "${mid.route}" to avoid ` +
                    'suppressing the global body-parser on other routes.',
            );
        }
        app.use(mid.route, handler);
    });
    await checkDatabaseTimezone(app.get<DataSource>(getConnectionToken()), config);
    await checkBinaryLogFormat(app.get<DataSource>(getConnectionToken()), config);
    await options?.onBeforeAppListen?.(app);
    await app.listen(port, hostname || '');
    app.enableShutdownHooks();
    const serverUrls = getServerUrls(config);
    logWelcomeMessage(config, serverUrls);
    writeReadyEvent('server', { admin: serverUrls.admin, shop: serverUrls.shop }, serverUrls.routes);
    await app.get(EventBus).publish(new BootstrappedEvent());
    return app;
}

/**
 * @description
 * Bootstraps a Vendure worker. Resolves to a {@link VendureWorker} object containing a reference to the underlying
 * NestJs [standalone application](https://docs.nestjs.com/standalone-applications) as well as convenience
 * methods for starting the job queue.
 *
 * Read more about the [Vendure Worker](/developer-guide/worker-job-queue/).
 *
 * @example
 * ```ts
 * import { bootstrapWorker } from '\@vendure/core';
 * import { config } from './vendure-config';
 *
 * bootstrapWorker(config)
 *   .then(worker => worker.startJobQueue())
 *   .catch(err => {
 *     console.log(err);
 *     process.exit(1);
 *   });
 * ```
 *
 * If the worker fails to start, `bootstrapWorker` writes one line of JSON to stderr which names the error's
 * code and fixes, then rethrows the error. See {@link VendureStartupError}. Once the worker is ready, it
 * writes `{"vendure":"event","event":"ready","process":"worker"}` to stderr, on every start.
 *
 * @docsCategory worker
 * @docsPage bootstrapWorker
 * @docsWeight 0
 * */
export async function bootstrapWorker(
    userConfig: Partial<VendureConfig>,
    options?: BootstrapWorkerOptions,
): Promise<VendureWorker> {
    try {
        return await startWorker(userConfig, options);
    } catch (e) {
        writeStartupErrorEvent(e);
        throw e;
    }
}

async function startWorker(
    userConfig: Partial<VendureConfig>,
    options?: BootstrapWorkerOptions,
): Promise<VendureWorker> {
    const vendureConfig = await preBootstrapConfig(userConfig);
    const config = disableSynchronize(vendureConfig);
    config.logger.setDefaultContext?.('Vendure Worker');
    Logger.useLogger(config.logger);
    Logger.info(`Bootstrapping Vendure Worker (pid: ${process.pid})...`);
    checkPluginCompatibility(config, options?.ignoreCompatibilityErrorsForPlugins);

    setProcessContext('worker');
    DefaultLogger.hideNestBoostrapLogs();

    const WorkerModule = await import('./worker/worker.module.js').then(m => m.WorkerModule);
    const workerApp = await NestFactory.createApplicationContext(WorkerModule, {
        logger: new Logger(),
        ...options?.nestApplicationContextOptions,
    });
    DefaultLogger.restoreOriginalLogLevel();
    workerApp.useLogger(new Logger());
    workerApp.enableShutdownHooks();
    await validateDbTablesForWorker(workerApp);
    await checkDatabaseTimezone(workerApp.get<DataSource>(getConnectionToken()), config);
    await checkBinaryLogFormat(workerApp.get<DataSource>(getConnectionToken()), config);
    Logger.info('Vendure Worker is ready');
    writeReadyEvent('worker');
    await workerApp.get(EventBus).publish(new BootstrappedEvent());
    return new VendureWorker(workerApp);
}

/**
 * Setting the global config must be done prior to loading the AppModule.
 */
export async function preBootstrapConfig(
    userConfig: Partial<VendureConfig>,
): Promise<Readonly<RuntimeVendureConfig>> {
    if (userConfig) {
        userConfig.plugins = flattenPlugins(userConfig.plugins ?? []);
        await setConfig(userConfig);
    }

    const entities = getAllEntities(userConfig);
    const { coreSubscribersMap } = await import('./entity/subscribers.js');
    await setConfig({
        dbConnectionOptions: {
            entities,
            subscribers: [
                ...((userConfig.dbConnectionOptions?.subscribers ?? []) as Array<
                    Type<EntitySubscriberInterface>
                >),
                ...(Object.values(coreSubscribersMap) as Array<Type<EntitySubscriberInterface>>),
            ],
        },
    });

    let config = getConfig();
    // The logger is set here so that we are able to log any messages prior to the final
    // logger (which may depend on config coming from a plugin) being set.
    Logger.useLogger(config.logger);
    config = await runPluginConfigurations(config);
    const reusedPermissionNames = getReusedPermissionNames(config.authOptions.customPermissions);
    if (reusedPermissionNames.length) {
        Logger.warn(
            `Custom permissions reuse existing names, so only the first definition applies: ${reusedPermissionNames.join(', ')}`,
        );
    }
    const entityIdStrategy = config.entityOptions.entityIdStrategy;
    patchTypeOrmDeepValue();
    patchTypeOrmDuplicateEagerLoad();
    patchTypeOrmEagerRelationJoins();
    patchTypeOrmEmbeddedRelationColumns();
    patchTypeOrmRelationIdLoader();
    const customFieldValidationResult = validateCustomFieldsConfig(
        config.customFields,
        entities,
        config.dbConnectionOptions.type,
    );
    if (!customFieldValidationResult.valid) {
        process.exitCode = 1;
        throw new VendureStartupError({
            code: CORE_STARTUP_ERROR_CODES.invalidCustomFields,
            message: 'CustomFields config error:\n- ' + customFieldValidationResult.errors.join('\n- '),
            fix: [
                {
                    description:
                        'Correct each custom field definition listed in the message, in customFields',
                },
            ],
        });
    }
    registerCustomEntityFields(config);
    setTimestampColumnTypes(config, entities);
    registerTranslationEntityUniqueConstraints(entities);
    setEntityIdStrategy(entityIdStrategy, entities);
    const moneyStrategy = config.entityOptions.moneyStrategy;
    setMoneyStrategy(moneyStrategy, entities);
    await runEntityMetadataModifiers(config);
    setExposedHeaders(config);
    return config;
}

/**
 * @description
 * Returns whether a Vendure version satisfies a plugin's `compatibility` range. This is the
 * check that runs at bootstrap.
 *
 * A prerelease version also passes when its release version (`semver.coerce`) satisfies the
 * range. A range such as `^4.0.0` does not match `4.0.0-preview.3` or a `4.0.0-major-…` nightly
 * by itself, because those come before `4.0.0`. A range that names a prerelease, such as
 * `>=4.0.0-preview.5`, is checked as it is, so `4.0.0-preview.3` does not satisfy it. A range with
 * an explicit upper bound, such as `>=3.0.0 <4.0.0`, admits `4.0.0` prereleases: use a caret or
 * `<4.0.0-0` to refuse them.
 *
 * @docsCategory plugin
 * @since 4.0.0
 */
export function isCompatible(version: string, range: string): boolean {
    const options = { loose: true, includePrerelease: true };
    if (satisfies(version, range, options)) {
        return true;
    }
    const parsed = validRange(range, options) ? new Range(range, options) : undefined;
    // A range that names a prerelease, such as `>=4.0.0-preview.5`, is about prereleases already.
    // A `-0` bound, which is how `^4.0.0` ends (`<5.0.0-0`), only excludes prereleases.
    const namesPrerelease = parsed?.set.some(comparators =>
        comparators.some(({ semver }) => semver.prerelease.length > 0 && semver.prerelease.join('.') !== '0'),
    );
    const release = coerce(version)?.version;
    return !namesPrerelease && release !== undefined && satisfies(release, range, options);
}

function checkPluginCompatibility(
    config: RuntimeVendureConfig,
    ignoredPlugins: Array<DynamicModule | Type<any>> = [],
): void {
    // Every plugin is checked before the start is refused, so that one start shows all of them
    const incompatible: Array<{ pluginName: string; message: string }> = [];
    for (const plugin of config.plugins) {
        const compatibility = getCompatibility(plugin);
        const pluginName = (plugin as any).name as string;
        if (!compatibility) {
            Logger.info(
                `The plugin "${pluginName}" does not specify a compatibility range, so it is not guaranteed to be compatible with this version of Vendure.`,
            );
        } else if (!isCompatible(VENDURE_VERSION, compatibility)) {
            const message =
                `Plugin "${pluginName}" is not compatible with this version of Vendure. ` +
                `It specifies a semver range of "${compatibility}" but the current version is "${VENDURE_VERSION}".`;
            if (ignoredPlugins.includes(plugin)) {
                Logger.warn(
                    message +
                        ` However, this plugin has been explicitly marked as ignored using the 'ignoreCompatibilityErrorsForPlugins' bootstrap option,` +
                        ` so it will be loaded anyway.`,
                );
            } else {
                Logger.error(message);
                incompatible.push({ pluginName, message });
            }
        }
    }
    if (incompatible.length) {
        const names = incompatible.map(({ pluginName }) => `"${pluginName}"`).join(', ');
        throw new VendureStartupError({
            code: CORE_STARTUP_ERROR_CODES.incompatiblePlugin,
            message: incompatible.map(({ message }) => message).join('\n'),
            fix: [
                {
                    description: `Upgrade ${names} to a version that supports Vendure ${VENDURE_VERSION}`,
                },
                {
                    description:
                        `If a plugin works with this version anyway, add it to the ` +
                        'ignoreCompatibilityErrorsForPlugins bootstrap option',
                },
            ],
        });
    }
}

/**
 * Run the configuration functions of all plugins and return the final config object.
 */
export async function runPluginConfigurations(config: RuntimeVendureConfig): Promise<RuntimeVendureConfig> {
    // Auto-initialise an empty custom-field array for every entity that supports custom
    // fields (core or plugin-defined), so a plugin's `configuration` callback can do
    // `config.customFields.SomeEntity.push(...)` without the defensive
    // `if (!config.customFields.SomeEntity) config.customFields.SomeEntity = []` guard.
    // Empty arrays are ignored by `registerCustomEntityFields`, so this is inert for
    // entities nobody extends. See OSS-408.
    //
    // `getAllEntities` returns this server's entities: the core entities plus this config's
    // plugin entities. Scoping to that list keeps out entities which are imported into the
    // process but registered with a different server, such as a second server in the same
    // process or an imported-but-uninstalled plugin. Those would otherwise seed phantom
    // `config.customFields` keys (OSS-653). Taking the list from `config` also covers callers
    // which reach `runPluginConfigurations` without going through `preBootstrapConfig`, such as
    // the CLI and dashboard schema generators.
    //
    // Those callers also pass the raw plugin list, so flatten it here as well. Otherwise the
    // `configuration` functions and API extensions of composed plugins are skipped. The
    // flattening is idempotent, so the list from `preBootstrapConfig` does not change.
    config.plugins = flattenPlugins(config.plugins);
    const entities = getAllEntities(config);
    for (const entityName of getEntityNamesWithCustomFields(entities)) {
        if (!Object.prototype.hasOwnProperty.call(config.customFields, entityName)) {
            config.customFields[entityName] = [];
        }
    }
    assertActiveOrderStrategyList(config);
    for (const plugin of config.plugins) {
        const configFn = getConfigurationFunction(plugin);
        if (typeof configFn === 'function') {
            const chainsBefore = findStrategyChains(config);
            const listsBefore = findListOptionEntries(config);
            const result = await configFn(config);
            Object.assign(config, result);
            const pluginName = typeof plugin === 'function' ? plugin.name : plugin.module.name;
            warnOnDroppedLayers(chainsBefore, findStrategyChains(config), pluginName);
            warnOnDroppedListEntries(listsBefore, findListOptionEntries(config), pluginName);
            assertActiveOrderStrategyList(config, pluginName);
        }
    }
    logStrategyChains(findStrategyChains(config));
    return config;
}

/**
 * Returns an array of core entities and any additional entities defined in plugins.
 */
export function getAllEntities(userConfig: Partial<VendureConfig>): Array<Type<any>> {
    const coreEntities = Object.values(coreEntitiesMap) as Array<Type<any>>;
    const pluginEntities = getEntitiesFromPlugins(userConfig.plugins);

    const allEntities: Array<Type<any>> = coreEntities;

    // Check to ensure that no plugins are defining entities with names
    // which conflict with existing entities.
    for (const pluginEntity of pluginEntities) {
        if (allEntities.find(e => e.name === pluginEntity.name)) {
            throw new InternalServerError('error.entity-name-conflict', { entityName: pluginEntity.name });
        } else {
            allEntities.push(pluginEntity);
        }
    }
    return allEntities;
}

/**
 * Exposes the `x-request-id` header in the CORS options, so that a browser client can read the ID
 * of its request. If the 'bearer' tokenMethod is being used, the authTokenHeaderKey header is
 * exposed as well. Any user-configured exposedHeaders are preserved.
 */
function setExposedHeaders(config: Readonly<RuntimeVendureConfig>) {
    const corsOptions = config.apiOptions.cors;
    if (typeof corsOptions === 'boolean') {
        return;
    }
    const { tokenMethod, authTokenHeaderKey } = config.authOptions;
    const isUsingBearerToken =
        tokenMethod === 'bearer' || (Array.isArray(tokenMethod) && tokenMethod.includes('bearer'));
    const { exposedHeaders } = corsOptions;
    const configuredHeaders = !exposedHeaders
        ? []
        : typeof exposedHeaders === 'string'
          ? exposedHeaders.split(',').map(x => x.trim())
          : exposedHeaders;
    const addedHeaders = [REQUEST_ID_HEADER, ...(isUsingBearerToken ? [authTokenHeaderKey] : [])].filter(
        header => !configuredHeaders.some(configured => configured.toLowerCase() === header.toLowerCase()),
    );
    corsOptions.exposedHeaders = configuredHeaders.concat(addedHeaders);
}

interface ServerUrls {
    shop: string;
    admin: string;
    /** The routes that plugins register for the welcome message, such as the Dashboard. */
    routes: Array<{ label: string; url: string }>;
}

function getServerUrls(config: RuntimeVendureConfig): ServerUrls {
    const { port, hostname, shopApiPath, adminApiPath } = config.apiOptions;
    const pathToUrl = (path: string) => `http://${hostname || 'localhost'}:${port}/${path}`;
    return {
        shop: pathToUrl(shopApiPath),
        admin: pathToUrl(adminApiPath),
        routes: getPluginStartupMessages().map(({ label, path }) => ({ label, url: pathToUrl(path) })),
    };
}

function logWelcomeMessage(config: RuntimeVendureConfig, urls: ServerUrls) {
    const { port } = config.apiOptions;
    const apiCliGreetings: Array<readonly [string, string]> = [
        ['Shop API', urls.shop],
        ['Admin API', urls.admin],
        ...urls.routes.map(({ label, url }) => [label, url] as const),
    ];
    const columnarGreetings = arrangeCliGreetingsInColumns(apiCliGreetings);
    const title = `Vendure server (v${VENDURE_VERSION}) now running on port ${port}`;
    const maxLineLength = Math.max(title.length, ...columnarGreetings.map(l => l.length));
    const titlePadLength = title.length < maxLineLength ? Math.floor((maxLineLength - title.length) / 2) : 0;
    Logger.info('='.repeat(maxLineLength));
    Logger.info(title.padStart(title.length + titlePadLength));
    Logger.info('-'.repeat(maxLineLength).padStart(titlePadLength));
    columnarGreetings.forEach(line => Logger.info(line));
    Logger.info('='.repeat(maxLineLength));
    if (isTelemetryDisabled()) {
        Logger.info('Anonymous telemetry is disabled.');
    } else {
        Logger.info('Anonymous telemetry is enabled to help us improve Vendure.');
        Logger.info('To disable, set VENDURE_DISABLE_TELEMETRY=true.');
    }
}

function arrangeCliGreetingsInColumns(lines: Array<readonly [string, string]>): string[] {
    const columnWidth = Math.max(...lines.map(l => l[0].length)) + 2;
    return lines.map(l => `${(l[0] + ':').padEnd(columnWidth)}${l[1]}`);
}

/**
 * Fix race condition when modifying DB
 * See: https://github.com/vendurehq/vendure/issues/152
 */
function disableSynchronize(userConfig: Readonly<RuntimeVendureConfig>): Readonly<RuntimeVendureConfig> {
    const config = {
        ...userConfig,
        dbConnectionOptions: {
            ...userConfig.dbConnectionOptions,
            synchronize: false,
        } as DataSourceOptions,
    };
    return config;
}

/**
 * Check that the Database tables exist. When running Vendure server & worker
 * concurrently for the first time, the worker will attempt to access the
 * DB tables before the server has populated them (assuming synchronize = true
 * in config). This method will use polling to check the existence of a known table
 * before allowing the rest of the worker bootstrap to continue.
 * @param worker
 */
async function validateDbTablesForWorker(worker: INestApplicationContext) {
    const connection: DataSource = worker.get(getConnectionToken());
    await new Promise<void>(async (resolve, reject) => {
        const checkForTables = async (): Promise<boolean> => {
            try {
                const adminCount = await connection.getRepository(Administrator).count();
                return 0 < adminCount;
            } catch (e: any) {
                return false;
            }
        };

        const pollIntervalMs = 5000;
        let attempts = 0;
        const maxAttempts = 10;
        let validTableStructure = false;
        Logger.verbose('Checking for expected DB table structure...');
        while (!validTableStructure && attempts < maxAttempts) {
            attempts++;
            validTableStructure = await checkForTables();
            if (validTableStructure) {
                Logger.verbose('Table structure verified');
                resolve();
                return;
            }
            Logger.verbose(
                `Table structure could not be verified, trying again after ${pollIntervalMs}ms (attempt ${attempts} of ${maxAttempts})`,
            );
            await new Promise(resolve1 => setTimeout(resolve1, pollIntervalMs));
        }
        reject('Could not validate DB table structure. Aborting bootstrap.');
    });
}

export function configureSessionCookies(
    app: INestApplication,
    userConfig: Readonly<RuntimeVendureConfig>,
): void {
    const { cookieOptions } = userConfig.authOptions;

    // Globally set the cookie session middleware
    const cookieName =
        typeof cookieOptions?.name !== 'string' ? cookieOptions.name?.shop : cookieOptions.name;
    app.use(
        cookieSession({
            ...cookieOptions,
            name: cookieName ?? DEFAULT_COOKIE_NAME,
        }),
    );
}
