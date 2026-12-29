import { describe, expect, it, vi } from 'vitest';

import { savePricesThenVariant } from './variant-price-save.js';

function page({
    pricesDirty = true,
    storesDirty = false,
    variantDirty = false,
    pricesSave = true,
    storesSave = true,
    valid = true,
} = {}) {
    const calls: string[] = [];
    const pricesSaved = { current: false };
    const prices = {
        isDirty: pricesDirty,
        save: vi.fn(async (variant: boolean) => {
            calls.push(`prices:${variant}`);
            // A confirmed save moves the editor's baseline: nothing is left to send.
            if (pricesSave) prices.isDirty = false;
            return pricesSave;
        }),
    };
    const storeFields = {
        isDirty: storesDirty,
        save: vi.fn(async () => {
            calls.push('stores');
            return storesSave;
        }),
    };
    const options = {
        prices,
        storeFields,
        variantDirty,
        pricesSaved,
        validate: vi.fn(async () => {
            calls.push('validate');
            return valid;
        }),
        onDraftsSaved: vi.fn(() => calls.push('done')),
        onStoreFieldsFailed: vi.fn(() => calls.push('stores failed')),
        // The detail page's mutation reports a failure in its onError, which reads pricesSaved.
        saveVariant: vi.fn(async () => calls.push(`variant:${pricesSaved.current}`)),
    };
    return { options, prices, pricesSaved, calls };
}

describe('savePricesThenVariant', () => {
    it('ends a price-only save after the prices, without the variant mutation', async () => {
        const { options, calls, pricesSaved } = page();
        await savePricesThenVariant(options);
        expect(calls).toEqual(['validate', 'prices:false', 'done']);
        expect(pricesSaved.current).toBe(false);
    });

    it('saves the variant after every price is confirmed, and tells its error toast the prices were kept', async () => {
        const { options, calls } = page({ variantDirty: true });
        await savePricesThenVariant(options);
        expect(calls).toEqual(['validate', 'prices:true', 'variant:true']);
        expect(options.onDraftsSaved).not.toHaveBeenCalled();
    });

    it('does not save the variant when a price is not saved', async () => {
        const { options, calls } = page({ variantDirty: true, pricesSave: false });
        await savePricesThenVariant(options);
        expect(calls).toEqual(['validate', 'prices:true']);
    });

    it('does not write prices while the variant form is invalid', async () => {
        const { options, prices } = page({ variantDirty: true, valid: false });
        await savePricesThenVariant(options);
        expect(prices.save).not.toHaveBeenCalled();
        expect(options.saveVariant).not.toHaveBeenCalled();
    });

    it('retries a failed variant save without sending the saved prices again', async () => {
        const { options, prices, calls } = page({ variantDirty: true });
        // The variant mutation fails: the page stays dirty, the prices are saved.
        await savePricesThenVariant(options);
        await savePricesThenVariant(options);
        expect(prices.save).toHaveBeenCalledOnce();
        expect(calls).toEqual(['validate', 'prices:true', 'variant:true', 'variant:true']);
    });

    it('saves only the variant when no price changed', async () => {
        const { options, calls, pricesSaved } = page({ pricesDirty: false, variantDirty: true });
        await savePricesThenVariant(options);
        expect(calls).toEqual(['variant:false']);
        expect(pricesSaved.current).toBe(false);
    });

    it('saves the values of the Stores after the prices and before the variant', async () => {
        const { options, calls } = page({ storesDirty: true, variantDirty: true });
        await savePricesThenVariant(options);
        expect(calls).toEqual(['validate', 'prices:true', 'stores', 'variant:true']);
    });

    it('ends a save of Store values only without the variant mutation', async () => {
        const { options, calls } = page({ pricesDirty: false, storesDirty: true });
        await savePricesThenVariant(options);
        expect(calls).toEqual(['validate', 'stores', 'done']);
    });

    it('does not save the variant when a Store refused its values', async () => {
        const { options, calls } = page({
            pricesDirty: false,
            storesDirty: true,
            variantDirty: true,
            storesSave: false,
        });
        await savePricesThenVariant(options);
        expect(calls).toEqual(['validate', 'stores', 'stores failed']);
    });
});
