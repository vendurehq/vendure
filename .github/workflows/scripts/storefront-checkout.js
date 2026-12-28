const { chromium } = require('playwright');

/**
 * Places a guest order in a storefront created by `@vendure/create`, as part of the "publish &
 * install" workflow. The storefront starters use the same texts, so one script covers all of them.
 *
 *   node storefront-checkout.js <storefront url> <shop api url>
 */
const [storefrontUrl, shopApiUrl] = process.argv.slice(2);
if (!storefrontUrl || !shopApiUrl) {
    console.error('Usage: node storefront-checkout.js <storefront url> <shop api url>');
    process.exit(1);
}

/** A product with one variant, so the test does not have to choose options. */
async function findProduct() {
    const response = await fetch(shopApiUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            query: '{ products { items { slug name variants { purchasable { isPurchasable } } } } }',
        }),
    });
    const { data, errors } = await response.json();
    if (errors) {
        throw new Error(`The Shop API returned an error: ${JSON.stringify(errors)}`);
    }
    const product = data.products.items.find(
        ({ variants }) => variants.length === 1 && variants[0].purchasable.isPurchasable,
    );
    if (!product) {
        throw new Error('The server has no purchasable product with one variant');
    }
    return product;
}

async function placeGuestOrder(page, product) {
    const button = name => page.getByRole('button', { name, exact: true });

    console.log(`Adding "${product.name}" to the cart...`);
    await page.goto(`${storefrontUrl}/en/product/${product.slug}`, { waitUntil: 'networkidle' });
    await page.getByRole('heading', { level: 1, name: product.name }).waitFor();
    await button('Add to Cart').first().click();
    await page.getByText('Added to cart').first().waitFor();

    await page.goto(`${storefrontUrl}/en/cart`, { waitUntil: 'networkidle' });
    await page.getByText(product.name).first().waitFor();
    await button('Proceed to Checkout').click();

    console.log('Entering the contact and the address...');
    await page.locator('#emailAddress').fill('guest@example.com');
    await page.locator('#firstName').fill('Test');
    await page.locator('#lastName').fill('Guest');
    await button('Continue').click();

    await page.locator('#fullName').fill('Test Guest');
    await page.locator('#streetLine1').fill('Main Street 1');
    await page.locator('#city').fill('Vienna');
    await page.locator('#postalCode').fill('1010');
    await page.locator('#phoneNumber').fill('123456789');
    await page.getByRole('combobox').last().click();
    await page.getByRole('option', { name: 'Austria' }).click();
    await button('Continue').click();

    console.log('Choosing the shipping and payment methods...');
    await page.getByRole('radio').first().click();
    await button('Continue to payment').click();
    await page.getByRole('radio').first().click();
    await button('Continue to review').click();

    console.log('Placing the order...');
    await button('Place Order').click();
    await page.getByText('Order Confirmed!').waitFor();
}

async function run() {
    const product = await findProduct();
    const browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1280, height: 1200 } });
    page.setDefaultTimeout(20_000);
    page.on('pageerror', error => console.log(`Page error: ${error.message}`));
    try {
        await placeGuestOrder(page, product);
        console.log('The guest order was placed ✓');
    } catch (error) {
        console.log(`Failed on ${page.url()}. The page shows:\n${await page.locator('body').innerText()}`);
        throw error;
    } finally {
        await browser.close();
    }
}

run().catch(error => {
    console.error(`::error::The storefront checkout failed: ${error.message}`);
    process.exit(1);
});
