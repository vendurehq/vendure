import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import gql from 'graphql-tag';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTestEnvironment } from '../../testing/lib/create-test-environment';

import { assertThrowsWithMessage } from './utils/assert-throws-with-message';

// #5080 — input fields marked with `@nonBlank` reject empty and whitespace-only strings
describe('@nonBlank input fields', () => {
    const { server, adminClient, shopClient } = createTestEnvironment(testConfig());
    let originalValues: { facetCode: string; sku: string };

    async function getStoredValues() {
        const { facet, productVariant } = await adminClient.query(gql`
            query {
                facet(id: "T_1") {
                    code
                }
                productVariant(id: "T_1") {
                    sku
                }
            }
        `);
        return { facetCode: facet.code, sku: productVariant.sku };
    }

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        originalValues = await getStoredValues();
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it(
        'rejects a whitespace-only translation name',
        assertThrowsWithMessage(
            () =>
                adminClient.query(gql`
                    mutation {
                        createProduct(
                            input: { translations: [{ languageCode: en, name: "   ", slug: "blank-name" }] }
                        ) {
                            id
                        }
                    }
                `),
            'The "name" field cannot be blank',
        ),
    );

    it(
        'rejects a blank value in a nested input',
        assertThrowsWithMessage(
            () =>
                adminClient.query(gql`
                    mutation {
                        createFacet(
                            input: {
                                code: "nested"
                                isPrivate: false
                                translations: [{ languageCode: en, name: "Nested" }]
                                values: [{ code: "", translations: [{ languageCode: en, name: "Value" }] }]
                            }
                        ) {
                            id
                        }
                    }
                `),
            'The "code" field cannot be blank',
        ),
    );

    it(
        'rejects a blank value passed as a variable',
        assertThrowsWithMessage(
            () =>
                adminClient.query(
                    gql`
                        mutation ($input: CreateTagInput!) {
                            createTag(input: $input) {
                                id
                            }
                        }
                    `,
                    { input: { value: '' } },
                ),
            'The "value" field cannot be blank',
        ),
    );

    it(
        'checks each aliased mutation against its own input type',
        assertThrowsWithMessage(
            () =>
                adminClient.query(gql`
                    mutation {
                        a: createTaxCategory(input: { name: "Non-blank" }) {
                            name
                        }
                        b: createTag(input: { value: " " }) {
                            value
                        }
                    }
                `),
            'The "value" field cannot be blank',
        ),
    );

    it('allows a partial update that omits the field', async () => {
        const { updateProduct } = await adminClient.query(gql`
            mutation {
                updateProduct(input: { id: "T_1", enabled: true }) {
                    id
                }
            }
        `);
        expect(updateProduct.id).toBe('T_1');
    });

    it(
        'rejects a blank value on the Shop API',
        assertThrowsWithMessage(
            () =>
                shopClient.query(gql`
                    mutation {
                        registerCustomerAccount(input: { emailAddress: " " }) {
                            __typename
                        }
                    }
                `),
            'The "emailAddress" field cannot be blank',
        ),
    );

    // #5080 - the examples from the issue report
    describe('fields listed in #5080', () => {
        it(
            'rejects updateFacet with an empty code',
            assertThrowsWithMessage(
                () =>
                    adminClient.query(gql`
                        mutation {
                            updateFacet(input: { id: "T_1", code: "" }) {
                                id
                            }
                        }
                    `),
                'The "code" field cannot be blank',
            ),
        );

        it(
            'rejects updateProductVariants with a whitespace-only sku',
            assertThrowsWithMessage(
                () =>
                    adminClient.query(gql`
                        mutation {
                            updateProductVariants(input: [{ id: "T_1", sku: "   " }]) {
                                id
                            }
                        }
                    `),
                'The "sku" field cannot be blank',
            ),
        );

        it(
            'rejects updateStore with an empty token',
            assertThrowsWithMessage(
                () =>
                    adminClient.query(gql`
                        mutation {
                            updateStore(input: { id: "T_1", token: "" }) {
                                id
                            }
                        }
                    `),
                'The "token" field cannot be blank',
            ),
        );

        it(
            'rejects createAdministrator with an empty lastName',
            assertThrowsWithMessage(
                () =>
                    adminClient.query(gql`
                        mutation {
                            createAdministrator(
                                input: {
                                    firstName: "Blank"
                                    lastName: ""
                                    emailAddress: "blank-5080@test.com"
                                    password: "test"
                                    roleAssignments: [{ roleId: "1", scope: { kind: GLOBAL } }]
                                }
                            ) {
                                id
                            }
                        }
                    `),
                'The "lastName" field cannot be blank',
            ),
        );

        it('rejects setCustomerForOrder with an empty firstName on the Shop API', async () => {
            await shopClient.asAnonymousUser();
            await shopClient.query(gql`
                mutation {
                    addItemToOrder(productVariantId: "T_1", quantity: 1) {
                        ... on Order {
                            id
                        }
                    }
                }
            `);
            await assertThrowsWithMessage(
                () =>
                    shopClient.query(gql`
                        mutation {
                            setCustomerForOrder(
                                input: {
                                    firstName: " "
                                    lastName: "Blank"
                                    emailAddress: "shop-5080@test.com"
                                }
                            ) {
                                ... on Order {
                                    id
                                }
                            }
                        }
                    `),
                'The "firstName" field cannot be blank',
            )();
        });

        // Storefronts with a single "full name" field send an empty lastName, and a billing or
        // pickup address may have no street, so these fields are not marked with @nonBlank.
        it('accepts an empty lastName and an empty streetLine1 at checkout', async () => {
            const { setCustomerForOrder } = await shopClient.query(gql`
                mutation {
                    setCustomerForOrder(
                        input: { firstName: "Full Name", lastName: "", emailAddress: "shop-5080@test.com" }
                    ) {
                        __typename
                    }
                }
            `);
            expect(setCustomerForOrder.__typename).toBe('Order');
            const { setOrderBillingAddress } = await shopClient.query(gql`
                mutation {
                    setOrderBillingAddress(input: { streetLine1: "", countryCode: "AT" }) {
                        __typename
                    }
                }
            `);
            expect(setOrderBillingAddress.__typename).toBe('Order');
        });

        it('accepts an empty description, which is not marked with @nonBlank', async () => {
            const { createCollection } = await adminClient.query(gql`
                mutation {
                    createCollection(
                        input: {
                            filters: []
                            translations: [
                                {
                                    languageCode: en
                                    name: "Empty description"
                                    slug: "empty-desc-5080"
                                    description: ""
                                }
                            ]
                        }
                    ) {
                        name
                        description
                    }
                }
            `);
            expect(createCollection).toEqual({ name: 'Empty description', description: '' });
        });

        it('keeps a customer who registered without a name editable', async () => {
            const emailAddress = 'registered-no-name-5080@test.com';
            await shopClient.asAnonymousUser();
            const { registerCustomerAccount } = await shopClient.query(
                gql`
                    mutation ($input: RegisterCustomerInput!) {
                        registerCustomerAccount(input: $input) {
                            __typename
                        }
                    }
                `,
                { input: { emailAddress, password: 'test' } },
            );
            expect(registerCustomerAccount.__typename).toBe('Success');
            const { customers } = await adminClient.query(
                gql`
                    query ($email: String!) {
                        customers(options: { filter: { emailAddress: { eq: $email } } }) {
                            items {
                                id
                                firstName
                                lastName
                            }
                        }
                    }
                `,
                { email: emailAddress },
            );
            const customer = customers.items[0];
            expect(customer).toMatchObject({ firstName: '', lastName: '' });

            const updateCustomer = gql`
                mutation ($input: UpdateCustomerInput!) {
                    updateCustomer(input: $input) {
                        ... on Customer {
                            phoneNumber
                        }
                    }
                }
            `;
            // Only the phone number, as an API client would send it
            const phoneOnly = await adminClient.query(updateCustomer, {
                input: { id: customer.id, phoneNumber: '+43 1' },
            });
            expect(phoneOnly.updateCustomer.phoneNumber).toBe('+43 1');
            // Every field, as the Dashboard customer form sends it
            const fullForm = await adminClient.query(updateCustomer, {
                input: { id: customer.id, firstName: '', lastName: '', phoneNumber: '+43 2', emailAddress },
            });
            expect(fullForm.updateCustomer.phoneNumber).toBe('+43 2');

            await assertThrowsWithMessage(
                () => adminClient.query(updateCustomer, { input: { id: customer.id, emailAddress: ' ' } }),
                'The "emailAddress" field cannot be blank',
            )();
        });

        it('leaves the stored values unchanged after the rejected mutations', async () => {
            expect(await getStoredValues()).toEqual(originalValues);
        });
    });
});
