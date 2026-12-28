import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import { SUPER_ADMIN_USER_PASSWORD } from '@vendure/common/lib/shared-constants';
import i18next from 'i18next';
import ICU from 'i18next-icu';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { Injector } from '../../../common/injector';
import { ConfigService } from '../../../config/config.service';
import {
    StoreReadinessCheck,
    StoreReadinessCheckInput,
    StoreReadinessSharedInput,
    StoreReadinessStoreInput,
} from '../../../config/store-readiness/store-readiness-check';
import { AddressBasedTaxZoneStrategy } from '../../../config/tax/address-based-tax-zone-strategy';
import { DefaultTaxZoneStrategy } from '../../../config/tax/default-tax-zone-strategy';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import en from '../../../i18n/messages/en.json';
import { OrderTestingService } from '../../services/order-testing.service';
import { PaymentMethodService } from '../../services/payment-method.service';
import { ShippingMethodService } from '../../services/shipping-method.service';
import { StockLocationService } from '../../services/stock-location.service';
import { TaxRateService } from '../../services/tax-rate.service';
import { PasswordCipher } from '../password-cipher/password-cipher';
import { PriceResolver } from '../price-resolver/price-resolver';
import { catalogGateFailsCondition } from '../store-enabled-checker/catalog-gates';

import { DefaultZonesCheck } from './default-zones.check';
import { MarketTaxCountryCheck } from './market-tax-country.check';
import { PaymentMethodsCheck } from './payment-methods.check';
import { findRisingPrices, PricesCheck } from './prices.check';
import { SearchIndexCheck } from './search-index.check';
import { ShippingZonesCheck } from './shipping-zones';
import { ShippingCheck } from './shipping.check';
import {
    MarketStockLocationsCheck,
    SalesChannelStockLocationsCheck,
    StockLocationsCheck,
} from './stock-locations.check';
import {
    findShippingZones,
    sampleCountryCode,
    translate as translateReadiness,
} from './store-readiness-types';
import { SuperadminCredentialsCheck } from './superadmin-credentials.check';
import { TaxInclusiveRatesCheck } from './tax-inclusive-rates.check';
import { TaxRateOverlapsCheck } from './tax-rate-overlaps.check';
import { TaxRatesCheck } from './tax-rates.check';

// variantsInStore() and countIndexedVariants() limit the variant queries to the Store with SQL subqueries, which the query
// builder stand-ins below do not build. The e2e tests cover that condition.
vi.mock('../../../connection/scope/store-catalog-membership', async importOriginal => ({
    ...(await importOriginal<typeof import('../../../connection/scope/store-catalog-membership')>()),
    variantOfferedInStoreCondition: vi.fn(() => '1 = 1'),
}));
// The Market exclusions too: they read the junction tables from the connection's metadata
vi.mock('../store-enabled-checker/catalog-gates', async importOriginal => ({
    ...(await importOriginal<typeof import('../store-enabled-checker/catalog-gates')>()),
    catalogGateFailsCondition: vi.fn(() => '1 = 0'),
}));

// The messages are the English texts of en.json, translated as a request does.
const i18n = i18next.createInstance().use(ICU);
// Synchronous, as the resources are given inline
void i18n.init({
    initAsync: false,
    lng: 'en',
    resources: { en: { translation: en } },
    nsSeparator: false,
    interpolation: { escapeValue: false },
});
const translate = (key: string, variables?: Record<string, unknown>) => i18n.t(key, variables as any);

/** The context each sample order gets, so a cached tax zone does not carry over. */
const freshCtx = { fresh: true } as any;

/** A context in the default Market of the input, with every permission. */
function ctxFor(readiness: StoreReadinessCheckInput): any {
    const defaultMarket = readiness.store ? readiness.defaultMarket : undefined;
    return { translate, requireMarket: () => defaultMarket, userHasPermissions: () => true };
}

/** A fake injector that gives the services of the check by their class. */
function injector(...services: Array<[unknown, unknown]>): Injector {
    const map = new Map(services);
    return {
        get: (token: unknown) => {
            if (!map.has(token)) {
                throw new Error(`No service for ${String((token as any)?.name ?? token)}`);
            }
            return map.get(token);
        },
    } as unknown as Injector;
}

/** The check, set up with its services, and `run()` to call it in the context of its input. */
function setup<T extends StoreReadinessCheck>(check: T, ...services: Array<[unknown, unknown]>) {
    void check.init?.(injector(...services));
    return {
        check,
        run: (readiness: StoreReadinessSharedInput | StoreReadinessStoreInput) =>
            check.check(ctxFor(readiness), readiness),
    };
}

/** The input for the setup that no Store owns. */
function shared(zones: any[] = [], shippingZones = zones): StoreReadinessSharedInput {
    return { zones, shippingZones };
}

function country(code: string, enabled = true) {
    return { id: `country-${code}`, code, enabled, type: 'country' } as any;
}

function zone(id: string, members: any[], ownerStoreId: number | null = null) {
    return { id, name: `Zone ${id}`, members, ownerStoreId } as any;
}

function market(overrides: Record<string, unknown> = {}) {
    const result = {
        id: 'm-default',
        code: 'default',
        defaultLanguageCode: LanguageCode.en,
        currencyCode: CurrencyCode.USD,
        pricesIncludeTax: false,
        taxCountryCode: null,
        defaultTaxZone: { id: 'z1' },
        defaultShippingZone: { id: 'z1' },
        stockLocations: [],
        ...overrides,
    } as any;
    return {
        ...result,
        defaultTaxZoneId: (result.defaultTaxZone as { id: string } | null)?.id ?? null,
        defaultShippingZoneId: (result.defaultShippingZone as { id: string } | null)?.id ?? null,
    };
}

function input(overrides: Partial<StoreReadinessStoreInput> = {}): StoreReadinessStoreInput {
    const zones = [zone('z1', [country('DE')])];
    const defaultMarket = overrides.defaultMarket ?? market();
    return {
        newContext: () => Promise.resolve(freshCtx),
        store: {
            id: 1,
            code: 'default',
            defaultMarketId: 'm-default',
            defaultLanguageCode: LanguageCode.en,
        } as any,
        zones,
        shippingZones: zones,
        defaultMarket,
        markets: [defaultMarket],
        ...overrides,
    };
}

/** A TypeORM query builder stand-in: every chained call returns it, and the terminal calls resolve. */
function queryBuilder(results: {
    getOne?: unknown;
    getCount?: number;
    getRawMany?: unknown[];
    getRawOne?: unknown;
}) {
    const builder: any = new Proxy(
        {},
        {
            get: (_target, prop) => {
                if (prop === 'getOne') return () => Promise.resolve(results.getOne);
                if (prop === 'getCount') return () => Promise.resolve(results.getCount ?? 0);
                if (prop === 'getRawMany') return () => Promise.resolve(results.getRawMany ?? []);
                if (prop === 'getRawOne') return () => Promise.resolve(results.getRawOne);
                if (prop === 'getQuery') return () => '(subquery)';
                return () => builder;
            },
        },
    );
    return builder;
}

