import type { AssetStorageStrategy } from '@vendure/core';
import {
    Asset,
    defaultCollectionFilters,
    DefaultSearchPlugin,
    defaultShippingCalculator,
    mergeConfig,
    Product,
    TransactionalConnection,
} from '@vendure/core';
import {
    createTestEnvironment,
    testConfig as defaultTestConfig,
    registerInitializer,
    SqljsInitializer,
} from '@vendure/testing';
import { parse } from 'graphql';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import path from 'node:path';
import { Readable, Stream, Writable } from 'node:stream';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { VENDURE_PORT } from './constants.js';
import {
    e2eCollectionFilters,
    e2eCustomFields,
    e2ePaymentMethodEligibilityCheckers,
    e2ePaymentMethodHandlers,
    e2eRefundDestinations,
    e2eShippingCalculators,
} from './fixtures/e2e-shared-config.js';
import { initialData } from './fixtures/initial-data.js';
import { E2eKitStrategy } from './fixtures/kit-strategy.js';
import { PRICING_TEST_SKUS } from './fixtures/pricing-test-skus.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const dataDir = path.join(__dirname, '__data__');

registerInitializer('sqljs', new SqljsInitializer(dataDir));

/**
 * Storage strategy for the dashboard e2e suite. Emits a parseable absolute URL
 * so `VendureImage`'s `new URL(asset.preview)` doesn't throw on test assets,
 * without needing AssetServerPlugin. Reimplemented rather than subclassing
 * `TestingAssetStorageStrategy` because that class is not part of the public API.
 */
class E2eAssetStorageStrategy implements AssetStorageStrategy {
    toAbsoluteUrl(_req: unknown, identifier: string) {
        return `http://test-asset.local/${identifier}`;
    }
    writeFileFromBuffer(fileName: string) {
        return Promise.resolve(`test-assets/${fileName}`);
    }
    writeFileFromStream(fileName: string, data: Stream) {
        return new Promise<string>((resolve, reject) => {
            const w = new Writable({ write: (_c, _e, cb) => cb() });
            data.on('error', reject);
            data.pipe(w);
            w.on('finish', () => resolve(`test-assets/${fileName}`));
            w.on('error', reject);
        });
    }
    readFileToBuffer() {
        return Promise.resolve(Buffer.alloc(0));
    }
    readFileToStream() {
        const s = new Readable();
        s.push(null);
        return Promise.resolve(s);
    }
    fileExists() {
        return Promise.resolve(false);
    }
    deleteFile() {
        return Promise.resolve();
    }
}

/**
 * Compiles a TypeScript fixture with SWC so that NestJS parameter decorators
 * and emitDecoratorMetadata work correctly. Playwright's built-in transpiler
 * (esbuild/Babel) does not support these features.
 */
async function importWithSwc<T>(fixturePath: string): Promise<T> {
    const { transformFileSync } = await import('@swc/core');
    const { code } = transformFileSync(fixturePath, {
        jsc: {
            parser: { syntax: 'typescript', decorators: true },
            transform: { decoratorMetadata: true, useDefineForClassFields: false },
            target: 'es2017',
        },
        module: { type: 'es6' },
    });
    const outDir = path.join(__dirname, 'fixtures', '.compiled');
    const outFile = path.join(outDir, path.basename(fixturePath).replace(/\.ts$/, '.mjs'));
    mkdirSync(outDir, { recursive: true });
    writeFileSync(outFile, code);
    return import(pathToFileURL(outFile).href) as Promise<T>;
}

