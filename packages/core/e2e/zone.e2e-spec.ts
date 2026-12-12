import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { DeletionResult } from '@vendure/common/lib/generated-types';
import { Facet, LanguageCode, mergeConfig } from '@vendure/core';
import { createTestEnvironment } from '@vendure/testing';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { graphql, ResultOf, VariablesOf } from './graphql/graphql-admin';
import {
    addMembersToZoneDocument,
    createFacetDocument,
    createZoneDocument,
    deleteZoneDocument,
    getCountryListDocument,
    getZoneDocument,
    getZonesDocument,
    removeMembersFromZoneDocument,
    updateZoneDocument,
} from './graphql/shared-definitions';

/* eslint-disable @typescript-eslint/no-non-null-assertion */

const getDefaultMarketDocument = graphql(`
    query ZoneDefaultMarket($storeId: ID) {
        markets(storeId: $storeId) {
            items {
                id
                code
                isDefault
            }
        }
    }
`);

// The default Market of the default Store is named after its Channel while the Channel mirror exists,
// so the message names either
function expectUsedAsMarketDefault(response: { result: string; message?: string | null }) {
    expect(response.result).toBe(DeletionResult.NOT_DELETED);
    expect(response.message).toMatch(
        /^The selected Zone cannot be deleted as it (is )?used as a default in the following (Markets|Channels): /,
    );
    expect(response.message).toContain('__default_channel__');
}

const updateMarketZonesDocument = graphql(`
    mutation ZoneUpdateMarket($input: UpdateMarketInput!) {
        updateMarket(input: $input) {
            id
        }
    }
`);

