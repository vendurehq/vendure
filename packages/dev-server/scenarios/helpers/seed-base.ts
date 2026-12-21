import { INestApplicationContext } from '@nestjs/common';
import { LanguageCode, OwnerKind } from '@vendure/common/lib/generated-types';
import { ID } from '@vendure/common/lib/shared-types';
import {
    CollectionService,
    CountryService,
    MarketService,
    ProductService,
    ProductVariantService,
    RequestContext,
    RequestContextService,
    ScenarioPack,
    StockLocation,
    Store,
    TaxCategory,
    TaxRateService,
    TransactionalConnection,
    User,
    ZoneService,
    ConfigService,
} from '@vendure/core';

import { ISO_COUNTRIES } from '../../../core/src/data-import/base-data/iso-countries';
import { ScenarioContext, ScenarioReport } from '../types';

import { reindexAndSettleSearch } from './search-settle';

/** The preset every dev scenario pack builds on. Its country and currency are the dev store's. */
export const DEV_SCENARIO_PRESET = { name: 'single-country', options: { country: 'US', currency: 'USD' } };

const reports = new Map<string, ScenarioReport>();

/** The report a pack's `seed` produced, for the dev server to print once the pack is seeded. */
export function takeScenarioReport(name: string): ScenarioReport | undefined {
    const report = reports.get(name);
    reports.delete(name);
    return report;
}

/**
 * Defines a dev scenario as a `ScenarioPack`. Before the scenario's own seed runs, it adds what the
 * scenarios share on top of the preset: the countries and continent zones, a standard tax rate for
 * each zone, and a small catalog.
 */
export function defineScenarioPack(
    name: string,
    seed: (scenario: ScenarioContext) => Promise<ScenarioReport>,
): ScenarioPack {
    return {
        name,
        preset: DEV_SCENARIO_PRESET.name,
        async seed(ctx, app) {
            const scenario = await createScenarioContext(ctx, app);
            await seedSharedBase(scenario);
            reports.set(name, await seed(scenario));
        },
        // The search index and collection filters are job queue work, which needs the committed data.
        async afterCommit(ctx, app) {
            await reindexAndSettleSearch(app, ctx);
            const report = reports.get(name);
            if (report?.afterCommitHighlights) {
                report.highlights.push(...(await report.afterCommitHighlights(app, ctx)));
            }
        },
    };
}

export async function createScenarioContext(
    ctx: RequestContext,
    app: INestApplicationContext,
): Promise<ScenarioContext> {
    const configService = app.get(ConfigService);
    const connection = app.get(TransactionalConnection);
    const requestContextService = app.get(RequestContextService);

    const { identifier } = configService.authOptions.superadminCredentials;
    const superAdminUser = await connection.getRepository(ctx, User).findOneOrFail({
        where: { identifier },
    });

    // Every context is created from `ctx`, so it reads and writes in the pack's transaction.
    const createAdminCtx = (options?: { storeId?: ID; marketCode?: string; isGlobal?: boolean }) =>
        requestContextService.create({
            apiType: 'admin',
            user: superAdminUser,
            store: options?.storeId,
            marketCode: options?.marketCode,
            isGlobal: options?.isGlobal,
            ctx,
        });

    const globalCtx = await createAdminCtx({ isGlobal: true });

    return { app, superAdminUser, globalCtx, createAdminCtx };
}

const CATALOG: Array<{ name: string; slug: string; price: number; variants: string[] }> = [
    {
        name: 'Laptop',
        slug: 'laptop',
        price: 129900,
        variants: ['13 inch 8GB', '15 inch 8GB', '13 inch 16GB', '15 inch 16GB'],
    },
    { name: 'Tablet', slug: 'tablet', price: 32900, variants: ['32GB', '128GB'] },
    { name: 'Wireless Optical Mouse', slug: 'wireless-optical-mouse', price: 1899, variants: ['Standard'] },
    {
        name: 'Mechanical Keyboard',
        slug: 'mechanical-keyboard',
        price: 9999,
        variants: ['Red', 'Brown', 'Blue'],
    },
    { name: 'Curvy Monitor', slug: 'curvy-monitor', price: 14374, variants: ['24 inch', '27 inch'] },
    { name: 'Gaming PC', slug: 'gaming-pc', price: 99999, variants: ['240GB SSD', '120GB SSD'] },
    { name: 'Hard Drive', slug: 'hard-drive', price: 7896, variants: ['1TB', '2TB', '4TB'] },
    { name: 'Clacky Keyboard', slug: 'clacky-keyboard', price: 14500, variants: ['Standard'] },
    { name: 'Ethernet Cable', slug: 'ethernet-cable', price: 1000, variants: ['1m', '5m'] },
    { name: 'USB Cable', slug: 'usb-cable', price: 500, variants: ['0.5m', '1m'] },
    { name: 'Instant Camera', slug: 'instant-camera', price: 17499, variants: ['Standard'] },
    { name: 'Camera Lens', slug: 'camera-lens', price: 10400, variants: ['50mm', '85mm'] },
    { name: 'Tripod', slug: 'tripod', price: 1498, variants: ['Standard'] },
    { name: 'Spiky Cactus', slug: 'spiky-cactus', price: 1999, variants: ['Mini', 'Large'] },
];