describe('store readiness messages and codes', () => {
    const dir = __dirname;
    const sources = [
        ...readdirSync(dir)
            .filter(file => file.endsWith('.ts') && !file.endsWith('.spec.ts'))
            .map(file => readFileSync(path.join(dir, file), 'utf8')),
        readFileSync(path.join(dir, '../../services/store-readiness.service.ts'), 'utf8'),
    ].join('\n');

    it('every message of en.json is used by a check or by the service', () => {
        const unused = Object.keys(en.message['store-readiness']).filter(
            key => !sources.includes(`'${key}'`),
        );
        expect(unused).toEqual([]);
    });

    // A script's context has no translation function, and translates a key to the key itself
    it('translates with the server messages when the context has no translation of its own', async () => {
        await i18next.use(ICU).init({
            initAsync: false,
            lng: 'en',
            fallbackLng: 'en',
            resources: { en: { translation: en } },
            nsSeparator: false,
            interpolation: { escapeValue: false },
        });
        const scriptCtx = { translate: (key: string) => key, languageCode: 'en' } as any;
        expect(translateReadiness(scriptCtx, 'no-market', { store: 'second' })).toBe(
            'Store "second" has no market, so none of its product variants have a price.',
        );
    });

    it('every finding code is namespaced, lower-case and unique', () => {
        const codes = [...sources.matchAll(/code: '(store\.[^']+)'/g)].map(match => match[1]);
        expect(codes.length).toBeGreaterThan(20);
        expect(codes.filter(code => !/^store\.[a-z]+([.-][a-z]+)*$/.test(code))).toEqual([]);
        expect(new Set(codes).size).toBe(codes.length);
    });
});

const checkDefaultZones = (readiness: StoreReadinessStoreInput) =>
    setup(new DefaultZonesCheck()).run(readiness);

describe('DefaultZonesCheck', () => {
    it('reports both missing default zones of a Market', async () => {
        const findings = await checkDefaultZones(
            input({ defaultMarket: market({ defaultTaxZone: null, defaultShippingZone: null }) }),
        );
        expect(findings.map(f => f.code)).toEqual([
            'store.market.no-default-tax-zone',
            'store.market.no-default-shipping-zone',
        ]);
        expect(findings[0]).toMatchObject({
            severity: 'ERROR',
            storeId: 1,
            entityType: 'Market',
            entityId: 'm-default',
        });
        expect(findings[0].message).toContain('Market "default" of store "default"');
        expect(findings[0].fixes).toEqual([]);
    });

    it('checks every Market of the Store the same way, and reports nothing when both are set', async () => {
        const eu = market({ id: 'eu', code: 'eu', defaultTaxZone: null });
        const findings = await checkDefaultZones(input({ markets: [market(), eu] }));
        expect(findings.map(f => f.code)).toEqual(['store.market.no-default-tax-zone']);
        expect(findings[0].message).toContain('Market "eu"');
        expect(await checkDefaultZones(input())).toEqual([]);
        expect(await checkDefaultZones(shared() as any)).toEqual([]);
    });
});

describe('findShippingZones and ShippingZonesCheck', () => {
    const zones = [
        zone('z1', [country('DE'), country('AT', false)]),
        zone('z2', [country('FR', false)]),
        zone('z3', []),
    ];

    it('keeps zones with an enabled country', () => {
        expect(findShippingZones(zones).map(z => z.id)).toEqual(['z1']);
    });

    it('warns about the global zones with no enabled country, for the shared setup', async () => {
        const findings = await setup(new ShippingZonesCheck()).run(shared(zones));
        expect(findings.map(f => [f.code, f.severity, f.entityType, f.entityId, f.storeId])).toEqual([
            ['store.zone.no-enabled-country', 'WARNING', 'Zone', 'z2', undefined],
            ['store.zone.no-enabled-country', 'WARNING', 'Zone', 'z3', undefined],
        ]);
        expect(findings[0].fixes[0]).toMatchObject({ id: 'country.enable', input: { codes: ['FR'] } });
        expect(findings[1].fixes[0]).toMatchObject({ id: 'zone.update-members', input: { id: 'z3' } });
    });

    it('warns about the zones a Store owns, for that Store, and about the global ones for no Store', async () => {
        const mixed = [zone('global', [], null), zone('owned', [], 1)];
        const check = setup(new ShippingZonesCheck());
        const forStore = await check.run(input({ zones: mixed, shippingZones: [] }));
        expect(forStore.map(f => [f.entityId, f.storeId])).toEqual([['owned', 1]]);
        const forShared = await check.run(shared(mixed));
        expect(forShared.map(f => [f.entityId, f.storeId])).toEqual([['global', undefined]]);
    });

    it('samples the first enabled country by code', () => {
        expect(sampleCountryCode(zone('z', [country('FR'), country('AT', false), country('DE')]))).toBe('DE');
    });
});

/** Picks the zone that contains the country, like the address-based strategy. */
const byAddress = {
    determineTaxZone: (_ctx: unknown, zones: any[], ch: any, order?: any) =>
        zones.find(z => z.members.some((m: any) => m.code === order?.shippingAddress?.countryCode)) ??
        ch.defaultTaxZone,
} as any;

const defaultStrategy = {
    determineTaxZone: (_ctx: unknown, _zones: unknown, ch: any) => ch.defaultTaxZone,
} as any;

/** The check, set up with the services it reads from the injector. */
const checkTaxRates = (
    readiness: StoreReadinessStoreInput,
    deps: { connection: any; taxRateService: any; taxZoneStrategy: any },
) =>
    setup(
        new TaxRatesCheck(),
        [TransactionalConnection, deps.connection],
        [TaxRateService, deps.taxRateService],
        [ConfigService, { taxOptions: { taxZoneStrategy: deps.taxZoneStrategy } }],
    ).run(readiness);

const checkTaxInclusiveRates = (
    readiness: StoreReadinessStoreInput,
    deps: { connection: any; taxRateService: any; taxZoneStrategy: any },
) =>
    setup(
        new TaxInclusiveRatesCheck(),
        [TransactionalConnection, deps.connection],
        [TaxRateService, deps.taxRateService],
        [ConfigService, { taxOptions: { taxZoneStrategy: deps.taxZoneStrategy } }],
    ).run(readiness);

const checkMarketTaxCountry = (readiness: StoreReadinessStoreInput, connection: any) =>
    setup(new MarketTaxCountryCheck(), [TransactionalConnection, connection]).run(readiness);

