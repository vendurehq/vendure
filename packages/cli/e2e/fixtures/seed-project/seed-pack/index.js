// A package with two seed packs, for seed-command.e2e-spec.ts. SEED_PACK_FAIL makes the sample data
// fail: in its transaction ("seed"), or in the work after the commit ("afterCommit").
const { MarketService, ProductService, StockLocationService, ZoneService } = require('@vendure/core');

const shop = {
    name: 'shop',
    answers: {
        locations: { type: 'string-list', description: 'Stock locations to create', required: true },
        market: { type: 'string', description: 'The code of a Market to create' },
    },
    async seed(ctx, app, { answers }) {
        for (const name of answers.locations) {
            await app.get(StockLocationService).create(ctx, { name });
        }
        if (answers.market) {
            await app.get(MarketService).create(ctx, {
                code: answers.market,
                currencyCode: 'USD',
                defaultLanguageCode: 'en',
                pricesIncludeTax: false,
            });
        }
    },
};

const demo = {
    name: 'demo',
    async seed(ctx, app) {
        await app.get(ProductService).create(ctx, {
            translations: [{ languageCode: 'en', name: 'Sample', slug: 'sample', description: '' }],
        });
        if (process.env.SEED_PACK_FAIL === 'seed') {
            throw new Error('The sample data failed');
        }
    },
    // The zone stands for work that needs the committed data. It is safe to repeat.
    async afterCommit(ctx, app) {
        if (process.env.SEED_PACK_FAIL === 'afterCommit') {
            throw new Error('The images failed');
        }
        const { items } = await app.get(ZoneService).findAll(ctx, { filter: { name: { eq: 'Images' } } });
        if (!items.length) {
            await app.get(ZoneService).create(ctx, { name: 'Images' });
        }
    },
};

exports.seedPacks = [shop, demo];
