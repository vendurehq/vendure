import { RefundOrderInput } from '@vendure/common/lib/generated-types';
import {
    Asset,
    CollectionFilter,
    Customer,
    CustomFieldConfig,
    CustomFields,
    dummyPaymentHandler,
    LanguageCode,
    PaymentMethodEligibilityChecker,
    RefundDestinationStrategy,
    RequestContext,
    ShippingCalculator,
} from '@vendure/core';

/**
 * Custom fields and payment handlers used by global-setup.ts to configure
 * the Vendure backend server for E2E tests.
 *
 * These are NOT included in e2e-vendure-config.ts (the Vite plugin config).
 * The Vite plugin generates the dashboard's GraphQL schema from its config,
 * and including struct custom fields there causes product creation mutations
 * to break (the form sends empty struct data that the backend rejects).
 * The dashboard discovers custom fields at runtime from the backend API.
 *
 * This file is separate from global-setup.ts because it contains only plain
 * data — no NestJS plugins or decorators that would require SWC compilation.
 */

// A separate value per Store
const storeNoteField = {
    name: 'storeNote',
    type: 'string',
    nullable: true,
    scope: 'store',
    label: [{ languageCode: LanguageCode.en, value: 'Store Note' }],
} satisfies CustomFieldConfig;

export const e2eCustomFields: CustomFields = {
    Product: [
        // ── General tab (default) ──
        {
            name: 'infoUrl',
            type: 'string',
            label: [{ languageCode: LanguageCode.en, value: 'Info URL' }],
        },
        {
            name: 'weight',
            type: 'float',
            label: [{ languageCode: LanguageCode.en, value: 'Weight' }],
        },
        {
            name: 'reviewRating',
            type: 'int',
            label: [{ languageCode: LanguageCode.en, value: 'Review Rating' }],
        },
        // A `nullable: false` custom field must declare a `defaultValue`, which becomes the
        // column's SQL DEFAULT — the value a create form relies on when it is left empty (#5241).
        {
            name: 'warrantyMonths',
            type: 'int',
            nullable: false,
            defaultValue: 12,
            label: [{ languageCode: LanguageCode.en, value: 'Warranty Months' }],
        },
        {
            name: 'isDownloadable',
            type: 'boolean',
            label: [{ languageCode: LanguageCode.en, value: 'Downloadable' }],
        },
        {
            name: 'releaseDate',
            type: 'datetime',
            label: [{ languageCode: LanguageCode.en, value: 'Release Date' }],
        },
        storeNoteField, // #490
        {
            name: 'additionalInfo',
            type: 'text',
            label: [{ languageCode: LanguageCode.en, value: 'Additional Info' }],
        },
        {
            name: 'priority',
            type: 'string',
            label: [{ languageCode: LanguageCode.en, value: 'Priority' }],
            options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }],
        },
        {
            name: 'featureType',
            type: 'string',
            nullable: true,
            label: [{ languageCode: LanguageCode.en, value: 'Feature Type' }],
            options: [{ value: 'standard' }, { value: 'premium' }],
        },
        // #4902 — readonly single relation with a custom form component: the component receives
        // the related entity id as `value` and the object as `relatedEntity`. Seeded directly in
        // global-setup.ts because readonly relations cannot be set via the Admin API.
        {
            name: 'relatedAsset',
            type: 'relation',
            entity: Asset,
            list: false,
            nullable: true,
            readonly: true,
            label: [{ languageCode: LanguageCode.en, value: 'Related Asset' }],
            ui: { component: 'relation-cf.related-asset' },
        },
        // #4902 — the same for a readonly list relation: the ids as `value`, the objects as `relatedEntity`.
        {
            name: 'relatedAssets',
            type: 'relation',
            entity: Asset,
            list: true,
            readonly: true,
            label: [{ languageCode: LanguageCode.en, value: 'Related Assets' }],
            ui: { component: 'relation-cf.related-assets' },
        },
        // #4902 — readonly relations rendered by the built-in relation input, chosen by id and by
        // default. The built-in input renders from the related entity id in `value`.
        {
            name: 'relatedAssetBuiltIn',
            type: 'relation',
            entity: Asset,
            list: false,
            nullable: true,
            readonly: true,
            label: [{ languageCode: LanguageCode.en, value: 'Related Asset Built In' }],
            ui: { component: 'relation-form-input' },
        },
        {
            name: 'relatedAssetPlain',
            type: 'relation',
            entity: Asset,
            list: false,
            nullable: true,
            readonly: true,
            label: [{ languageCode: LanguageCode.en, value: 'Related Asset Plain' }],
        },
        {
            // Used by the #4741 tests in catalog/custom-fields.spec.ts. Nullable, and the
            // pattern accepts the empty default, so other product tests are unaffected.
            name: 'numericCode',
            type: 'string',
            nullable: true,
            pattern: '^[0-9]*$',
            label: [{ languageCode: LanguageCode.en, value: 'Numeric Code' }],
        },
        // ── SEO tab ──
        {
            name: 'seoTitle',
            type: 'localeString',
            label: [{ languageCode: LanguageCode.en, value: 'SEO Title' }],
            ui: { tab: 'SEO' },
        },
        {
            name: 'seoDescription',
            type: 'localeText',
            label: [{ languageCode: LanguageCode.en, value: 'SEO Description' }],
            ui: { tab: 'SEO', fullWidth: true },
        },
        // Deliberately has no label, so the Dashboard has to fall back to the
        // field's own name when rendering it (#5246).
        {
            name: 'seoKeywords',
            type: 'localeString',
            ui: { tab: 'SEO' },
        },
        // ── Details tab ──
        {
            name: 'detailNotes',
            type: 'text',
            label: [{ languageCode: LanguageCode.en, value: 'Detail Notes' }],
            ui: { tab: 'Details', fullWidth: true },
        },
        // ── Lists tab ──
        {
            name: 'tags',
            type: 'string',
            list: true,
            label: [{ languageCode: LanguageCode.en, value: 'Tags' }],
            ui: { tab: 'Lists' },
        },
        // ── Struct tab ──
        {
            name: 'specifications',
            type: 'struct',
            label: [{ languageCode: LanguageCode.en, value: 'Specifications' }],
            ui: { tab: 'Struct' },
            fields: [
                {
                    name: 'material',
                    type: 'string',
                    label: [{ languageCode: LanguageCode.en, value: 'Material' }],
                },
                {
                    name: 'height',
                    type: 'float',
                    label: [{ languageCode: LanguageCode.en, value: 'Height' }],
                },
                {
                    name: 'isRecyclable',
                    type: 'boolean',
                    label: [{ languageCode: LanguageCode.en, value: 'Recyclable' }],
                },
                {
                    name: 'certifications',
                    type: 'string',
                    list: true,
                    label: [{ languageCode: LanguageCode.en, value: 'Certifications' }],
                },
            ],
        },
        {
            name: 'dimensions',
            type: 'struct',
            list: true,
            label: [{ languageCode: LanguageCode.en, value: 'Dimensions' }],
            ui: { tab: 'Struct' },
            fields: [
                {
                    name: 'dimensionName',
                    type: 'string',
                    label: [{ languageCode: LanguageCode.en, value: 'Dimension Name' }],
                },
                {
                    name: 'dimensionValue',
                    type: 'float',
                    label: [{ languageCode: LanguageCode.en, value: 'Dimension Value' }],
                },
                {
                    name: 'dimensionUnit',
                    type: 'string',
                    label: [{ languageCode: LanguageCode.en, value: 'Dimension Unit' }],
                },
            ],
        },
    ],
    ProductVariant: [storeNoteField],
    // Has a value in every Store from the start, so the create page has one to leave out in All Stores
    Collection: [{ ...storeNoteField, nullable: false, defaultValue: 'Default note' }],
    Customer: [storeNoteField],
    PriceList: [
        {
            name: 'internalNote',
            type: 'string',
            nullable: true,
            label: [{ languageCode: LanguageCode.en, value: 'Internal Note' }],
        },
    ],
    StockLocation: [storeNoteField],
    Asset: [storeNoteField],
    Facet: [storeNoteField],
    FacetValue: [storeNoteField],
    ProductOptionGroup: [storeNoteField],
    ProductOption: [storeNoteField],
    OrderLine: [{ name: 'giftFrom', type: 'relation', entity: Customer, nullable: true }],
    Order: [
        {
            name: 'packingNote',
            type: 'string',
            label: [{ languageCode: LanguageCode.en, value: 'Packing Note' }],
        },
        {
            name: 'invoiceNote',
            type: 'string',
            label: [{ languageCode: LanguageCode.en, value: 'Invoice Note' }],
        },
    ],
    Address: [
        {
            name: 'deliveryNote',
            type: 'string',
            nullable: true,
            label: [{ languageCode: LanguageCode.en, value: 'Delivery Note' }],
        },
    ],
    ApiKey: [
        {
            name: 'usageNote',
            type: 'localeString',
            label: [{ languageCode: LanguageCode.en, value: 'Usage Note' }],
        },
    ],
};