describe('TaxRatesCheck', () => {
    const fr = country('FR');
    const de = country('DE');
    const be = country('BE');
    const europe = zone('eu', [fr, de, be, country('NL', false), { ...country('BY'), type: 'province' }]);
    const shippingOnly = zone('pacific', [country('NZ')]);

    function connection(categoryIds: string[]) {
        return {
            getRepository: () => ({
                createQueryBuilder: () =>
                    queryBuilder({ getRawMany: categoryIds.map(taxCategoryId => ({ taxCategoryId })) }),
                find: () => Promise.resolve(categoryIds.map(id => ({ id, name: 'Standard' }))),
            }),
        } as any;
    }

    /** A rate exists only where `rates` says, keyed by "<zone id>" or "<country code>". */
    function taxRateService(rates: string[]) {
        const find = (target: { countryCode?: string; zone: { id: string } }) =>
            (target.countryCode && rates.includes(target.countryCode)) || rates.includes(target.zone.id)
                ? { id: 'rate' }
                : undefined;
        return {
            findApplicableTaxRate: vi.fn(
                (_ctx: unknown, target: { countryCode?: string; zone: { id: string } }) =>
                    Promise.resolve(find(target)),
            ),
            findIncludedTaxRate: vi.fn((_ctx: unknown, ch: any) =>
                Promise.resolve(
                    find({ countryCode: ch.taxCountryCode ?? undefined, zone: ch.defaultTaxZone }),
                ),
            ),
        } as any;
    }

    function taxInput(defaultTaxZone: unknown, shippingZones: any[]) {
        return input({
            defaultMarket: market({ defaultTaxZone }),
            zones: [europe, shippingOnly],
            shippingZones,
        });
    }

    it('checks the tax zone that the strategy picks for each country, and an order with no address', async () => {
        const service = taxRateService(['DE']);
        const findings = await checkTaxRates(taxInput(europe, [europe]), {
            connection: connection(['tc1']),
            taxRateService: service,
            taxZoneStrategy: byAddress,
        });
        expect(findings).toHaveLength(1);
        expect(findings[0]).toMatchObject({
            code: 'store.tax.no-rate',
            entityType: 'Zone',
            entityId: 'eu',
            taxCategoryId: 'tc1',
            storeId: 1,
        });
        // A disabled country and a province are not places an order ships to.
        expect(findings[0].message).toContain('orders to BE, FR and orders with no address yet');
        expect(findings[0].message).not.toMatch(/NL|BY/);
        expect(service.findApplicableTaxRate).toHaveBeenCalledTimes(4);
    });

    it('reports no gap for a shipping-only zone when the strategy always uses the default tax zone', async () => {
        const findings = await checkTaxRates(taxInput(europe, [europe, shippingOnly]), {
            connection: connection(['tc1']),
            taxRateService: taxRateService(['eu']),
            taxZoneStrategy: defaultStrategy,
        });
        expect(findings).toEqual([]);
    });

    it('reports a shipping-only zone when the strategy picks it by address', async () => {
        const findings = await checkTaxRates(taxInput(europe, [europe, shippingOnly]), {
            connection: connection(['tc1']),
            taxRateService: taxRateService(['eu']),
            taxZoneStrategy: byAddress,
        });
        expect(findings.map(f => [f.entityId, f.message.includes('orders to NZ')])).toEqual([
            ['pacific', true],
        ]);
    });

    it('leaves the default tax zone of a tax-inclusive market to checkTaxInclusiveRates', async () => {
        const findings = await checkTaxRates(
            input({
                defaultMarket: market({ pricesIncludeTax: true, defaultTaxZone: europe }),
                zones: [europe, shippingOnly],
                shippingZones: [europe, shippingOnly],
            }),
            {
                connection: connection(['tc1']),
                taxRateService: taxRateService([]),
                taxZoneStrategy: byAddress,
            },
        );
        expect(findings.map(f => f.entityId)).toEqual(['pacific']);
    });

    it('looks the rate up for the tax country, as checkout does', async () => {
        // No order to FR gets the DE rate: the tax country only applies with no shipping country.
        const service = taxRateService(['DE']);
        const findings = await checkTaxRates(
            input({
                defaultMarket: market({ defaultTaxZone: europe, taxCountryCode: 'DE' }),
                zones: [europe],
                shippingZones: [europe],
            }),
            { connection: connection(['tc1']), taxRateService: service, taxZoneStrategy: byAddress },
        );
        expect(findings).toHaveLength(1);
        expect(findings[0].message).toContain('orders to BE, FR');
        expect(findings[0].message).not.toContain('orders with no address yet');
    });

    it('applies no country rate where a reverse-charge strategy returns no tax country', async () => {
        const reverseCharge = { ...byAddress, determineTaxCountryCode: () => undefined };
        const findings = await checkTaxRates(taxInput(europe, [europe]), {
            connection: connection(['tc1']),
            taxRateService: taxRateService(['DE', 'FR', 'BE']),
            taxZoneStrategy: reverseCharge,
        });
        expect(findings).toHaveLength(1);
        expect(findings[0].message).toContain('orders to BE, DE, FR and orders with no address yet');
    });

    it('gives a billing-address strategy sample orders with a billing address', async () => {
        const byBilling = {
            ...byAddress,
            determineTaxCountryCode: (_ctx: unknown, _ch: unknown, _zone: unknown, order?: any) =>
                order && order.billingAddress.countryCode,
        };
        const findings = await checkTaxRates(taxInput(europe, [europe]), {
            connection: connection(['tc1']),
            taxRateService: taxRateService(['DE']),
            taxZoneStrategy: byBilling,
        });
        // The sample orders have no billing country, so no country rate applies to them.
        expect(findings[0].message).toContain('orders to BE, DE, FR and orders with no address yet');
    });

    it('reports the default tax zone of a tax-inclusive market whose included rate is known', async () => {
        const findings = await checkTaxRates(
            input({
                defaultMarket: market({
                    pricesIncludeTax: true,
                    defaultTaxZone: europe,
                    taxCountryCode: 'DE',
                }),
                zones: [europe],
                shippingZones: [europe],
            }),
            {
                connection: connection(['tc1']),
                taxRateService: taxRateService(['DE']),
                taxZoneStrategy: byAddress,
            },
        );
        expect(findings.map(f => f.entityId)).toEqual(['eu']);
    });

    it('reports nothing when the store has no variants', async () => {
        expect(
            await checkTaxRates(input(), {
                connection: connection([]),
                taxRateService: {} as any,
                taxZoneStrategy: defaultStrategy,
            }),
        ).toEqual([]);
    });
});

