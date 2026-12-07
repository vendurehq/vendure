/* eslint-disable @typescript-eslint/no-non-null-assertion */
import { CurrencyCode, DeletionResult, LanguageCode, Permission } from '@vendure/common/lib/generated-types';
import { createTestEnvironment, E2E_DEFAULT_CHANNEL_TOKEN } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { initialData } from '../../../e2e-common/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '../../../e2e-common/test-config';

import { graphql } from './graphql/graphql-admin';
import {
    createAdministratorDocument,
    createChannelDocument,
    createRoleDocument,
} from './graphql/shared-definitions';
import { assertThrowsWithMessage } from './utils/assert-throws-with-message';
import { storeScope } from './utils/role-scope';

/**
 * Zones and TaxRates have an owner: global, or a Store. A global TaxRate applies in every Store, and
 * a Store sees only the global rows and its own.
 *
 * It is a suite of its own because it needs two more Channels and a Store administrator, which the
 * Zone and TaxRate suites don't set up.
 */

const STORE_A_TOKEN = 'tax-store-a-token';
const STORE_B_TOKEN = 'tax-store-b-token';
const FORBIDDEN = 'You are not currently authorized to perform this action';

const createZoneDocument = graphql(`
    mutation TaxOwnerCreateZone($input: CreateZoneInput!) {
        createZone(input: $input) {
            id
            owner {
                kind
                storeId
            }
        }
    }
`);

const zonesDocument = graphql(`
    query TaxOwnerZones {
        zones {
            items {
                id
                name
            }
        }
        taxRates {
            items {
                id
                name
            }
        }
    }
`);

const zoneDocument = graphql(`
    query TaxOwnerZone($id: ID!) {
        zone(id: $id) {
            id
        }
    }
`);

const updateZoneDocument = graphql(`
    mutation TaxOwnerUpdateZone($input: UpdateZoneInput!) {
        updateZone(input: $input) {
            id
        }
    }
`);

const createTaxRateDocument = graphql(`
    mutation TaxOwnerCreateTaxRate($input: CreateTaxRateInput!) {
        createTaxRate(input: $input) {
            id
            owner {
                kind
                storeId
            }
        }
    }
`);

const updateTaxRateDocument = graphql(`
    mutation TaxOwnerUpdateTaxRate($input: UpdateTaxRateInput!) {
        updateTaxRate(input: $input) {
            id
        }
    }
`);

const deleteTaxRateDocument = graphql(`
    mutation TaxOwnerDeleteTaxRate($id: ID!) {
        deleteTaxRate(id: $id) {
            result
        }
    }
`);

const variantPriceDocument = graphql(`
    query TaxOwnerVariant {
        productVariant(id: "T_1") {
            price
            priceWithTax
        }
    }
`);

const updateChannelZonesDocument = graphql(`
    mutation TaxOwnerUpdateChannel($input: UpdateChannelInput!) {
        updateChannel(input: $input) {
            ... on Channel {
                id
            }
        }
    }
`);

const assignProductDocument = graphql(`
    mutation TaxOwnerAssignProduct($input: AssignProductsToChannelInput!) {
        assignProductsToChannel(input: $input) {
            id
        }
    }
`);

