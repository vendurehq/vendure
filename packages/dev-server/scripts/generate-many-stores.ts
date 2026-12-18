/* eslint-disable no-console */
import {
    bootstrapWorker,
    CurrencyCode,
    LanguageCode,
    RequestContextService,
    StoreService,
} from '@vendure/core';

import { devConfig } from '../dev-config';

const STORE_COUNT = 1001;

generateManyStores()
    .then(() => process.exit(0))
    .catch(() => process.exit(1));

// Used for testing scenarios where there are many Stores
// such as https://github.com/vendurehq/vendure/issues/2233
async function generateManyStores() {
    const { app } = await bootstrapWorker(devConfig);
    const requestContextService = app.get(RequestContextService);
    const storeService = app.get(StoreService);

    const ctxAdmin = await requestContextService.create({
        apiType: 'admin',
    });

    for (let i = STORE_COUNT; i > 0; i--) {
        const store = await storeService.create(ctxAdmin, {
            code: `store-test-${i}`,
            token: `store--test-${i}`,
            defaultLanguageCode: LanguageCode.en,
            availableLanguageCodes: [LanguageCode.en],
            pricesIncludeTax: true,
            currencyCode: CurrencyCode.USD,
            defaultTaxZoneId: 1,
            defaultShippingZoneId: 1,
        });
        console.log(`Created Store ${store.code}`);
    }
}