describe('TaxInclusiveRatesCheck', () => {
    const europe = zone('eu', [country('DE'), country('FR'), country('BE'), country('NL', false)]);
    const pacific = zone('pacific', [country('NZ')]);

    function connection(categoryIds: string[]) {
        return {
            getRepository: () => ({
                createQueryBuilder: () =>
                    queryBuilder({ getRawMany: categoryIds.map(taxCategoryId => ({ taxCategoryId })) }),
                find: () => Promise.resolve(categoryIds.map(id => ({ id, name: `Category ${id}` }))),
                // Every code is a country but XX
                findOne: ({ where }: { where: { code: string } }) =>
                    Promise.resolve(where.code === 'XX' ? null : country(where.code)),
            }),
        } as any;
    }

    /**
     * Zone rates exist for the given tax category IDs, on any zone, and country rates for the given
     * country codes, for any tax category.
     */
    function taxRateService(categoriesWithZoneRate: string[], countriesWithRate: string[] = []) {
        const find = (countryCode: string | undefined, categoryId: string) =>
            countryCode && countriesWithRate.includes(countryCode)
                ? { id: 'country-rate', regionId: `country-${countryCode}` }
                : categoriesWithZoneRate.includes(categoryId)
                  ? { id: 'zone-rate', regionId: null }
                  : undefined;
        return {
            findApplicableTaxRate: vi.fn(
                (_ctx: unknown, target: { countryCode?: string }, categoryId: string) =>
                    Promise.resolve(find(target.countryCode, categoryId)),
            ),
            findIncludedTaxRate: vi.fn((_ctx: unknown, ch: any, categoryId: string) =>
                Promise.resolve(find(ch.taxCountryCode ?? undefined, categoryId)),
            ),
        } as any;
    }

    function inclusiveInput(overrides: Record<string, unknown> = {}, shippingZones = [europe]) {
        return input({
            defaultMarket: market({ pricesIncludeTax: true, defaultTaxZone: { id: 'eu' }, ...overrides }),
            zones: [europe, pacific],
            shippingZones,
        });
    }

    it('reports each tax category with no zone rate on the default tax zone, with a fix', async () => {
        const service = taxRateService(['tc1']);
        const findings = await checkTaxInclusiveRates(inclusiveInput(), {
            connection: connection(['tc1', 'tc2']),
            taxRateService: service,
            taxZoneStrategy: byAddress,
        });
        expect(findings).toHaveLength(1);
        expect(findings[0]).toMatchObject({
            code: 'store.tax.inclusive-rate-unknown',
            severity: 'ERROR',
            storeId: 1,
            entityType: 'Zone',
            entityId: 'eu',
            taxCategoryId: 'tc2',
            fixes: [
                {
                    id: 'tax-rate.create',
                    input: {
                        name: 'Category tc2 Zone eu',
                        taxCategoryId: 'tc2',
                        target: { zoneId: 'eu' },
                    },
                },
            ],
        });
        expect(findings[0].message).toContain('Market "default" of store "default"');
        expect(findings[0].message).toContain('"Category tc2"');
        expect(findings[0].message).toContain('it has no tax country');
        // The lookup the price calculation makes
        expect(service.findIncludedTaxRate).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ id: 'm-default' }),
            'tc2',
        );
    });

    it('suggests a country of the default zone with a country rate as the tax country', async () => {
        const [finding] = await checkTaxInclusiveRates(inclusiveInput(), {
            connection: connection(['tc1']),
            taxRateService: taxRateService([], ['FR']),
            taxZoneStrategy: byAddress,
        });
        expect(finding.fixes.map(f => f.id)).toEqual(['tax-rate.create']);
        expect(finding.message).toContain('Set the "taxCountryCode" of the market to FR');
    });

    it('leaves the tax country to the merchant when several countries of the zone have a rate', async () => {
        const [finding] = await checkTaxInclusiveRates(inclusiveInput(), {
            connection: connection(['tc1']),
            taxRateService: taxRateService([], ['BE', 'FR']),
            taxZoneStrategy: byAddress,
        });
        expect(finding.message).toContain('normally your own');
    });

    it('ignores a disabled country when it suggests a tax country', async () => {
        // NL is disabled, so FR is the only candidate
        const [finding] = await checkTaxInclusiveRates(inclusiveInput(), {
            connection: connection(['tc1']),
            taxRateService: taxRateService([], ['FR', 'NL']),
            taxZoneStrategy: byAddress,
        });
        expect(finding.message).toContain('Set the "taxCountryCode" of the market to FR');
    });

    it('leaves a tax country that is not a country to checkMarketTaxCountry', async () => {
        expect(
            await checkTaxInclusiveRates(inclusiveInput({ taxCountryCode: 'XX' }), {
                connection: connection(['tc1']),
                taxRateService: taxRateService([]),
                taxZoneStrategy: byAddress,
            }),
        ).toEqual([]);
    });

    it('reports nothing when the tax country has a country rate, with no zone rate', async () => {
        expect(
            await checkTaxInclusiveRates(inclusiveInput({ taxCountryCode: 'DE' }), {
                connection: connection(['tc1']),
                taxRateService: taxRateService([], ['DE']),
                taxZoneStrategy: byAddress,
            }),
        ).toEqual([]);
    });

    it('offers a country rate for a tax country that has none', async () => {
        const [finding] = await checkTaxInclusiveRates(inclusiveInput({ taxCountryCode: 'BE' }), {
            connection: connection(['tc1']),
            taxRateService: taxRateService([], ['DE']),
            taxZoneStrategy: byAddress,
        });
        expect(finding.message).toContain('its tax country BE has no enabled country rate for it');
        expect(finding.fixes[0]).toMatchObject({
            id: 'tax-rate.create',
            input: { taxCategoryId: 'tc1', target: { countryCode: 'BE' } },
        });
        // Orders with no address get BE as tax country, which has no rate.
        expect(finding.message).toContain('orders with no address yet and orders to BE, FR are taxed at 0%');
    });

    it('names the orders in the default zone that are taxed at 0%', async () => {
        const [finding] = await checkTaxInclusiveRates(inclusiveInput(), {
            connection: connection(['tc1']),
            taxRateService: taxRateService([], ['DE']),
            taxZoneStrategy: byAddress,
        });
        // DE has a country rate, and NL is disabled.
        expect(finding.message).toContain(
            'In "Zone eu", orders with no address yet and orders to BE, FR are taxed at 0%.',
        );
    });

    it('names the effect outside the default zone only when the store ships outside it', async () => {
        const inside = await checkTaxInclusiveRates(inclusiveInput(), {
            connection: connection(['tc1']),
            taxRateService: taxRateService([]),
            taxZoneStrategy: byAddress,
        });
        expect(inside[0].message).not.toContain('on top of the full entered price');
        const outside = await checkTaxInclusiveRates(inclusiveInput({}, [europe, pacific]), {
            connection: connection(['tc1']),
            taxRateService: taxRateService([]),
            taxZoneStrategy: byAddress,
        });
        expect(outside[0].message).toContain(
            "Orders taxed in another zone pay that zone's tax on top of the full entered price.",
        );
    });

    it('names the shipping countries that the strategy taxes in the default zone', async () => {
        const [finding] = await checkTaxInclusiveRates(inclusiveInput({}, [europe, pacific]), {
            connection: connection(['tc1']),
            taxRateService: taxRateService([], ['DE']),
            taxZoneStrategy: defaultStrategy,
        });
        // Every order gets the default tax zone, so NZ is taxed at 0% there, and no order is taxed
        // in another zone.
        expect(finding.message).toContain(
            'In "Zone eu", orders with no address yet and orders to BE, FR, NZ are taxed at 0%.',
        );
        expect(finding.message).not.toContain('on top of the full entered price');
    });

    it('reports nothing for a market whose prices exclude tax', async () => {
        const service = taxRateService([]);
        expect(
            await checkTaxInclusiveRates(input({ defaultMarket: market({ pricesIncludeTax: false }) }), {
                connection: connection(['tc1']),
                taxRateService: service,
                taxZoneStrategy: byAddress,
            }),
        ).toEqual([]);
        expect(service.findIncludedTaxRate).not.toHaveBeenCalled();
    });

    it('leaves a market with no default tax zone to the default-zones check', async () => {
        expect(
            await checkTaxInclusiveRates(inclusiveInput({ defaultTaxZone: undefined }), {
                connection: connection(['tc1']),
                taxRateService: taxRateService([]),
                taxZoneStrategy: byAddress,
            }),
        ).toEqual([]);
    });

    it('reports nothing when the store has no variants', async () => {
        expect(
            await checkTaxInclusiveRates(inclusiveInput(), {
                connection: connection([]),
                taxRateService: taxRateService([]),
                taxZoneStrategy: byAddress,
            }),
        ).toEqual([]);
    });
});

