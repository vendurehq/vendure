import { test as setup } from '@playwright/test';

import { VendureAdminClient } from '../utils/vendure-admin-client.js';

// With one Store, All Stores works in that Store. The Dashboard notices a second Store of another session
// only when a page opens after a minute, so until then a save in All Stores can fail. Many tests create
// Stores, so this second Store, which stays, keeps that out of the tests that run beside them.
// A test for an installation with one Store uses `showOnlyDefaultStore()`.
setup('create a second store', async ({ page }) => {
    const client = new VendureAdminClient(page);
    await client.login();
    // A retry can run after the first attempt created its Store, and a Store's code is unique
    await client.createStore(`e2e-second-store-${Date.now()}`);
});
