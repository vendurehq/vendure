import { LanguageCode, Permission } from '@vendure/common/lib/generated-types';

import { InitialData } from '../../src/data-import';
import { ISO_COUNTRIES } from '../../src/data-import/base-data/iso-countries';

export const initialData: InitialData = {
    defaultLanguage: LanguageCode.en,
    defaultZone: 'Europe',
    roles: [
        {
            code: 'administrator',
            description: 'Administrator',
            permissions: [
                Permission.CreateCatalog,
                Permission.ReadCatalog,
                Permission.UpdateCatalog,
                Permission.DeleteCatalog,
                Permission.CreateSettings,
                Permission.ReadSettings,
                Permission.UpdateSettings,
                Permission.DeleteSettings,
                Permission.CreateCustomer,
                Permission.ReadCustomer,
                Permission.UpdateCustomer,
                Permission.DeleteCustomer,
                Permission.CreateCustomerGroup,
                Permission.ReadCustomerGroup,
                Permission.UpdateCustomerGroup,
                Permission.DeleteCustomerGroup,
                Permission.CreateOrder,
                Permission.ReadOrder,
                Permission.UpdateOrder,
                Permission.DeleteOrder,
                Permission.CreateSystem,
                Permission.ReadSystem,
                Permission.UpdateSystem,
                Permission.DeleteSystem,
            ],
        },
        {
            code: 'order-manager',
            description: 'Order manager',
            permissions: [
                Permission.CreateOrder,
                Permission.ReadOrder,
                Permission.UpdateOrder,
                Permission.DeleteOrder,
                Permission.ReadCustomer,
                Permission.ReadPaymentMethod,
                Permission.ReadShippingMethod,
                Permission.ReadPromotion,
                Permission.ReadCountry,
                Permission.ReadZone,
            ],
        },
        {
            code: 'inventory-manager',
            description: 'Inventory manager',
            permissions: [
                Permission.CreateCatalog,
                Permission.ReadCatalog,
                Permission.UpdateCatalog,
                Permission.DeleteCatalog,
                Permission.CreateTag,
                Permission.ReadTag,
                Permission.UpdateTag,
                Permission.DeleteTag,
                Permission.ReadCustomer,
            ],
        },
    ],
    taxRates: [
        { name: 'Standard Tax', percentage: 20 },
        { name: 'Reduced Tax', percentage: 10 },
        { name: 'Zero Tax', percentage: 0 },
    ],
    shippingMethods: [
        { name: 'Standard Shipping', price: 500 },
        { name: 'Express Shipping', price: 1000 },
    ],
    paymentMethods: [
        {
            name: 'Standard Payment',
            handler: {
                code: 'dummy-payment-handler',
                arguments: [{ name: 'automaticSettle', value: 'false' }],
            },
        },
    ],
    collections: [
        {
            name: 'Electronics',
            filters: [
                {
                    code: 'facet-value-filter',
                    args: { facetValueNames: ['Electronics'], containsAny: false },
                },
            ],
            assetPaths: ['jakob-owens-274337-unsplash.jpg'],
        },
        {
            name: 'Computers',
            filters: [
                { code: 'facet-value-filter', args: { facetValueNames: ['Computers'], containsAny: false } },
            ],
            parentName: 'Electronics',
            assetPaths: ['alexandru-acea-686569-unsplash.jpg'],
        },
        {
            name: 'Camera & Photo',
            filters: [
                { code: 'facet-value-filter', args: { facetValueNames: ['Photo'], containsAny: false } },
            ],
            parentName: 'Electronics',
            assetPaths: ['eniko-kis-663725-unsplash.jpg'],
        },
        {
            name: 'Home & Garden',
            filters: [
                {
                    code: 'facet-value-filter',
                    args: { facetValueNames: ['Home & Garden'], containsAny: false },
                },
            ],
            assetPaths: ['paul-weaver-1120584-unsplash.jpg'],
        },
        {
            name: 'Furniture',
            filters: [
                { code: 'facet-value-filter', args: { facetValueNames: ['Furniture'], containsAny: false } },
            ],
            parentName: 'Home & Garden',
            assetPaths: ['nathan-fertig-249917-unsplash.jpg'],
        },
        {
            name: 'Plants',
            filters: [
                { code: 'facet-value-filter', args: { facetValueNames: ['Plants'], containsAny: false } },
            ],
            parentName: 'Home & Garden',
            assetPaths: ['alex-rodriguez-santibanez-200278-unsplash.jpg'],
        },
        {
            name: 'Sports & Outdoor',
            filters: [
                {
                    code: 'facet-value-filter',
                    args: { facetValueNames: ['Sports & Outdoor'], containsAny: false },
                },
            ],
            assetPaths: ['michael-guite-571169-unsplash.jpg'],
        },
        {
            name: 'Equipment',
            filters: [
                { code: 'facet-value-filter', args: { facetValueNames: ['Equipment'], containsAny: false } },
            ],
            parentName: 'Sports & Outdoor',
            assetPaths: ['neonbrand-428982-unsplash.jpg'],
        },
        {
            name: 'Footwear',
            filters: [
                { code: 'facet-value-filter', args: { facetValueNames: ['Footwear'], containsAny: false } },
            ],
            parentName: 'Sports & Outdoor',
            assetPaths: ['thomas-serer-420833-unsplash.jpg'],
        },
    ],
    countries: ISO_COUNTRIES.map(({ code, name, continent }) => ({ code, name, zone: continent })),
};