describe('MarketTaxCountryCheck', () => {
    const europe = zone('eu', [country('DE'), country('FR')]);

    function connection(countryCodes: string[]) {
        return {
            getRepository: () => ({
                findOne: ({ where }: { where: { code: string } }) =>
                    Promise.resolve(countryCodes.includes(where.code) ? country(where.code) : null),
            }),
        } as any;
    }

    function taxCountryInput(taxCountryCode: string | null) {
        return input({
            defaultMarket: market({ defaultTaxZone: { id: 'eu' }, taxCountryCode }),
            zones: [europe],
        });
    }

    it('reports nothing for a tax country in the default tax zone, or none', async () => {
        expect(await checkMarketTaxCountry(taxCountryInput('DE'), connection(['DE']))).toEqual([]);
        expect(await checkMarketTaxCountry(taxCountryInput(null), connection([]))).toEqual([]);
    });

    it('warns about a tax country outside the default tax zone', async () => {
        const findings = await checkMarketTaxCountry(taxCountryInput('CH'), connection(['CH']));
        expect(findings).toHaveLength(1);
        expect(findings[0]).toMatchObject({
            code: 'store.market.tax-country-outside-default-zone',
            severity: 'WARNING',
            storeId: 1,
            entityType: 'Market',
            entityId: 'm-default',
            fixes: [{ id: 'zone.update-members', input: { id: 'eu' } }],
        });
    });

    it('leaves a market whose default tax zone is missing to the default-zones check', async () => {
        const missingZone = input({
            defaultMarket: market({ defaultTaxZone: { id: 'gone' }, taxCountryCode: 'CH' }),
            zones: [europe],
        });
        expect(await checkMarketTaxCountry(missingZone, connection(['CH']))).toEqual([]);
    });

    it('describes the effect for prices that include tax, or not', async () => {
        const [net] = await checkMarketTaxCountry(taxCountryInput('CH'), connection(['CH']));
        expect(net.message).toContain('orders with no address are taxed at the zone rate');
        const inclusive = input({
            defaultMarket: market({
                defaultTaxZone: { id: 'eu' },
                taxCountryCode: 'CH',
                pricesIncludeTax: true,
            }),
            zones: [europe],
        });
        const [gross] = await checkMarketTaxCountry(inclusive, connection(['CH']));
        expect(gross.message).toContain('the entered prices are split at the zone rate');
    });

    it('reports a tax country that is not the code of a country', async () => {
        const findings = await checkMarketTaxCountry(taxCountryInput('XX'), connection(['DE']));
        expect(findings).toHaveLength(1);
        expect(findings[0]).toMatchObject({
            code: 'store.market.tax-country-unknown',
            severity: 'ERROR',
            fixes: [],
        });
    });
});

const checkTaxRateOverlaps = (
    taxRateService: any,
    taxZoneStrategy: any,
    readiness: StoreReadinessSharedInput | StoreReadinessStoreInput = shared(),
) =>
    setup(
        new TaxRateOverlapsCheck(),
        [TaxRateService, taxRateService],
        [ConfigService, { taxOptions: { taxZoneStrategy } }],
    ).run(readiness);

describe('TaxRateOverlapsCheck', () => {
    const taxRateService = {
        findOverlappingZoneRates: () =>
            Promise.resolve([
                { countryCode: 'AT', taxCategoryId: 'tc1', taxRates: [{ name: 'A' }, { name: 'B' }] },
            ]),
    } as any;

    it('reports each overlap as a warning with a country-rate fix', async () => {
        const [finding] = await checkTaxRateOverlaps(taxRateService, new AddressBasedTaxZoneStrategy());
        expect(finding).toMatchObject({
            code: 'store.tax.ambiguous-zone-rates',
            severity: 'WARNING',
            countryCode: 'AT',
            taxCategoryId: 'tc1',
        });
        expect(finding.fixes[0]).toMatchObject({
            id: 'tax-rate.create',
            input: { target: { countryCode: 'AT' } },
        });
    });

    it('reports nothing with the default strategy, which never picks a zone by address', async () => {
        expect(await checkTaxRateOverlaps(taxRateService, new DefaultTaxZoneStrategy())).toEqual([]);
    });

    // The check reads the capability, not the class, so a custom strategy can declare it
    it('reports nothing with any strategy whose tax zone comes from the Market', async () => {
        const custom = { taxZoneSource: 'market', determineTaxZone: () => undefined } as any;
        expect(await checkTaxRateOverlaps(taxRateService, custom)).toEqual([]);
    });

    it('reports only the overlaps with a rate of the Store, for a Store', async () => {
        const overlap = (countryCode: string, ownerStoreId: number | null) => ({
            countryCode,
            taxCategoryId: 1,
            taxRates: [
                { name: 'a', ownerStoreId },
                { name: 'b', ownerStoreId: null },
            ],
        });
        const service = {
            findOverlappingZoneRates: () => Promise.resolve([overlap('DE', null), overlap('AT', 2)]),
        } as any;
        const findings = await checkTaxRateOverlaps(
            service,
            new AddressBasedTaxZoneStrategy(),
            input({ store: { id: 2, code: 'two' } as any }),
        );
        expect(findings.map(f => [f.countryCode, f.storeId])).toEqual([['AT', 2]]);
    });
});

const checkPrices = (readiness: StoreReadinessStoreInput, connection: any, priceResolver: any) =>
    setup(new PricesCheck(), [TransactionalConnection, connection], [PriceResolver, priceResolver]).run(
        readiness,
    );

