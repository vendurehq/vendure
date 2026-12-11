import { describe, expect, it } from 'vitest';

import { classifyPaymentHandlerCodes, normalizePspCode } from './psp-normalizer.helper';

describe('normalizePspCode()', () => {
    it.each([
        ['vendure-payments', 'vendure-payments'],
        ['vendure-payments-handler', 'vendure-payments'],
        ['vendure_pay', 'vendure-payments'],
        ['stripe', 'stripe'],
        ['stripe-payment-handler', 'stripe'],
        ['mollie-payment-handler', 'mollie'],
        ['adyen-dropin', 'adyen'],
        ['braintree', 'braintree'],
        ['paypal-express', 'paypal'],
        ['klarna-checkout', 'klarna'],
        ['square-pos', 'square'],
        ['checkout.com', 'checkout-com'],
        ['cko-card', 'checkout-com'],
        ['worldpay-handler', 'worldpay'],
        ['authorize-net', 'authorize-net'],
        ['razorpay', 'razorpay'],
        ['paystack', 'paystack'],
        ['mercadopago', 'mercado-pago'],
        ['payu-pl', 'payu'],
        ['revolut-pay', 'revolut'],
        ['sumup', 'sumup'],
        ['dummy-payment-handler', 'dummy'],
        ['dummy', 'dummy'],
        ['manual-invoice', 'manual'],
        ['bank-transfer', 'manual'],
        ['cash-on-delivery', 'manual'],
        ['purchase-order', 'manual'],
    ])('normalizes %s to %s', (input, expected) => {
        expect(normalizePspCode(input)).toBe(expected);
    });

    it('normalizes proprietary or unknown codes to "custom" for privacy', () => {
        expect(normalizePspCode('acme-corp-internal-erp-pay')).toBe('custom');
        expect(normalizePspCode('secret-client-gateway')).toBe('custom');
        expect(normalizePspCode('')).toBe('custom');
        expect(normalizePspCode(undefined)).toBe('custom');
        expect(normalizePspCode(null)).toBe('custom');
    });
});

describe('classifyPaymentHandlerCodes()', () => {
    it('deduplicates and sorts known PSPs while counting custom handlers', () => {
        const result = classifyPaymentHandlerCodes([
            'stripe-card',
            'stripe-sepa',
            'acme-internal-pay',
            'dummy-payment-handler',
            'vendure-payments',
            undefined,
        ]);

        expect(result).toEqual({
            knownPsps: ['dummy', 'stripe', 'vendure-payments'],
            customCount: 2,
        });
    });
});
