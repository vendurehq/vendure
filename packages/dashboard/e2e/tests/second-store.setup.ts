import { test as setup } from '@playwright/test';

import { VendureAdminClient } from '../utils/vendure-admin-client.js';

// With one Store, All Stores works in that Store. A page that is open while another session creates a
// second Store does not notice it, and its next save in All Stores fails. This is a known bug of the
// Dashboard (OSS-2005). Many tests create Stores, so this second Store, which stays, keeps the bug out of
// the tests that run beside them. It does not fix it.
// A test for an installation with one Store uses `showOnlyDefaultStore()`.
setup('create a second store', async ({ page }) => {
    const client = new VendureAdminClient(page);
    await client.login();
    // A retry can run after the first attempt created its Store, and a Store's code is unique
    await client.createStore(`e2e-second-store-${Date.now()}`);
});