describe('PricesCheck', () => {
    // No variant has tiers, and every count of unpriced variants is the one for its currency. The
    // Seller Listing query reads the rows of its currency.
    function connection(
        unpriced: Record<string, number>,
        sellerRows: Record<string, Array<{ sellerName: string; missing: string }>> = {},
    ) {
        let currency = '';
        let sellerQuery = false;
        const builder: any = new Proxy(
            {},
            {
                get: (_target, prop) => {
                    if (prop === 'getRawMany') {
                        return () => Promise.resolve(sellerQuery ? (sellerRows[currency] ?? []) : []);
                    }
                    if (prop === 'getCount') return () => Promise.resolve(unpriced[currency] ?? 0);
                    if (prop === 'getQuery') return () => '(subquery)';
                    if (prop === 'setParameters') {
                        return (parameters: { currencyCode?: string }) => {
                            currency = parameters.currencyCode ?? currency;
                            return builder;
                        };
                    }
                    if (prop === 'andWhere') {
                        return (_sql: string, params?: { priceCurrencyCode?: string }) => {
                            if (params?.priceCurrencyCode) {
                                sellerQuery = true;
                                currency = params.priceCurrencyCode;
                            }
                            return builder;
                        };
                    }
                    return () => builder;
                },
            },
        );
        return {
            getRepository: () => ({
                createQueryBuilder: () => builder,
            }),
        } as any;
    }

    // A Market sells in its own currency only, so the USD Market isn't checked in EUR
    it('reports each Market whose currency some variants have no price in', async () => {
        const findings = await checkPrices(
            input({
                markets: [
                    market({ id: 2, code: 'main', currencyCode: CurrencyCode.EUR }),
                    market({ id: 1, code: 'us', currencyCode: CurrencyCode.USD }),
                ],
            }),
            connection({ EUR: 2 }),
            {} as any,
        );
        expect(findings).toEqual([
            expect.objectContaining({
                code: 'store.market.missing-prices',
                severity: 'ERROR',
                storeId: 1,
                // The Market and count as data, so no client reads them from the message
                missingPrices: {
                    storeId: 1,
                    marketId: 2,
                    marketCode: 'main',
                    currencyCode: CurrencyCode.EUR,
                    totalItems: 2,
                },
            }),
        ]);
        expect(findings[0].message).toMatch(/^2 product variant\(s\) .* in EUR in market "main"/);
        // OSS-2002 — a variant the Market excludes cannot be bought there, so its missing price is no gap
        expect(catalogGateFailsCondition).toHaveBeenCalledWith(
            expect.anything(),
            { marketId: 2 },
            'variant',
            'NOT_IN_MARKET',
        );
    });

    it("warns of each Seller's LISTED Listings without a price in a currency of the Store's Markets", async () => {
        const findings = await checkPrices(
            input({
                markets: [
                    market({ id: 2, code: 'main', currencyCode: CurrencyCode.EUR }),
                    market({ id: 1, code: 'us', currencyCode: CurrencyCode.USD }),
                ],
            }),
            connection({}, { EUR: [{ sellerName: 'Acme', missing: '2' }] }),
            {} as any,
        );
        expect(findings).toEqual([
            expect.objectContaining({
                code: 'store.seller-listings-missing-prices',
                severity: 'WARNING',
                storeId: 1,
            }),
        ]);
        expect(findings[0].message).toMatch(/^2 approved listing\(s\) of seller "Acme" .* in EUR/);
    });
});

describe('findRisingPrices', () => {
    const scope = { storeId: 1, marketId: 1, currencyCode: CurrencyCode.USD };
    const resolver = (prices: Record<string, number>) =>
        ({
            resolveBuyerPrices: (
                _ctx: unknown,
                items: Array<{ productVariantId: number; quantity: number }>,
            ) =>
                Promise.resolve(
                    items.map(({ productVariantId, quantity }) => {
                        const price = prices[`${productVariantId}:${quantity}`];
                        return price === undefined ? undefined : { price };
                    }),
                ),
        }) as any;

    it('finds the variants whose price rises from one tier quantity to a higher one', async () => {
        const rising = await findRisingPrices(
            {} as any,
            resolver({
                // falls
                '1:1': 100,
                '1:10': 90,
                // rises only between the two tiers, listed out of order
                '2:1': 100,
                '2:10': 80,
                '2:20': 90,
                // equal
                '3:1': 100,
                '3:10': 100,
                // no price at 1, then falls
                '4:10': 100,
                '4:20': 90,
            }),
            scope,
            new Map([
                [1, [10]],
                [2, [20, 10]],
                [3, [10]],
                [4, [10, 20]],
            ]),
        );
        expect(rising).toEqual(['2']);
    });
});

describe('SearchIndexCheck', () => {
    const indexedAt = new Date('2026-12-01T10:00:00Z');
    const before = new Date('2026-11-30T10:00:00Z');
    const after = new Date('2026-12-02T10:00:00Z');

    function marketOf(code: string, updatedAt = before, overrides: Record<string, unknown> = {}) {
        const defaultTaxZone = { id: 'z1' };
        return {
            id: `m-${code}`,
            code,
            currencyCode: CurrencyCode.USD,
            updatedAt,
            defaultTaxZone,
            defaultTaxZoneId: defaultTaxZone.id,
            ...overrides,
        } as any;
    }

    /** The default strategy: the Market's default tax Zone, as the indexer uses without an Order. */
    const strategy = new DefaultTaxZoneStrategy();
    const check = (readiness: StoreReadinessStoreInput, conn: any, taxZoneStrategy: any = strategy) =>
        setup(
            new SearchIndexCheck(),
            [TransactionalConnection, conn],
            [ConfigService, { taxOptions: { taxZoneStrategy } }],
        ).run(readiness);

    /**
     * Each repository answers its own query: the variants of the Store, the rows of each Market
     * keyed by Market id, and the newest changes to the price lists and their entries.
     */
    function connection(options: {
        hasIndex?: boolean;
        variants: number;
        indexed?: Record<string, number>;
        lists?: { updatedAt?: Date; validFrom?: Date; validUntil?: Date };
        entryUpdatedAt?: Date;
    }) {
        const searchPriceQueryBuilder = () => {
            let marketId: string | undefined;
            const qb: any = {
                select: () => qb,
                addSelect: () => qb,
                andWhere: () => qb,
                where: (_sql: string, params: { marketId: string }) => {
                    marketId = params.marketId;
                    return qb;
                },
                getRawOne: () => {
                    const indexed = options.indexed?.[marketId as string] ?? 0;
                    return Promise.resolve({
                        indexed: String(indexed),
                        indexedAt: indexed ? indexedAt : null,
                    });
                },
            };
            return qb;
        };
        const repositories = new Map<string, any>([
            ['ProductVariant', { createQueryBuilder: () => queryBuilder({ getCount: options.variants }) }],
            ['SearchPrice', { createQueryBuilder: searchPriceQueryBuilder }],
            ['PriceList', { createQueryBuilder: () => queryBuilder({ getRawOne: options.lists ?? {} }) }],
            [
                'PriceListEntry',
                {
                    createQueryBuilder: () =>
                        queryBuilder({ getRawOne: { updatedAt: options.entryUpdatedAt ?? null } }),
                },
            ],
        ]);
        return {
            rawConnection: {
                hasMetadata: () => options.hasIndex ?? true,
                // The raw dates are Dates already, so they are not hydrated
                getMetadata: () => ({ findColumnWithPropertyName: () => undefined }),
            },
            getRepository: (_ctx: unknown, entity: { name: string }) => repositories.get(entity.name),
        } as any;
    }

    const codesOf = (findings: Array<{ code: string; severity: string }>) =>
        findings.map(f => [f.code, f.severity]);

    it('reports a Market with no rows as an error, and one with fewer rows than variants', async () => {
        const markets = [marketOf('eu'), marketOf('us'), marketOf('uk')];
        const findings = await check(
            input({ markets }),
            connection({ variants: 5, indexed: { 'm-us': 2, 'm-uk': 5 } }),
        );
        expect(codesOf(findings)).toEqual([
            ['store.search.index-missing', 'ERROR'],
            ['store.search.index-incomplete', 'WARNING'],
        ]);
        expect(findings[0].message).toContain('Market "eu"');
        expect(findings[1].message).toContain('Market "us" of store "default" holds 2 of its 5');
    });

    it('skips a Market for which the tax zone strategy picks no Zone, as the indexer does', async () => {
        const markets = [marketOf('eu', before, { defaultTaxZone: null, defaultTaxZoneId: null })];
        expect(await check(input({ markets }), connection({ variants: 5 }))).toEqual([]);
    });

    it('checks a Market without a default tax zone for which the strategy picks a Zone by its tax country', async () => {
        const byTaxCountry = {
            determineTaxZone: (_ctx: unknown, zones: any[], m: any) =>
                zones.find(candidate =>
                    candidate.members.some((member: any) => member.code === m.taxCountryCode),
                ),
        };
        const markets = [
            marketOf('de', before, { defaultTaxZone: null, defaultTaxZoneId: null, taxCountryCode: 'DE' }),
        ];
        const findings = await check(input({ markets }), connection({ variants: 5 }), byTaxCountry);
        expect(codesOf(findings)).toEqual([['store.search.index-missing', 'ERROR']]);
    });

    it('warns when the Market, a price list or an entry changed since the newest row', async () => {
        const indexed = { 'm-eu': 5 };
        const checkStale = (marketUpdatedAt: Date, lists = {}, entryUpdatedAt?: Date) =>
            check(
                input({ markets: [marketOf('eu', marketUpdatedAt)] }),
                connection({ variants: 5, indexed, lists, entryUpdatedAt }),
            );
        expect(await checkStale(before, { updatedAt: before }, before)).toEqual([]);
        for (const findings of [
            await checkStale(after),
            await checkStale(before, { updatedAt: after }),
            await checkStale(before, { validFrom: after }),
            await checkStale(before, { validUntil: after }),
            await checkStale(before, {}, after),
        ]) {
            expect(codesOf(findings)).toEqual([['store.search.index-stale', 'WARNING']]);
            expect(findings[0].message).toContain(after.toISOString());
        }
    });

    it('allows for clock skew between the server and the database', async () => {
        const skewed = new Date(indexedAt.getTime() + 1500);
        const findings = await check(
            input({ markets: [marketOf('eu', skewed)] }),
            connection({ variants: 5, indexed: { 'm-eu': 5 } }),
        );
        expect(findings).toEqual([]);
    });

    it('reports nothing for a full index, a Store with no variants, or without the default search plugin', async () => {
        const markets = [marketOf('eu')];
        expect(await check(input({ markets }), connection({ variants: 5, indexed: { 'm-eu': 5 } }))).toEqual(
            [],
        );
        expect(await check(input({ markets }), connection({ variants: 0 }))).toEqual([]);
        expect(await check(input({ markets }), connection({ hasIndex: false, variants: 5 }))).toEqual([]);
    });
});