describe('Zone resolver', () => {
    const { server, adminClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            customFields: {
                Zone: [
                    {
                        name: 'relatedFacet',
                        type: 'relation',
                        entity: Facet,
                    },
                ],
            },
        }),
    );
    let countries: ResultOf<typeof getCountryListDocument>['countries']['items'];
    let zones: Array<{ id: string; name: string }>;
    let oceania: { id: string; name: string };
    let pangaea: ResultOf<typeof createZoneDocument>['createZone'];

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-minimal.csv'),
            customerCount: 1,
        });
        await adminClient.asSuperAdmin();

        const result = await adminClient.query(getCountryListDocument, {});
        countries = result.countries.items;
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await server.destroy();
    });

    it('zones', async () => {
        const result = await adminClient.query(getZonesDocument);
        expect(result.zones.items.length).toBe(5);
        zones = result.zones.items;
        oceania = zones[0];
    });

    it('zone', async () => {
        const result = await adminClient.query(getZoneDocument, {
            id: oceania.id,
        });

        expect(result.zone!.name).toBe('Oceania');
    });

    it('zone.members field resolver', async () => {
        const { activeScope } = await adminClient.query(
            graphql(`
                query GetActiveScopeWithZoneMembers {
                    activeScope {
                        market {
                            defaultShippingZone {
                                id
                                members {
                                    id
                                    name
                                }
                            }
                        }
                    }
                }
            `),
        );

        expect(activeScope.market?.defaultShippingZone?.members.length).toBe(2);
    });

    it('updateZone', async () => {
        const result = await adminClient.query(updateZoneDocument, {
            input: {
                id: oceania.id,
                name: 'oceania2',
            },
        });

        expect(result.updateZone.name).toBe('oceania2');
    });

    it('createZone', async () => {
        const result = await adminClient.query(createZoneDocument, {
            input: {
                name: 'Pangaea',
                memberIds: [countries[0].id, countries[1].id],
            },
        });

        pangaea = result.createZone;
        expect(pangaea.name).toBe('Pangaea');
        expect(pangaea.members.map(m => m.name)).toEqual([countries[0].name, countries[1].name]);
    });

    it('addMembersToZone', async () => {
        const result = await adminClient.query(addMembersToZoneDocument, {
            zoneId: oceania.id,
            memberIds: [countries[2].id, countries[3].id],
        });

        expect(!!result.addMembersToZone.members.find(m => m.name === countries[2].name)).toBe(true);
        expect(!!result.addMembersToZone.members.find(m => m.name === countries[3].name)).toBe(true);
    });

    it('removeMembersFromZone', async () => {
        const result = await adminClient.query(removeMembersFromZoneDocument, {
            zoneId: oceania.id,
            memberIds: [countries[0].id, countries[2].id],
        });

        expect(!!result.removeMembersFromZone.members.find(m => m.name === countries[0].name)).toBe(false);
        expect(!!result.removeMembersFromZone.members.find(m => m.name === countries[2].name)).toBe(false);
        expect(!!result.removeMembersFromZone.members.find(m => m.name === countries[3].name)).toBe(true);
    });

    describe('deletion', () => {
        let defaultMarketId: string;

        it('deletes Zone not used in any TaxRate', async () => {
            const result1 = await adminClient.query(deleteZoneDocument, {
                id: pangaea.id,
            });

            expect(result1.deleteZone).toEqual({
                result: DeletionResult.DELETED,
                message: '',
            });

            const result2 = await adminClient.query(getZonesDocument);
            expect(result2.zones.items.find(c => c.id === pangaea.id)).toBeUndefined();
        });

        it('does not delete Zone that is used in one or more TaxRates', async () => {
            const result1 = await adminClient.query(deleteZoneDocument, {
                id: oceania.id,
            });

            expect(result1.deleteZone).toEqual({
                result: DeletionResult.NOT_DELETED,
                message:
                    'The selected Zone cannot be deleted as it is used in the following ' +
                    'TaxRates: Standard Tax Oceania, Reduced Tax Oceania, Zero Tax Oceania',
            });

            const result2 = await adminClient.query(getZonesDocument);
            expect(result2.zones.items.find(c => c.id === oceania.id)).not.toBeUndefined();
        });

        it('does not delete Zone that is used as a Market defaultTaxZone', async () => {
            const { markets } = await adminClient.query(getDefaultMarketDocument, { storeId: 'T_1' });
            const defaultMarket = markets.items.find(m => m.isDefault);
            if (!defaultMarket) {
                throw new Error('The default Market was not found');
            }
            defaultMarketId = defaultMarket.id;
            await adminClient.query(updateMarketZonesDocument, {
                input: {
                    id: defaultMarketId,
                    defaultTaxZoneId: oceania.id,
                },
            });

            const result1 = await adminClient.query(deleteZoneDocument, {
                id: oceania.id,
            });

            expectUsedAsMarketDefault(result1.deleteZone);

            const result2 = await adminClient.query(getZonesDocument);
            expect(result2.zones.items.find(c => c.id === oceania.id)).not.toBeUndefined();
        });

        it('does not delete Zone that is used as a Market defaultShippingZone', async () => {
            await adminClient.query(updateMarketZonesDocument, {
                input: {
                    id: defaultMarketId,
                    defaultTaxZoneId: 'T_1',
                    defaultShippingZoneId: oceania.id,
                },
            });

            const result1 = await adminClient.query(deleteZoneDocument, {
                id: oceania.id,
            });

            expectUsedAsMarketDefault(result1.deleteZone);

            const result2 = await adminClient.query(getZonesDocument);
            expect(result2.zones.items.find(c => c.id === oceania.id)).not.toBeUndefined();
        });
    });

    describe('Zone custom fields', () => {
        let testFacet: ResultOf<typeof createFacetDocument>['createFacet'];

        // Create a target entity (Facet) to link the Zone to
        it('create a target Facet', async () => {
            const result = await adminClient.query(createFacetDocument, {
                input: {
                    code: 'test-relation-facet',
                    isPrivate: false,
                    translations: [{ languageCode: LanguageCode.en, name: 'Test Relation Facet' }],
                },
            });

            testFacet = result.createFacet;
            expect(testFacet.name).toBe('Test Relation Facet');
        });

        // Test createZone with a custom relation field
        it('createZone persists custom relation field', async () => {
            const input: VariablesOf<typeof createZoneDocument>['input'] = {
                name: 'Zone with Custom Relation',
                memberIds: [],
                customFields: {
                    relatedFacetId: testFacet.id,
                },
            };

            const result = await adminClient.query(createZoneWithCustomFieldsDocument, { input });

            //  Verify the return value
            expect(result.createZone.customFields.relatedFacet.id).toBe(testFacet.id);
            //  Verify by querying it again from the database
            const result2 = await adminClient.query(getZoneWithCustomFieldsDocument, {
                id: result.createZone.id,
            });
            expect(result2.zone?.customFields.relatedFacet.id).toBe(testFacet.id);
        });

        // Test updateZone with a custom relation field
        it('updateZone persists custom relation field', async () => {
            const result = await adminClient.query(updateZoneWithCustomFieldsDocument, {
                input: {
                    id: zones[1].id,
                    customFields: {
                        relatedFacetId: testFacet.id,
                    },
                },
            });

            // Verify the return value
            expect(result.updateZone.customFields.relatedFacet.id).toBe(testFacet.id);

            // Verify by querying it again from the database
            const result2 = await adminClient.query(getZoneWithCustomFieldsDocument, { id: zones[1].id });
            expect(result2.zone?.customFields.relatedFacet.id).toBe(testFacet.id);
        });
    });
});

const zoneWithCustomFieldsFragment = graphql(`
    fragment ZoneCustomFields on Zone {
        customFields {
            relatedFacet {
                id
            }
        }
    }
`);

const createZoneWithCustomFieldsDocument = graphql(
    `
        mutation CreateZoneWithCF($input: CreateZoneInput!) {
            createZone(input: $input) {
                id
                name
                ...ZoneCustomFields
            }
        }
    `,
    [zoneWithCustomFieldsFragment],
);

const updateZoneWithCustomFieldsDocument = graphql(
    `
        mutation UpdateZoneWithCF($input: UpdateZoneInput!) {
            updateZone(input: $input) {
                id
                name
                ...ZoneCustomFields
            }
        }
    `,
    [zoneWithCustomFieldsFragment],
);

const getZoneWithCustomFieldsDocument = graphql(
    `
        query GetZoneWithCustomFields($id: ID!) {
            zone(id: $id) {
                id
                name
                ...ZoneCustomFields
            }
        }
    `,
    [zoneWithCustomFieldsFragment],
);
