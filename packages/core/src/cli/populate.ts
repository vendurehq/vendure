import { INestApplicationContext } from '@nestjs/common';
import fs from 'fs-extra';
import path from 'path';
import { lastValueFrom } from 'rxjs';

const loggerCtx = 'Populate';

/* eslint-disable no-console */
/**
 * @description
 * Populates the Vendure server with some initial data and (optionally) product data from
 * a supplied CSV file. The format of the CSV file is described in the section
 * [Importing Product Data](/developer-guide/importing-data/).
 *
 * If the `storeOrToken` argument is provided, the data is populated in the given Store, and the
 * products are imported for it: they are owned by it. Without it, the data is populated in a
 * global context, and the products are a shared import of global data, which writes no Store rows
 * (see {@link FastImporterService}). Their prices are in the currency of the only Store's default
 * Market, or with several Stores in that of the oldest Market.
 * The argument can be either a Store object or the token of one of its SalesChannels.
 *
 * Internally the `populate()` function does the following:
 *
 * 1. Uses the {@link Populator} to populate the {@link InitialData}.
 * 2. If `productsCsvPath` is provided, uses {@link Importer} to populate Product data.
 * 3. Uses {@link Populator} to populate collections specified in the {@link InitialData}.
 *
 * @example
 * ```ts
 * import { bootstrap } from '\@vendure/core';
 * import { populate } from '\@vendure/core/cli';
 * import { config } from './vendure-config.ts'
 * import { initialData } from './my-initial-data.ts';
 *
 * const productsCsvFile = path.join(__dirname, 'path/to/products.csv')
 *
 * populate(
 *   () => bootstrap(config),
 *   initialData,
 *   productsCsvFile,
 * )
 * .then(app => app.close())
 * .then(
 *   () => process.exit(0),
 *   err => {
 *     console.log(err);
 *     process.exit(1);
 *   },
 * );
 * ```
 *
 * @docsCategory import-export
 */
export async function populate<T extends INestApplicationContext>(
    bootstrapFn: () => Promise<T | undefined>,
    initialDataPathOrObject: string | object,
    productsCsvPath?: string,
    storeOrToken?: string | import('@vendure/core').Store,
): Promise<T> {
    const app = await bootstrapFn();
    if (!app) {
        throw new Error('Could not bootstrap the Vendure app');
    }
    let store: import('@vendure/core').Store | undefined;
    const { StoreService, Store, TransactionalConnection, Logger } = await import('@vendure/core');
    if (typeof storeOrToken === 'string') {
        const salesChannel = await app.get(StoreService).getSalesChannelFromToken(undefined, storeOrToken);
        store = salesChannel
            ? ((await app
                  .get(TransactionalConnection)
                  .rawConnection.getRepository(Store)
                  .findOneBy({ id: salesChannel.storeId })) ?? undefined)
            : undefined;
        if (!store) {
            Logger.warn(
                `Warning: no SalesChannel with the token "${storeOrToken}" was found. Populating in a global context instead.`,
                loggerCtx,
            );
        }
    } else if (storeOrToken instanceof Store) {
        store = storeOrToken;
    }
    const initialData: import('@vendure/core').InitialData =
        typeof initialDataPathOrObject === 'string'
            ? require(initialDataPathOrObject)
            : initialDataPathOrObject;

    await populateInitialData(app, initialData, store);

    if (productsCsvPath) {
        const importResult = await importProductsFromCsv(
            app,
            productsCsvPath,
            initialData.defaultLanguage,
            store,
        );
        if (importResult.errors && importResult.errors.length) {
            const errorFile = path.join(process.cwd(), 'vendure-import-error.log');
            Logger.error(
                `${importResult.errors.length} errors encountered when importing product data. See: ${errorFile}`,
                loggerCtx,
            );
            await fs.writeFile(errorFile, importResult.errors.join('\n'));
        }

        Logger.info(`Imported ${importResult.imported} products`, loggerCtx);

        await populateCollections(app, initialData, store);
    }

    Logger.info('Done!', loggerCtx);
    return app;
}

export async function populateInitialData(
    app: INestApplicationContext,
    initialData: import('@vendure/core').InitialData,
    store?: import('@vendure/core').Store,
) {
    const { Populator, Logger } = await import('@vendure/core');
    const populator = app.get(Populator);
    try {
        await populator.populateInitialData(initialData, store);
        Logger.info('Populated initial data', loggerCtx);
    } catch (err: any) {
        Logger.error(err.message, loggerCtx);
    }
}

export async function populateCollections(
    app: INestApplicationContext,
    initialData: import('@vendure/core').InitialData,
    store?: import('@vendure/core').Store,
) {
    const { Populator, Logger } = await import('@vendure/core');
    const populator = app.get(Populator);
    try {
        if (initialData.collections.length) {
            await populator.populateCollections(initialData, store);
            Logger.info(`Created ${initialData.collections.length} Collections`, loggerCtx);
        }
    } catch (err: any) {
        Logger.info(err.message, loggerCtx);
    }
}

export async function importProductsFromCsv(
    app: INestApplicationContext,
    productsCsvPath: string,
    languageCode: import('@vendure/core').LanguageCode,
    store?: import('@vendure/core').Store,
): Promise<import('@vendure/core').ImportProgress> {
    const { Importer, RequestContextService } = await import('@vendure/core');
    const importer = app.get(Importer);
    const requestContextService = app.get(RequestContextService);
    const productData = await fs.readFile(productsCsvPath, 'utf-8');
    // Without a Store the import is global, and the importer gives its context the currency of
    // its prices, which a global context with several Stores does not have
    const ctxOrLanguageCode = store
        ? await requestContextService.create({ apiType: 'admin', languageCode, store })
        : languageCode;
    return lastValueFrom(importer.parseAndImport(productData, ctxOrLanguageCode, true));
}