export const e2ePaymentMethodHandlers = [dummyPaymentHandler];

/**
 * An eligibility checker with no arguments, so a test can select it without filling in a form. The
 * core default list of payment eligibility checkers is empty.
 */
export const e2ePaymentMethodEligibilityCheckers = [
    new PaymentMethodEligibilityChecker({
        code: 'e2e-always-eligible',
        description: [{ languageCode: LanguageCode.en, value: 'Always eligible' }],
        args: {},
        check: () => true,
    }),
    // Has a money argument, as the checker of a plugin can
    new PaymentMethodEligibilityChecker({
        code: 'e2e-order-minimum',
        description: [{ languageCode: LanguageCode.en, value: 'Order minimum' }],
        args: {
            orderMinimum: {
                type: 'int',
                defaultValue: 0,
                ui: { component: 'currency-form-input' },
                label: [{ languageCode: LanguageCode.en, value: 'Order minimum' }],
            },
        },
        check: (ctx, order, args) => order.subTotalWithTax >= args.orderMinimum,
    }),
];

/**
 * A refund destination which always succeeds, used to exercise the non-default destination
 * branch of the refund dialog.
 */
class TestStoreCreditDestination implements RefundDestinationStrategy {
    readonly code = 'store-credit';
    readonly description = [{ languageCode: LanguageCode.en, value: 'Refund as store credit' }];