const checkShipping = (
    readiness: StoreReadinessStoreInput,
    deps: { connection: any; shippingMethodService: any; orderTestingService: any },
) =>
    setup(
        new ShippingCheck(),
        [TransactionalConnection, deps.connection],
        [ShippingMethodService, deps.shippingMethodService],
        [OrderTestingService, deps.orderTestingService],
    ).run(readiness);

describe('ShippingCheck', () => {
    const services = (overrides: { methods?: number; variant?: unknown; quotes?: unknown[] }) => ({
        connection: {
            getRepository: () => ({ createQueryBuilder: () => queryBuilder({ getOne: overrides.variant }) }),
        } as any,
        shippingMethodService: {
            findAll: () => Promise.resolve({ items: [], totalItems: overrides.methods ?? 1 }),
        } as any,
        orderTestingService: {
            testEligibleShippingMethods: vi.fn(() => Promise.resolve(overrides.quotes ?? [])),
        } as any,
    });

    it('reports a store with no shipping method', async () => {
        const findings = await checkShipping(input(), services({ methods: 0, variant: { id: 'v1' } }));
        expect(findings.map(f => f.code)).toEqual(['store.no-shipping-method']);
    });

    it('reports a store with nothing to sell and skips the sample orders', async () => {
        const deps = services({ variant: undefined });
        const findings = await checkShipping(input(), deps);
        expect(findings.map(f => f.code)).toEqual(['store.no-sellable-variant']);
        expect(deps.orderTestingService.testEligibleShippingMethods).not.toHaveBeenCalled();
    });

    it('reports a missing shipping method and nothing to sell together', async () => {
        const findings = await checkShipping(input(), services({ methods: 0, variant: undefined }));
        expect(findings.map(f => f.code)).toEqual(['store.no-shipping-method', 'store.no-sellable-variant']);
    });

    it('fixes a missing shipping method by listing the shipping options', async () => {
        const [finding] = await checkShipping(input(), services({ methods: 0, variant: { id: 'v1' } }));
        expect(finding.fixes.map(f => [f.id, f.input])).toEqual([['shipping-method.list-options', {}]]);
    });

    it('prices one sample order per zone and reports the zones with no eligible method', async () => {
        const deps = services({ variant: { id: 'v1' }, quotes: [] });
        const findings = await checkShipping(
            input({ shippingZones: [zone('z1', [country('FR'), country('DE')])] }),
            deps,
        );
        expect(deps.orderTestingService.testEligibleShippingMethods).toHaveBeenCalledWith(freshCtx, {
            shippingAddress: expect.objectContaining({ countryCode: 'DE' }),
            lines: [{ productVariantId: 'v1', quantity: 1 }],
        });
        expect(findings).toEqual([
            expect.objectContaining({
                code: 'store.shipping.no-eligible-method',
                entityType: 'Zone',
                entityId: 'z1',
                countryCode: 'DE',
            }),
        ]);
    });

    it('reports nothing when a method is eligible', async () => {
        expect(
            await checkShipping(input(), services({ variant: { id: 'v1' }, quotes: [{ id: 'm1' }] })),
        ).toEqual([]);
    });
});

const checkPaymentMethods = (
    readiness: StoreReadinessStoreInput,
    paymentMethodService: any,
    configService: any,
) =>
    setup(
        new PaymentMethodsCheck(),
        [PaymentMethodService, paymentMethodService],
        [ConfigService, configService],
    ).run(readiness);

const checkStockLocations = (readiness: StoreReadinessStoreInput, stockLocationService: any) =>
    setup(new StockLocationsCheck(), [StockLocationService, stockLocationService]).run(readiness);

