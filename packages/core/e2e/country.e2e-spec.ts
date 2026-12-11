import { CurrencyCode, DeletionResult, LanguageCode } from '@vendure/common/lib/generated-types';
import { createTestEnvironment } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import {
    createCountryDocument,
    deleteCountryDocument,
    getCountryDocument,
} from './graphql/admin-definitions';
import { graphql, ResultOf } from './graphql/graphql-admin';
import { getCountryListDocument, updateCountryDocument } from './graphql/shared-definitions';

/* eslint-disable @typescript-eslint/no-non-null-assertion */

const createMarketDocument = graphql(`
    mutation CreateMarketOfCountry($input: CreateMarketInput!) {
        createMarket(input: $input) {
            id
            code
        }
    }
`);

const createSellerDocument = graphql(`
    mutation CreateSellerOfCountry($input: CreateSellerInput!) {
        createSeller(input: $input) {
            id
            countryCode
        }
    }
`);

const sellerDocument = graphql(`
    query SellerOfCountry($id: ID!) {
        seller(id: $id) {
            id
            countryCode
        }
    }
`);

describe('Country resolver', () => {
    const { server, adminClient } = createTestEnvironment(testConfig());
    let countries: ResultOf<typeof getCountryListDocument>['countries']['items'];
    let GB: ResultOf<typeof getCountryListDocument>['countries']['items'][number];
    let AT: ResultOf<typeof getCountryListDocument>['countries']['items'][number];

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('countries', async () => {
        const result = await adminClient.query(getCountryListDocument, {});

        expect(result.countries.totalItems).toBe(7);
        countries = result.countries.items;
        GB = countries.find(c => c.code === 'GB')!;
        AT = countries.find(c => c.code === 'AT')!;
    });

    it('country', async () => {
        const result = await adminClient.query(getCountryDocument, {
            id: GB.id,
        });

        expect(result.country!.name).toBe(GB.name);
    });

    it('updateCountry', async () => {
        const result = await adminClient.query(updateCountryDocument, {
            input: {
                id: AT.id,
                enabled: false,
            },
        });

        expect(result.updateCountry.enabled).toBe(false);
    });

    it('createCountry', async () => {
        const result = await adminClient.query(createCountryDocument, {
            input: {
                code: 'GL',
                enabled: true,
                translations: [{ languageCode: LanguageCode.en, name: 'Gondwanaland' }],
            },
        });

        expect(result.createCountry.name).toBe('Gondwanaland');
    });

    describe('deletion', () => {
        it('deletes Country not used in any address', async () => {
            const result1 = await adminClient.query(deleteCountryDocument, { id: AT.id });

            expect(result1.deleteCountry).toEqual({
                result: DeletionResult.DELETED,
                message: '',
            });

            const result2 = await adminClient.query(getCountryListDocument, {});
            expect(result2.countries.items.find(c => c.id === AT.id)).toBeUndefined();
        });

        it('does not delete Country that is used in one or more addresses', async () => {
            const result1 = await adminClient.query(deleteCountryDocument, { id: GB.id });

            expect(result1.deleteCountry).toEqual({
                result: DeletionResult.NOT_DELETED,
                message: 'The selected Country cannot be deleted as it is used in 1 Address',
            });

            const result2 = await adminClient.query(getCountryListDocument, {});
            expect(result2.countries.items.find(c => c.id === GB.id)).not.toBeUndefined();
        });

        async function createCountry(code: string) {
            const { createCountry: country } = await adminClient.query(createCountryDocument, {
                input: { code, enabled: true, translations: [{ languageCode: LanguageCode.en, name: code }] },
            });
            return country;
        }

        // Deleting it would empty the Market's country list, which then allows every country
        it('does not delete a Country which a Market lists', async () => {
            const country = await createCountry('XM');
            await adminClient.query(createMarketDocument, {
                input: {
                    storeId: 'T_1',
                    code: 'xm-market',
                    currencyCode: CurrencyCode.USD,
                    defaultLanguageCode: LanguageCode.en,
                    pricesIncludeTax: false,
                    countryIds: [country.id],
                },
            });

            const { deleteCountry } = await adminClient.query(deleteCountryDocument, { id: country.id });

            expect(deleteCountry).toEqual({
                result: DeletionResult.NOT_DELETED,
                message:
                    'The selected Country cannot be deleted as it is used by the following Markets: xm-market',
            });
        });

        it('updates the countryCode of Sellers with the code of the Country', async () => {
            const country = await createCountry('XS');
            const { createSeller } = await adminClient.query(createSellerDocument, {
                input: { name: 'XS Seller', countryCode: 'XS' },
            });

            await adminClient.query(updateCountryDocument, { input: { id: country.id, code: 'XT' } });

            const { seller } = await adminClient.query(sellerDocument, { id: createSeller.id });
            expect(seller?.countryCode).toBe('XT');
        });

        it('does not delete a Country which is the tax origin of a Seller', async () => {
            const country = await createCountry('XO');
            await adminClient.query(createSellerDocument, {
                input: { name: 'XO Seller', countryCode: 'XO' },
            });

            const { deleteCountry } = await adminClient.query(deleteCountryDocument, { id: country.id });

            expect(deleteCountry).toEqual({
                result: DeletionResult.NOT_DELETED,
                message:
                    'The selected Country cannot be deleted as it is the tax origin of the following Sellers: XO Seller',
            });
        });
    });
});