    isAvailable() {
        return true;
    }

    createRefund(
        _ctx: RequestContext,
        _input: RefundOrderInput,
        amount: number,
        _order: unknown,
        _payment: unknown,
        args?: any,
    ) {
        return {
            state: 'Settled' as const,
            transactionId: `sc-${Date.now()}`,
            // `args` carries whatever the destination's dashboard component produced, so the
            // tests can confirm it survived the round trip.
            metadata: { storeCreditAmount: amount, args: args ?? null },
        };
    }
}

/**
 * A refund destination whose external service always fails, used to exercise the dialog's handling
 * of a multi-target refund which fails after an earlier target has already been refunded.
 */
class TestFailingVoucherDestination implements RefundDestinationStrategy {
    readonly code = 'failing-voucher';
    readonly description = [{ languageCode: LanguageCode.en, value: 'Refund as voucher (always fails)' }];

    isAvailable() {
        return true;
    }

    createRefund(): never {
        throw new Error('Voucher service unavailable');
    }
}

/**
 * A refund destination whose external service declines every refund. It returns a Refund in the
 * 'Failed' state rather than throwing, as a payment provider which declines a refund does.
 */
class TestDecliningVoucherDestination implements RefundDestinationStrategy {
    readonly code = 'declining-voucher';
    readonly description = [{ languageCode: LanguageCode.en, value: 'Refund as voucher (always declined)' }];

    isAvailable() {
        return true;
    }

    createRefund() {
        return {
            state: 'Failed' as const,
            metadata: { message: 'Voucher refund declined' },
        };
    }
}

export const e2eRefundDestinations = [
    new TestStoreCreditDestination(),
    new TestFailingVoucherDestination(),
    new TestDecliningVoucherDestination(),
];

/**
 * A collection filter with a string list argument, used to reproduce #4987:
 * string list values in configurable-operation inputs (json-string value mode)
 * dropped numeric-looking entries. The apply function is a no-op because the
 * test only exercises the dashboard input UI.
 */
export const e2eCollectionFilters = [
    new CollectionFilter({
        code: 'string-list-test-filter',
        description: [{ languageCode: LanguageCode.en, value: 'Filter by external IDs' }],
        args: { externalIds: { type: 'string', list: true } },
        apply: qb => qb,
    }),
];

/**
 * A calculator which, like a carrier API, returns several priced options for one
 * ShippingMethod (OSS-1003 / #2649). Its prices are above those of the seeded methods,
 * so specs which pick the cheapest eligible method never pick it.
 */
export const e2eShippingCalculators = [
    new ShippingCalculator({
        code: 'e2e-carrier-rates',
        description: [{ languageCode: LanguageCode.en, value: 'Carrier rates (several options)' }],
        args: {},
        calculate: () => [
            { code: 'ground', name: 'Ground', price: 2000, priceIncludesTax: false, taxRate: 0 },
            { code: 'next-day', name: 'Next day', price: 4000, priceIncludesTax: false, taxRate: 0 },
        ],
    }),
];