describe('Zone and TaxRate owners', () => {
    const { server, adminClient } = createTestEnvironment(testConfig());
    const storeIds: string[] = [];
    let globalRateId: string;
    let storeAZoneId: string;
    let storeARateId: string;
    let categoryId: string;

    async function asSuperAdminIn(token: string) {
        await adminClient.asSuperAdmin();
        adminClient.setChannelToken(token);
    }

    async function asStoreAAdmin() {
        adminClient.setChannelToken(STORE_A_TOKEN);
        await adminClient.asUserWithCredentials('tax-a-admin@test.com', 'test');
    }

    async function effectiveRate(token: string) {
        await asSuperAdminIn(token);
        const { productVariant } = await adminClient.query(variantPriceDocument);
        return Math.round((productVariant!.priceWithTax / productVariant!.price - 1) * 100);
    }

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();
        for (const [code, token] of [
            ['tax-store-a', STORE_A_TOKEN],
            ['tax-store-b', STORE_B_TOKEN],
        ]) {
            const { createChannel } = await adminClient.query(createChannelDocument, {
                input: {
                    code,
                    token,
                    defaultLanguageCode: LanguageCode.en,
                    defaultCurrencyCode: CurrencyCode.USD,
                    pricesIncludeTax: false,
                    defaultShippingZoneId: 'T_1',
                    defaultTaxZoneId: 'T_1',
                },
            });
            if (!('id' in createChannel)) {
                throw new Error('Could not create the Channel');
            }
            storeIds.push(createChannel.id);
            await adminClient.query(assignProductDocument, {
                input: { productIds: ['T_1'], channelId: createChannel.id },
            });
        }
        adminClient.setChannelToken(STORE_A_TOKEN);
        const { createRole } = await adminClient.query(createRoleDocument, {
            input: {
                code: 'tax-store-a',
                description: 'Store A settings admin',
                permissions: [
                    Permission.CreateSettings,
                    Permission.ReadSettings,
                    Permission.UpdateSettings,
                    Permission.DeleteSettings,
                    Permission.ReadCatalog,
                ],
            },
        });
        await adminClient.query(createAdministratorDocument, {
            input: {
                firstName: 'Tax',
                lastName: 'A',
                emailAddress: 'tax-a-admin@test.com',
                password: 'test',
                roleAssignments: [{ roleId: createRole.id, scope: storeScope(storeIds[0]) }],
            },
        });
        adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        const { taxRates } = await adminClient.query(
            graphql(`
                query TaxOwnerSeedRates {
                    taxRates {
                        items {
                            id
                            category {
                                id
                            }
                            zone {
                                id
                            }
                        }
                    }
                }
            `),
        );
        const { productVariant } = await adminClient.query(
            graphql(`
                query TaxOwnerSeedVariant {
                    productVariant(id: "T_1") {
                        taxCategory {
                            id
                        }
                    }
                }
            `),
        );
        categoryId = productVariant!.taxCategory.id;
        globalRateId = taxRates.items.find(r => r.category.id === categoryId && r.zone?.id === 'T_1')!.id;
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('gives a row created in a Store context to that Store', async () => {
        await asStoreAAdmin();
        const { createZone } = await adminClient.query(createZoneDocument, {
            input: { name: 'Store A zone' },
        });
        storeAZoneId = createZone.id;
        expect(createZone.owner).toEqual({ kind: 'STORE', storeId: storeIds[0] });
    });

    it('refuses a global rate on a Store-owned Zone', async () => {
        await asSuperAdminIn(E2E_DEFAULT_CHANNEL_TOKEN);
        await assertThrowsWithMessage(
            () =>
                adminClient.query(createTaxRateDocument, {
                    input: { name: 'bad', enabled: true, value: 1, categoryId, zoneId: storeAZoneId },
                }),
            'is owned by a Store',
        )();
    });

    it('reports a Store-owned Zone without a country for its Channel only', async () => {
        await asSuperAdminIn(E2E_DEFAULT_CHANNEL_TOKEN);
        const { storeReadiness } = await adminClient.query(
            graphql(`
                query TaxOwnerReadiness {
                    storeReadiness {
                        findings {
                            code
                            channelId
                            zoneId
                        }
                    }
                }
            `),
        );
        const findings = storeReadiness.findings.filter(f => f.zoneId === storeAZoneId);
        expect(findings.map(f => [f.code, f.channelId])).toEqual([
            ['store.zone.no-enabled-country', storeIds[0]],
        ]);
    });

    it('takes only global Zones, or those of the Channel, as default zones', async () => {
        await asSuperAdminIn(E2E_DEFAULT_CHANNEL_TOKEN);
        await assertThrowsWithMessage(
            () =>
                adminClient.query(updateChannelZonesDocument, {
                    input: { id: storeIds[1], defaultTaxZoneId: storeAZoneId },
                }),
            'is owned by a Store',
        )();
        await assertThrowsWithMessage(
            () =>
                adminClient.query(createChannelDocument, {
                    input: {
                        code: 'tax-store-c',
                        token: 'tax-store-c-token',
                        defaultLanguageCode: LanguageCode.en,
                        defaultCurrencyCode: CurrencyCode.USD,
                        pricesIncludeTax: false,
                        defaultShippingZoneId: storeAZoneId,
                        defaultTaxZoneId: 'T_1',
                    },
                }),
            'is owned by a Store',
        )();
        const { updateChannel } = await adminClient.query(updateChannelZonesDocument, {
            input: { id: storeIds[0], defaultShippingZoneId: storeAZoneId },
        });
        expect(updateChannel).toHaveProperty('id', storeIds[0]);
        await adminClient.query(updateChannelZonesDocument, {
            input: { id: storeIds[0], defaultShippingZoneId: 'T_1' },
        });
    });

    it("lets a Store rate target its own Zone, but not another Store's", async () => {
        await asStoreAAdmin();
        const { createTaxRate } = await adminClient.query(createTaxRateDocument, {
            input: { name: 'own zone', enabled: true, value: 3, categoryId, zoneId: storeAZoneId },
        });
        expect(createTaxRate.owner).toEqual({ kind: 'STORE', storeId: storeIds[0] });
        await adminClient.query(deleteTaxRateDocument, { id: createTaxRate.id });

        await asSuperAdminIn(STORE_B_TOKEN);
        const { createZone } = await adminClient.query(createZoneDocument, {
            input: { name: 'Store B zone' },
        });
        await asStoreAAdmin();
        await assertThrowsWithMessage(
            () =>
                adminClient.query(createTaxRateDocument, {
                    input: { name: 'bad', enabled: true, value: 1, categoryId, zoneId: createZone.id },
                }),
            'No Zone with the id',
        )();
    });

    it('applies a global TaxRate change in two Stores', async () => {
        await asSuperAdminIn(E2E_DEFAULT_CHANNEL_TOKEN);
        await adminClient.query(updateTaxRateDocument, { input: { id: globalRateId, value: 30 } });
        expect(await effectiveRate(STORE_A_TOKEN)).toBe(30);
        expect(await effectiveRate(STORE_B_TOKEN)).toBe(30);
    });

    it('does not let a Store admin edit or delete a global rate', async () => {
        await asStoreAAdmin();
        await assertThrowsWithMessage(
            () => adminClient.query(updateTaxRateDocument, { input: { id: globalRateId, value: 1 } }),
            FORBIDDEN,
        )();
        await assertThrowsWithMessage(
            () => adminClient.query(deleteTaxRateDocument, { id: globalRateId }),
            FORBIDDEN,
        )();
        await assertThrowsWithMessage(
            () => adminClient.query(updateZoneDocument, { input: { id: 'T_1', name: 'renamed' } }),
            FORBIDDEN,
        )();
    });

    it('lets a Store admin create a rate which applies in its Store only', async () => {
        const defaultChannelRate = await effectiveRate(E2E_DEFAULT_CHANNEL_TOKEN);
        await asStoreAAdmin();
        const { createTaxRate } = await adminClient.query(createTaxRateDocument, {
            input: { name: 'Store A rate', enabled: true, value: 5, categoryId, zoneId: 'T_1' },
        });
        storeARateId = createTaxRate.id;
        expect(createTaxRate.owner).toEqual({ kind: 'STORE', storeId: storeIds[0] });
        expect(await effectiveRate(STORE_A_TOKEN)).toBe(5);
        expect(await effectiveRate(STORE_B_TOKEN)).toBe(30);
        expect(await effectiveRate(E2E_DEFAULT_CHANNEL_TOKEN)).toBe(defaultChannelRate);
    });

    it("hides a Store's zone and rate from another Store", async () => {
        await asSuperAdminIn(STORE_B_TOKEN);
        const { zone } = await adminClient.query(zoneDocument, { id: storeAZoneId });
        expect(zone).toBeNull();
        const { zones, taxRates } = await adminClient.query(zonesDocument);
        expect(zones.items.map(z => z.id)).not.toContain(storeAZoneId);
        expect(taxRates.items.map(r => r.id)).not.toContain(storeARateId);
        expect(taxRates.items.map(r => r.id)).toContain(globalRateId);
        await assertThrowsWithMessage(
            () => adminClient.query(updateTaxRateDocument, { input: { id: storeARateId, value: 1 } }),
            'No TaxRate with the id',
        )();

        adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
        const { taxRates: all } = await adminClient.query(zonesDocument);
        expect(all.items.map(r => r.id)).toContain(storeARateId);
    });

    it('lets the owner delete its rate', async () => {
        await asStoreAAdmin();
        const { deleteTaxRate } = await adminClient.query(deleteTaxRateDocument, { id: storeARateId });
        expect(deleteTaxRate.result).toBe(DeletionResult.DELETED);
        expect(await effectiveRate(STORE_A_TOKEN)).toBe(30);
    });
});
