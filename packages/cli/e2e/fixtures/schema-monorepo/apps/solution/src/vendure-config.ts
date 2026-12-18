import { dummyPaymentHandler, VendureConfig } from '@vendure/core';

// The custom field names the project in the schema that `vendure schema` writes.
export const config: VendureConfig = {
    apiOptions: {
        port: 3000,
        adminApiPath: 'admin-api',
        shopApiPath: 'shop-api',
    },
    dbConnectionOptions: {
        type: 'better-sqlite3',
        database: ':memory:',
        synchronize: true,
    },
    authOptions: {
        tokenMethod: 'bearer',
    },
    customFields: {
        Product: [{ name: 'solutionFlag', type: 'boolean' }],
    },
    paymentOptions: {
        paymentMethodHandlers: [dummyPaymentHandler],
    },
    plugins: [],
};