describe('PaymentMethodsCheck and StockLocationsCheck', () => {
    it('suggest creating a method with the first configured handler', async () => {
        const paymentMethodService = { getEnabledStorePaymentMethods: () => Promise.resolve([]) } as any;
        const configService = { paymentOptions: { paymentMethodHandlers: [{ code: 'card' }] } } as any;
        const [finding] = await checkPaymentMethods(input(), paymentMethodService, configService);
        expect(finding.code).toBe('store.no-payment-method');
        expect(finding.fixes.map(f => f.id)).toEqual([
            'payment-method.list-handlers',
            'payment-method.create',
        ]);
        expect(finding.fixes[1].input).toMatchObject({ handler: { code: 'card' } });
    });

    it('give no fix when no payment handler is configured', async () => {
        const paymentMethodService = { getEnabledStorePaymentMethods: () => Promise.resolve([]) } as any;
        const configService = { paymentOptions: { paymentMethodHandlers: [] } } as any;
        const [finding] = await checkPaymentMethods(input(), paymentMethodService, configService);
        expect(finding.fixes).toEqual([]);
        expect(finding.message).toContain('no payment handler');
    });

    it('report a store with no stock location', async () => {
        const stockLocationService = { findAll: () => Promise.resolve({ items: [], totalItems: 0 }) } as any;
        const [finding] = await checkStockLocations(input(), stockLocationService);
        expect(finding).toMatchObject({ code: 'store.no-stock-location', severity: 'ERROR' });
        const present = {
            findAll: () => Promise.resolve({ items: [{}], totalItems: 1 }),
            getEnabledStorePaymentMethods: () => Promise.resolve([{}]),
        } as any;
        expect(await checkStockLocations(input(), present)).toEqual([]);
    });
});

describe('SuperadminCredentialsCheck', () => {
    function deps(passwordHash: string | undefined, matches: boolean) {
        const check = vi.fn(() => Promise.resolve(matches));
        return {
            check,
            services: {
                connection: {
                    getRepository: () => ({
                        createQueryBuilder: () =>
                            queryBuilder({ getOne: passwordHash ? { passwordHash } : undefined }),
                    }),
                } as any,
                configService: {
                    authOptions: { superadminCredentials: { identifier: 'superadmin' } },
                } as any,
                passwordCipher: { check } as any,
            },
        };
    }

    const checkSuperadminCredentials = (services: {
        connection: any;
        configService: any;
        passwordCipher: any;
    }) =>
        setup(
            new SuperadminCredentialsCheck(),
            [TransactionalConnection, services.connection],
            [ConfigService, services.configService],
            [PasswordCipher, services.passwordCipher],
        ).run(shared());

    it('warns while the superadmin still has the default password', async () => {
        const { check, services } = deps('hash', true);
        const findings = await checkSuperadminCredentials(services);
        expect(check).toHaveBeenCalledWith(SUPER_ADMIN_USER_PASSWORD, 'hash');
        expect(findings).toEqual([
            expect.objectContaining({ code: 'store.auth.default-superadmin-password', severity: 'WARNING' }),
        ]);
    });

    it('reports nothing once the password is changed, or when there is no superadmin login', async () => {
        expect(await checkSuperadminCredentials(deps('hash', false).services)).toEqual([]);
        expect(await checkSuperadminCredentials(deps(undefined, true).services)).toEqual([]);
    });
});

const checkMarketStockLocations = (readiness: StoreReadinessStoreInput, stockLocationService: any) =>
    setup(new MarketStockLocationsCheck(), [StockLocationService, stockLocationService]).run(readiness);

const checkSalesChannelStockLocations = (
    readiness: StoreReadinessStoreInput,
    deps: { connection: any; stockLocationService: any },
) =>
    setup(
        new SalesChannelStockLocationsCheck(),
        [TransactionalConnection, deps.connection],
        [StockLocationService, deps.stockLocationService],
    ).run(readiness);

describe('Market checks', () => {
    function marketOf(id: string, overrides: Record<string, unknown> = {}) {
        return {
            id,
            code: id,
            pricesIncludeTax: false,
            taxCountryCode: null,
            defaultTaxZoneId: 'z1',
            stockLocations: [],
            ...overrides,
        } as any;
    }

    it('check the default Market the same way as the others', async () => {
        const incomplete = { defaultTaxZoneId: null, pricesIncludeTax: true };
        const markets = [marketOf('m-default', incomplete), marketOf('eu', incomplete)];
        expect((await checkDefaultZones(input({ markets }))).map(f => f.code)).toEqual([
            'store.market.no-default-tax-zone',
            'store.market.no-default-shipping-zone',
            'store.market.no-default-tax-zone',
            'store.market.no-default-shipping-zone',
        ]);
        const findings = await checkMarketTaxCountry(input({ markets }), {} as any);
        expect(findings.map(f => f.code)).toEqual([
            'store.market.no-tax-country',
            'store.market.no-tax-country',
        ]);
        expect(findings[1].message).toContain('Market "eu"');
    });

    it('ask no tax country of a tax-inclusive Market whose default tax zone has one country', async () => {
        const zones = [zone('z1', [country('DE')]), zone('z2', [country('DE'), country('FR')])];
        const markets = [
            marketOf('one-country', { pricesIncludeTax: true, defaultTaxZoneId: 'z1' }),
            marketOf('two-countries', { pricesIncludeTax: true, defaultTaxZoneId: 'z2' }),
        ];
        const findings = await checkMarketTaxCountry(input({ markets, zones }), {} as any);
        expect(findings.map(f => f.code)).toEqual(['store.market.no-tax-country']);
        expect(findings[0].message).toContain('Market "two-countries"');
    });

    it("report a Market whose stock locations are none of the Store's, the default Market too", async () => {
        const stockLocationService = { getStoreStockLocationIds: () => Promise.resolve([1]) } as any;
        const markets = [
            marketOf('all'),
            marketOf('m-default', { stockLocations: [{ id: 2 }] }),
            marketOf('overlap', { stockLocations: [{ id: 1 }, { id: 2 }] }),
        ];
        const findings = await checkMarketStockLocations(input({ markets }), stockLocationService);
        expect(findings).toHaveLength(1);
        expect(findings[0]).toMatchObject({ code: 'store.market.no-stock-location', severity: 'ERROR' });
        expect(findings[0].message).toContain('Market "m-default"');
    });

    it("report a SalesChannel whose stock locations serve none of its Markets' locations", async () => {
        const stockLocationService = { getStoreStockLocationIds: () => Promise.resolve([1, 2]) } as any;
        const markets = [marketOf('north', { stockLocations: [{ id: 1 }] }), marketOf('south')];
        const salesChannels = [
            // Within the list of every Market
            { code: 'web', stockLocations: [], allowedMarkets: [] },
            { code: 'shared', stockLocations: [{ id: 1 }], allowedMarkets: [] },
            // Its location is not one of the north Market's, which it allows
            { code: 'till', stockLocations: [{ id: 2 }], allowedMarkets: [{ id: 'north' }] },
            // It allows only the south Market, which has every location
            { code: 'kiosk', stockLocations: [{ id: 2 }], allowedMarkets: [{ id: 'south' }] },
        ];
        const connection = { getRepository: () => ({ find: () => Promise.resolve(salesChannels) }) } as any;
        const findings = await checkSalesChannelStockLocations(input({ markets }), {
            connection,
            stockLocationService,
        });
        expect(findings).toHaveLength(1);
        expect(findings[0]).toMatchObject({
            code: 'store.sales-channel.no-stock-location',
            severity: 'ERROR',
        });
        expect(findings[0].message).toContain('SalesChannel "till"');
        expect(findings[0].message).toContain('Market "north"');
    });
});
