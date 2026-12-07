import { KnownPsp, NormalizedPsp } from '../telemetry.types';

/**
 * Ordered match rules mapping payment handler / method codes to canonical
 * allowlisted PSP identifiers. Order matters: more specific identifiers
 * (such as `vendure-payments`) are checked before generic patterns.
 */
const PSP_PATTERNS: Array<{ psp: KnownPsp; patterns: RegExp[] }> = [
    { psp: 'vendure-payments', patterns: [/vendure[-_]?pay/i] },
    { psp: 'stripe', patterns: [/\bstripe\b|stripe[-_]/i] },
    { psp: 'mollie', patterns: [/\bmollie\b|mollie[-_]/i] },
    { psp: 'adyen', patterns: [/\badyen\b|adyen[-_]/i] },
    { psp: 'braintree', patterns: [/\bbraintree\b|braintree[-_]/i] },
    { psp: 'paypal', patterns: [/\bpaypal\b|paypal[-_]/i] },
    { psp: 'klarna', patterns: [/\bklarna\b|klarna[-_]/i] },
    { psp: 'square', patterns: [/\bsquare\b|square[-_]/i] },
    { psp: 'checkout-com', patterns: [/checkout[-_.]?com|\bcko\b/i] },
    { psp: 'worldpay', patterns: [/\bworldpay\b|worldpay[-_]/i] },
    { psp: 'authorize-net', patterns: [/authorize[-_.]?net/i] },
    { psp: 'razorpay', patterns: [/\brazorpay\b|razorpay[-_]/i] },
    { psp: 'paystack', patterns: [/\bpaystack\b|paystack[-_]/i] },
    { psp: 'mercado-pago', patterns: [/mercado[-_]?pago/i] },
    { psp: 'payu', patterns: [/\bpayu\b|payu[-_]/i] },
    { psp: 'revolut', patterns: [/\brevolut\b|revolut[-_]/i] },
    { psp: 'sumup', patterns: [/\bsumup\b|sumup[-_]/i] },
    { psp: 'dummy', patterns: [/^dummy([-_].*)?$/i, /dummy[-_]?payment/i] },
    {
        psp: 'manual',
        patterns: [
            /\bmanual\b|manual[-_]/i,
            /\boffline\b|offline[-_]/i,
            /bank[-_]?transfer/i,
            /\bwire\b|wire[-_]?transfer/i,
            /\binvoice\b|invoice[-_]/i,
            /cash[-_]?on[-_]?delivery|\bcod\b/i,
            /purchase[-_]?order/i,
        ],
    },
];

/**
 * Normalizes a payment handler code or payment method code to an allowlisted
 * PSP identifier. Unknown or private handler codes are mapped to `'custom'`
 * so proprietary merchant/project vocabulary is never transmitted.
 */
export function normalizePspCode(code: string | null | undefined): NormalizedPsp {
    if (typeof code !== 'string') {
        return 'custom';
    }
    const trimmed = code.trim();
    if (!trimmed) {
        return 'custom';
    }
    for (const entry of PSP_PATTERNS) {
        if (entry.patterns.some(pattern => pattern.test(trimmed))) {
            return entry.psp;
        }
    }
    return 'custom';
}

/**
 * Summarizes a list of raw payment handler codes into deduplicated, sorted
 * allowlisted PSPs plus a count of custom/unrecognized handlers.
 */
export function classifyPaymentHandlerCodes(codes: ReadonlyArray<string | null | undefined>): {
    knownPsps: KnownPsp[];
    customCount: number;
} {
    const known = new Set<KnownPsp>();
    let customCount = 0;
    for (const code of codes) {
        const normalized = normalizePspCode(code);
        if (normalized === 'custom') {
            customCount++;
        } else {
            known.add(normalized);
        }
    }
    return {
        knownPsps: Array.from(known).sort((a, b) => a.localeCompare(b)),
        customCount,
    };
}
