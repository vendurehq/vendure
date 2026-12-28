import { beforeAll, describe, expect, it } from 'vitest';

import { InternalServerError } from '../../../common/error/errors';
import { ensureConfigLoaded } from '../../../config/config-helpers';

describe('PreviewOverlay.taxEstimate()', () => {
    let previewContext: typeof import('./preview-context');

    beforeAll(async () => {
        await ensureConfigLoaded();
        previewContext = await import('./preview-context.js');
    });

    const overlay = () =>
        new previewContext.PreviewOverlay({
            now: new Date(),
            listings: new Map(),
            destinationCountryCode: 'DE',
            changes: [],
            marketPrices: [],
        });

    it('throws a Vendure error when the tax zone strategy needs more of the Order than its country', () => {
        let error: unknown;
        try {
            overlay().taxEstimate(false, undefined);
        } catch (e) {
            error = e;
        }
        expect(error).toBeInstanceOf(previewContext.PreviewTaxUnavailableError);
        expect(error).toBeInstanceOf(InternalServerError);
        expect((error as InternalServerError).message).toBe('error.buyer-price-preview-tax-unavailable');
    });

    it('estimates from the destination country when the strategy only reads the shipping country', () => {
        const estimate = overlay().taxEstimate(true, undefined);
        expect(estimate.order?.shippingAddress?.countryCode).toBe('DE');
        expect(() => estimate.unavailable()).toThrow(previewContext.PreviewTaxUnavailableError);
    });
});
