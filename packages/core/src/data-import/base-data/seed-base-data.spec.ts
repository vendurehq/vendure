import { LanguageCode } from '@vendure/common/lib/generated-types';
import { describe, expect, it, vi } from 'vitest';

import { RequestContext } from '../../api/common/request-context';

import { BaseDataPlan, BaseDataServices, seedBaseData } from './seed-base-data';

function fakeServices() {
    let id = 0;
    const created = () => Promise.resolve({ id: ++id });
    return {
        zoneService: {
            findAll: vi.fn(
                (
                    _ctx?: unknown,
                    _options?: { skip?: number },
                ): Promise<{ items: unknown[]; totalItems: number }> =>
                    Promise.resolve({ items: [], totalItems: 0 }),
            ),
            create: vi.fn(created),
        },
        countryService: { create: vi.fn(created) },
        taxCategoryService: { create: vi.fn(created) },
        taxRateService: { create: vi.fn(created) },
        shippingMethodService: { create: vi.fn(created) },
        paymentMethodService: { create: vi.fn(created) },
        stockLocationService: { defaultStockLocation: vi.fn(), create: vi.fn(created) },
    };
}

function plan(overrides: Partial<BaseDataPlan>): BaseDataPlan {
    return {
        source: 'the test plan',
        languageCode: LanguageCode.en,
        countries: [{ code: 'GB', name: 'United Kingdom' }],
        zones: [{ name: 'UK', countryCodes: ['GB'] }],
        taxCategories: [{ name: 'Standard', rates: [{ name: 'Standard UK', value: 20, zone: 'UK' }] }],
        shippingMethods: [],
        paymentMethods: [],
        ...overrides,
    };
}

describe('seedBaseData()', () => {
    const ctx = RequestContext.empty();

    async function expectRefusedBeforeWriting(badPlan: BaseDataPlan, message: string) {
        const services = fakeServices();
        await expect(seedBaseData(ctx, services as unknown as BaseDataServices, badPlan)).rejects.toThrow(
            message,
        );
        expect(services.countryService.create).not.toHaveBeenCalled();
        expect(services.zoneService.create).not.toHaveBeenCalled();
    }

    it('refuses a zone member that the plan does not create', () =>
        expectRefusedBeforeWriting(
            plan({ zones: [{ name: 'UK', countryCodes: ['GB', 'IE'] }] }),
            'The base data of the test plan names a country that it does not create: IE',
        ));

    it('refuses two zones with one name', () =>
        expectRefusedBeforeWriting(
            plan({
                zones: [
                    { name: 'UK', countryCodes: ['GB'] },
                    { name: 'UK', countryCodes: [] },
                ],
            }),
            'The base data of the test plan has two zones named UK',
        ));

    it('refuses a tax rate on an unknown zone', () =>
        expectRefusedBeforeWriting(
            plan({
                taxCategories: [
                    { name: 'Standard', rates: [{ name: 'Standard EU', value: 20, zone: 'EU' }] },
                ],
            }),
            'The zone of the tax rate Standard EU of the test plan is EU, which is neither one of its zones nor an existing Zone',
        ));

    it('refuses a country rate on a country that the plan does not create', () =>
        expectRefusedBeforeWriting(
            plan({
                taxCategories: [
                    { name: 'Standard', rates: [{ name: 'Standard IE', value: 23, countryCode: 'IE' }] },
                ],
            }),
            'names a country that it does not create: IE',
        ));

    it('throws an unknown default zone, or reports it as a failed step', async () => {
        const badPlan = plan({ market: { defaultZone: 'EU' } });
        await expect(
            seedBaseData(ctx, fakeServices() as unknown as BaseDataServices, badPlan),
        ).rejects.toThrow(
            'The default zone of the test plan is EU, which is neither one of its zones nor an existing Zone',
        );

        const services = fakeServices();
        const onStepError = vi.fn();
        const result = await seedBaseData(ctx, services as unknown as BaseDataServices, badPlan, {
            onStepError,
        });
        expect(onStepError).toHaveBeenCalledWith('market', expect.any(Error));
        expect(result.taxRates).toBe(1);
    });

    // The list query limit caps one page of ZoneService.findAll()
    it('reads every page of the existing zones', async () => {
        const services = fakeServices();
        const zone = (id: number, name: string) => ({ id, name, members: [], ownerStoreId: null });
        const pages = [
            { items: [zone(101, 'A'), zone(102, 'B')], totalItems: 3 },
            { items: [zone(103, 'C')], totalItems: 3 },
        ];
        services.zoneService.findAll.mockImplementation((_ctx: unknown, options?: { skip?: number }) =>
            Promise.resolve(options?.skip ? pages[1] : pages[0]),
        );
        await seedBaseData(
            ctx,
            services as unknown as BaseDataServices,
            plan({
                taxCategories: [{ name: 'Standard', rates: [{ name: 'Standard C', value: 20, zone: 'C' }] }],
            }),
        );
        expect(services.zoneService.findAll).toHaveBeenCalledTimes(2);
        expect(services.taxRateService.create).toHaveBeenCalledWith(
            ctx,
            expect.objectContaining({ zoneId: 103 }),
        );
    });
});
