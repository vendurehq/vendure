import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { DefaultJobQueuePlugin, DefaultSearchPlugin, mergeConfig } from '@vendure/core';
import { E2E_DEFAULT_SALES_CHANNEL_TOKEN } from '@vendure/testing';
import {
    createTestEnvironment,
    searchContractCases,
    SearchContractEnvironment,
    SearchContractFixture,
    setUpSearchContractFixture,
} from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { TestSearchVisibilityPlugin } from './fixtures/test-plugins/search-visibility-test-plugin';
import { graphql } from './graphql/graphql-admin';
import { awaitRunningJobs } from './utils/await-running-jobs';
/**
 * The cases the default search plugin doesn't pass yet. They run as expected failures, so the
 * suite fails when one starts to pass. An expected failure passes on any error, including the
 * GraphQL validation error of a field that doesn't exist yet, so the cases are checked one by one
 * when their step lands. A test below checks that every id names a case.
 */
const PENDING = new Set<string>([]);

const GET_FIRST_CUSTOMER = graphql(`
    query GetFirstCustomer {
        customers(options: { take: 1, sort: { id: ASC } }) {
            items {
                id
                emailAddress
            }
        }
    }
`);

describe('Search plugin contract: DefaultSearchPlugin', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            plugins: [DefaultSearchPlugin.init({}), DefaultJobQueuePlugin, TestSearchVisibilityPlugin],
        }),
    );
    const env: SearchContractEnvironment = {
        adminClient,
        shopClient,
        awaitIndexed: () => awaitRunningJobs(adminClient, 10_000),
        async restrictShopBuyer(variantIds) {
            const { customers } = await adminClient.query(GET_FIRST_CUSTOMER);
            const customer = customers.items[0];
            const lift = await TestSearchVisibilityPlugin.restrictCustomer(
                server.app,
                customer.id,
                variantIds,
            );
            const login = await shopClient.asUserWithCredentials(customer.emailAddress, 'test');
            if (!login.id) {
                throw new Error(
                    `Could not log in as ${customer.emailAddress as string}: ${login.message as string}`,
                );
            }
            return async () => {
                await shopClient.asAnonymousUser();
                await lift();
            };
        },
    };
    let fixture: SearchContractFixture;

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        // With several SalesChannels, a Shop API request names one: the default, unless a test names another
        shopClient.setSalesChannelToken(E2E_DEFAULT_SALES_CHANNEL_TOKEN);
        fixture = await setUpSearchContractFixture(env);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await awaitRunningJobs(adminClient);
        await server.destroy();
    });

    it('lists only existing cases as pending', () => {
        const ids = searchContractCases.map(contractCase => contractCase.id);
        expect([...PENDING].filter(id => !ids.includes(id))).toEqual([]);
    });

    for (const contractCase of searchContractCases) {
        const test = PENDING.has(contractCase.id) ? it.fails : it;
        test(contractCase.description, async () => {
            expect(await contractCase.run(env, fixture)).toEqual([]);
        });
    }
});