const COLLECTIONS = [
    { name: 'Computers', slug: 'computers', term: 'Laptop' },
    { name: 'Peripherals', slug: 'peripherals', term: 'Keyboard' },
    { name: 'Photo', slug: 'photo', term: 'Camera' },
];

/**
 * What a preset leaves out and the scenarios rely on: every country, a zone for each continent
 * (the default zone of the Market is Europe), a standard tax rate of 20 for each zone, a small
 * global catalog with stock, and three collections.
 */
async function seedSharedBase(scenario: ScenarioContext): Promise<void> {
    const { app, globalCtx } = scenario;
    const connection = app.get(TransactionalConnection);
    const countryService = app.get(CountryService);
    const zoneService = app.get(ZoneService);
    const taxRateService = app.get(TaxRateService);
    const marketService = app.get(MarketService);
    const productService = app.get(ProductService);
    const productVariantService = app.get(ProductVariantService);

    const { items: existingCountries } = await countryService.findAll(globalCtx, { take: 500 });
    const countryIdByCode = new Map<string, ID>(existingCountries.map(c => [c.code, c.id]));
    for (const { code, name } of ISO_COUNTRIES) {
        if (countryIdByCode.has(code)) {
            continue;
        }
        const country = await countryService.create(globalCtx, {
            code,
            enabled: true,
            translations: [{ languageCode: LanguageCode.en, name }],
        });
        countryIdByCode.set(code, country.id);
    }

    const standardTax = await connection
        .getRepository(globalCtx, TaxCategory)
        .findOneOrFail({ where: { isDefault: true } });
    const zoneIds = new Map<string, ID>();
    for (const continent of ['Europe', 'Americas', 'Asia', 'Oceania', 'Africa']) {
        const memberIds = ISO_COUNTRIES.filter(c => c.continent === continent).map(
            c => countryIdByCode.get(c.code) as ID,
        );
        const zone = await zoneService.create(globalCtx, { name: continent, memberIds });
        zoneIds.set(continent, zone.id);
        await taxRateService.create(globalCtx, {
            name: `Standard Tax ${continent}`,
            enabled: true,
            value: 20,
            categoryId: standardTax.id,
            zoneId: zone.id,
        });
    }

    const store = await connection.getRepository(globalCtx, Store).findOneOrFail({ where: {} });
    await marketService.update(globalCtx, {
        id: store.defaultMarketId as ID,
        defaultTaxZoneId: zoneIds.get('Europe'),
        defaultShippingZoneId: zoneIds.get('Europe'),
    });
    const location = await connection.getRepository(globalCtx, StockLocation).findOneOrFail({ where: {} });

    for (const entry of CATALOG) {
        const product = await productService.create(globalCtx, {
            enabled: true,
            owner: { kind: OwnerKind.GLOBAL },
            translations: [
                {
                    languageCode: LanguageCode.en,
                    name: entry.name,
                    slug: entry.slug,
                    description: entry.name,
                },
            ],
        });
        await productVariantService.create(
            globalCtx,
            entry.variants.map((variant, index) => ({
                productId: product.id,
                sku: `${entry.slug.toUpperCase()}-${index + 1}`,
                taxCategoryId: standardTax.id,
                price: entry.price,
                stockLevels: [{ stockLocationId: location.id, stockOnHand: 100 }],
                translations: [{ languageCode: LanguageCode.en, name: `${entry.name} ${variant}` }],
            })),
        );
    }

    const collectionService = app.get(CollectionService);
    for (const collection of COLLECTIONS) {
        await collectionService.create(globalCtx, {
            filters: [
                {
                    code: 'variant-name-filter',
                    arguments: [
                        { name: 'operator', value: 'contains' },
                        { name: 'term', value: collection.term },
                    ],
                },
            ],
            translations: [
                {
                    languageCode: LanguageCode.en,
                    name: collection.name,
                    slug: collection.slug,
                    description: collection.name,
                },
            ],
        });
    }
}