export default async function globalSetup() {
    // CustomHistoryEntryPlugin uses NestJS constructor injection which requires
    // SWC compilation (emitDecoratorMetadata). It is loaded dynamically here
    // rather than statically imported because Playwright's built-in TypeScript
    // transpiler (esbuild/Babel) does not support emitDecoratorMetadata.
    const { CustomHistoryEntryPlugin } = await importWithSwc<{
        CustomHistoryEntryPlugin: new (...args: any[]) => any;
    }>(path.join(__dirname, 'fixtures', 'custom-history-entry-plugin.ts'));
    const { PricingTestPlugin } = await importWithSwc<{
        PricingTestPlugin: { init(skus: typeof PRICING_TEST_SKUS): new (...args: any[]) => any };
    }>(path.join(__dirname, 'fixtures', 'pricing-test-plugin.ts'));
    const { SellerOrderTestPlugin } = await importWithSwc<{
        SellerOrderTestPlugin: new (...args: any[]) => any;
    }>(path.join(__dirname, 'fixtures', 'seller-order-test-plugin.ts'));
    const { AdminInviteMailboxPlugin } = await importWithSwc<{
        AdminInviteMailboxPlugin: new (...args: any[]) => any;
    }>(path.join(__dirname, 'fixtures', 'admin-invite-mailbox-plugin.ts'));

    const config = mergeConfig(defaultTestConfig, {
        apiOptions: {
            port: VENDURE_PORT,
            // The dashboard is served from another port, and its fetch uses credentials: 'include',
            // which needs the request origin reflected (not wildcard *) and credentials: true.
            cors: {
                origin: true,
                credentials: true,
            },
        },
        paymentOptions: {
            paymentMethodHandlers: e2ePaymentMethodHandlers,
            paymentMethodEligibilityCheckers: e2ePaymentMethodEligibilityCheckers,
            refundDestinations: e2eRefundDestinations,
        },
        // Default test strategy emits a non-parseable URL that crashes VendureImage.
        assetOptions: {
            assetStorageStrategy: new E2eAssetStorageStrategy(),
        },
        // Give seeded products (e.g. "Laptop") a real featured asset, so asset-dependent
        // tests can use them directly instead of uploading at runtime.
        importExportOptions: {
            importAssetsDir: path.join(__dirname, '../../core/e2e/fixtures/assets'),
        },
        // PricingTestPlugin reserves the SKUs in pricing-test-skus.ts for pricing cases: a test
        // that orders them gets a deposit charge or an estimate.
        plugins: [
            DefaultSearchPlugin,
            CustomHistoryEntryPlugin as any,
            PricingTestPlugin.init(PRICING_TEST_SKUS) as any,
            SellerOrderTestPlugin as any,
            AdminInviteMailboxPlugin as any,
        ],
        customFields: e2eCustomFields,
        // mergeConfig replaces arrays, so keep the defaults explicitly.
        catalogOptions: {
            collectionFilters: [...defaultCollectionFilters, ...e2eCollectionFilters],
            // Makes "Slr Camera" a kit, for the kit cases of the order tests
            variantComponentStrategy: new E2eKitStrategy(),
        },
        shippingOptions: {
            shippingCalculators: [defaultShippingCalculator, ...e2eShippingCalculators],
        },
    });

    const { server, adminClient } = createTestEnvironment(config);
    try {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, '../../core/e2e/fixtures/e2e-products-full.csv'),
            customerCount: 5,
        });
    } catch (e) {
        // The database cache is written while the data is populated, so a failed start can leave
        // part of it. The next run would load that file and skip the populate step.
        rmSync(path.join(dataDir, `${path.basename(__filename)}.sqlite`), { force: true });
        throw e;
    }

    // The test client (`page.request`) keeps idle sockets open with no time limit, and ignores the
    // server's `Keep-Alive: timeout=5` header. Node closes an idle socket after 6 s, so a call sent
    // in that moment fails with `read ECONNRESET`. Leave idle sockets open: teardown closes them.
    const httpServer: Server = server.app.getHttpServer();
    httpServer.keepAliveTimeout = 0;

    // Ensure the DefaultSearchPlugin index is populated for the seeded catalog.
    await adminClient.asSuperAdmin();
    const { reindex } = await adminClient.query<{ reindex: { id: string } }>(
        parse(`mutation { reindex { id } }`),
    );
    const deadline = Date.now() + 30_000;
    let finalState: string | undefined;
    while (Date.now() < deadline) {
        const { job } = await adminClient.query<{ job: { state: string } | null }>(
            parse(`query ($id: ID!) { job(jobId: $id) { state } }`),
            { id: reindex.id },
        );
        finalState = job?.state;
        if (finalState === 'COMPLETED' || finalState === 'FAILED' || finalState === 'CANCELLED') {
            break;
        }
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (finalState !== 'COMPLETED') {
        throw new Error(
            `DefaultSearchPlugin reindex job ${reindex.id} did not complete (state: ${finalState ?? 'TIMED_OUT'})`,
        );
    }

    // Seed the readonly relation custom fields of #4902 on the "laptop" product. Readonly custom
    // fields are not in the GraphQL input types, so they cannot be set via the Admin API.
    const dataSource = server.app.get(TransactionalConnection).rawConnection;
    const [firstAsset, secondAsset] = await dataSource
        .getRepository(Asset)
        .find({ take: 2, order: { id: 'ASC' } });
    // Target the same product the e2e test opens (slug "laptop"), so seeding and assertion never
    // drift apart if the fixture CSV order changes.
    const laptop = await dataSource
        .getRepository(Product)
        .createQueryBuilder('product')
        .leftJoin('product.translations', 'translation')
        .where('translation.slug = :slug', { slug: 'laptop' })
        .getOne();
    if (!firstAsset || !secondAsset || !laptop) {
        throw new Error(
            'Could not seed the #4902 relation custom fields: two assets and the "laptop" product are needed',
        );
    }
    Object.assign(laptop.customFields as Record<string, unknown>, {
        relatedAsset: firstAsset,
        relatedAssets: [firstAsset, secondAsset],
        relatedAssetBuiltIn: firstAsset,
        relatedAssetPlain: firstAsset,
    });
    await dataSource.getRepository(Product).save(laptop);

    (globalThis as any).__VENDURE_SERVER__ = server;
}
