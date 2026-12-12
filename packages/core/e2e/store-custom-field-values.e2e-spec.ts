/**
 * The Store-scoped custom field values of Facets, FacetValues, Assets, ProductOptionGroups and
 * ProductOptions are rows of a Store table, such as `facet_store`, which hold values only: the
 * entity's owner decides where it is read. These tests use a Facet, and the upgrade helper which
 * copies the values from the Channel tables of a database created by a 4.0 pre-release.
 */
import { initialData } from '@tools/e2e/e2e-initial-data';
import { TEST_SETUP_TIMEOUT_MS, testConfig } from '@tools/e2e/test-config';
import { CurrencyCode, LanguageCode } from '@vendure/common/lib/generated-types';
import { Asset, mergeConfig, RequestContextService, TransactionalConnection } from '@vendure/core';
import { createStore, createTestEnvironment, E2E_DEFAULT_CHANNEL_TOKEN } from '@vendure/testing';
import gql from 'graphql-tag';
import path from 'path';
import { QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
    migrateStoreCustomFieldValues,
    removeLegacyStoreCustomFieldValueTables,
} from '../src/migration-utils/v4_0_store_custom_field_values';

const STORE_B_TOKEN = 'values-store-b-token';
const FACET_ID = 'T_1';

const GET_FACET = gql`
    query GetFacetValues($id: ID!) {
        facet(id: $id) {
            id
            customFields {
                storeNote
                storePriority
                storeAssets {
                    id
                }
            }
        }
    }
`;

const UPDATE_FACET = gql`
    mutation UpdateFacetValues($input: UpdateFacetInput!) {
        updateFacet(input: $input) {
            id
        }
    }
`;

const CREATE_FACET = gql`
    mutation CreateFacetWithoutValues($input: CreateFacetInput!) {
        createFacet(input: $input) {
            id
        }
    }
`;

const REMOVE_FACETS = gql`
    mutation RemoveFacets($input: RemoveFacetsFromChannelInput!) {
        removeFacetsFromChannel(input: $input) {
            ... on Facet {
                id
            }
        }
    }
`;

// The tables which TypeORM named after the Channel table, as it named those of every Channel table
const LEGACY_TABLE = 'facet_channels_channel';
const LEGACY_ASSETS_TABLE = 'facet_channels_channel_custom_fields_store_assets_asset';

describe('Store-scoped custom field values of catalog entities', () => {
    const { server, adminClient } = createTestEnvironment(
        mergeConfig(testConfig(), {
            customFields: {
                Facet: [
                    { name: 'storeNote', type: 'string', scope: 'store', nullable: true },
                    { name: 'storePriority', type: 'int', scope: 'store', defaultValue: 5 },
                    {
                        name: 'storeAssets',
                        type: 'relation',
                        entity: Asset,
                        list: true,
                        scope: 'store',
                        nullable: true,
                    },
                ],
            },
        }),
    );
    let storeBId: string;
    let queryRunner: QueryRunner;
    let esc: (name: string) => string;

    const numeric = (id: string) => Number(id.replace(/^T_/, ''));

    async function facetIn(token: string, id = FACET_ID) {
        adminClient.setChannelToken(token);
        const { facet } = await adminClient.query(GET_FACET, { id });
        return facet.customFields;
    }

    async function storeRows(): Promise<Array<{ storeId: number; note: string | null }>> {
        const rows: Array<{ storeId: number | string; note: string | null }> = await queryRunner.query(
            `SELECT ${esc('storeId')} AS ${esc('storeId')}, ${esc('customFieldsStorenote')} AS ${esc('note')}
             FROM ${esc('facet_store')} WHERE ${esc('facetId')} = ${numeric(FACET_ID)}
             ORDER BY ${esc('storeId')}`,
        );
        return rows.map(row => ({ storeId: Number(row.storeId), note: row.note }));
    }

    beforeAll(async () => {
        await server.init({
            initialData,
            productsCsvPath: path.join(__dirname, 'fixtures/e2e-products-full.csv'),
            customerCount: 0,
        });
        await adminClient.asSuperAdmin();
        ({ storeId: storeBId } = await createStore(adminClient, {
            code: 'values-store-b',
            token: STORE_B_TOKEN,
            defaultLanguageCode: LanguageCode.en,
            currencyCode: CurrencyCode.USD,
            pricesIncludeTax: false,
            defaultShippingZoneId: 'T_1',
            defaultTaxZoneId: 'T_1',
        }));
        const rawConnection = server.app.get(TransactionalConnection).rawConnection;
        queryRunner = rawConnection.createQueryRunner();
        esc = (name: string) => rawConnection.driver.escape(name);
    }, TEST_SETUP_TIMEOUT_MS);

    afterAll(async () => {
        await queryRunner?.release();
        await server.destroy();
    });

    describe('values-only rows', () => {
        it('a Store without a row reads the default values', async () => {
            expect(await facetIn(STORE_B_TOKEN)).toEqual({
                storeNote: null,
                storePriority: 5,
                storeAssets: [],
            });
            expect(await storeRows()).toEqual([]);
        });

        it("the first write in a Store inserts the Store's row, and no other Store's", async () => {
            adminClient.setChannelToken(STORE_B_TOKEN);
            await adminClient.query(UPDATE_FACET, {
                input: { id: FACET_ID, customFields: { storeNote: 'b', storeAssetsIds: ['T_1'] } },
            });
            expect(await facetIn(STORE_B_TOKEN)).toEqual({
                storeNote: 'b',
                storePriority: 5,
                storeAssets: [{ id: 'T_1' }],
            });
            expect(await storeRows()).toEqual([{ storeId: numeric(storeBId), note: 'b' }]);
            expect(await facetIn(E2E_DEFAULT_CHANNEL_TOKEN)).toEqual({
                storeNote: null,
                storePriority: 5,
                storeAssets: [],
            });
        });

        it('removing the row resets the values, and the Facet is still read in the Store', async () => {
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            await adminClient.query(REMOVE_FACETS, {
                input: { facetIds: [FACET_ID], channelId: storeBId, force: true },
            });
            expect(await storeRows()).toEqual([]);
            expect(await facetIn(STORE_B_TOKEN)).toEqual({
                storeNote: null,
                storePriority: 5,
                storeAssets: [],
            });
        });
    });

    describe('removeFacetsFromChannel()', () => {
        it('resets the values of a Facet without FacetValues', async () => {
            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            const { createFacet } = await adminClient.query(CREATE_FACET, {
                input: {
                    code: 'no-values',
                    isPrivate: false,
                    translations: [{ languageCode: LanguageCode.en, name: 'No values' }],
                },
            });
            adminClient.setChannelToken(STORE_B_TOKEN);
            await adminClient.query(UPDATE_FACET, {
                input: { id: createFacet.id, customFields: { storeNote: 'b' } },
            });
            expect((await facetIn(STORE_B_TOKEN, createFacet.id)).storeNote).toBe('b');

            adminClient.setChannelToken(E2E_DEFAULT_CHANNEL_TOKEN);
            const { removeFacetsFromChannel } = await adminClient.query(REMOVE_FACETS, {
                input: { facetIds: [createFacet.id], channelId: storeBId },
            });
            expect(removeFacetsFromChannel).toEqual([{ id: createFacet.id }]);
            expect((await facetIn(STORE_B_TOKEN, createFacet.id)).storeNote).toBeNull();
        });
    });

    // A system Asset, such as an administrator's avatar, has no owner, but is in no Store's catalog
    describe('system Assets', () => {
        const SYSTEM_ASSET_ID = 'T_2';

        beforeAll(async () => {
            await queryRunner.query(
                `UPDATE ${esc('asset')} SET ${esc('usage')} = 'SYSTEM' WHERE ${esc('id')} = ${numeric(SYSTEM_ASSET_ID)}`,
            );
        });

        afterAll(async () => {
            await queryRunner.query(
                `UPDATE ${esc('asset')} SET ${esc('usage')} = 'LIBRARY' WHERE ${esc('id')} = ${numeric(SYSTEM_ASSET_ID)}`,
            );
        });

        it('cannot be linked by a relation custom field in a Store', async () => {
            adminClient.setChannelToken(STORE_B_TOKEN);
            await expect(
                adminClient.query(UPDATE_FACET, {
                    input: { id: FACET_ID, customFields: { storeAssetsIds: [SYSTEM_ASSET_ID] } },
                }),
            ).rejects.toThrow(`No Asset with the id "${numeric(SYSTEM_ASSET_ID)}" could be found`);
        });

        it('is not found in a Store', async () => {
            const ctx = await server.app
                .get(RequestContextService)
                .create({ apiType: 'admin', channelOrToken: STORE_B_TOKEN });
            const found = await server.app
                .get(TransactionalConnection)
                .findByIdsInChannel(ctx, Asset, [numeric(SYSTEM_ASSET_ID)], numeric(storeBId), {});
            expect(found).toEqual([]);
        });
    });

    describe('migrateStoreCustomFieldValues()', () => {
        const noStoreChannelId = 999;

        beforeAll(async () => {
            // The tables of a 4.0 pre-release: the values are columns of the Facet's Channel rows, and the list relation
            // field has a table which references them
            await queryRunner.query(
                `CREATE TABLE ${esc(LEGACY_TABLE)} (
                     ${esc('facetId')} integer NOT NULL,
                     ${esc('channelId')} integer NOT NULL,
                     ${esc('customFieldsStorenote')} varchar(255) NULL,
                     ${esc('customFieldsStorepriority')} integer NULL,
                     PRIMARY KEY (${esc('facetId')}, ${esc('channelId')})
                 )`,
            );
            await queryRunner.query(
                `CREATE TABLE ${esc(LEGACY_ASSETS_TABLE)} (
                     ${esc('facetChannelsChannelFacetId')} integer NOT NULL,
                     ${esc('facetChannelsChannelChannelId')} integer NOT NULL,
                     ${esc('assetId')} integer NOT NULL,
                     PRIMARY KEY (${esc('facetChannelsChannelFacetId')}, ${esc('facetChannelsChannelChannelId')}, ${esc('assetId')}),
                     FOREIGN KEY (${esc('facetChannelsChannelFacetId')}, ${esc('facetChannelsChannelChannelId')})
                         REFERENCES ${esc(LEGACY_TABLE)} (${esc('facetId')}, ${esc('channelId')}) ON DELETE CASCADE
                 )`,
            );
            const facetId = numeric(FACET_ID);
            await queryRunner.query(
                `INSERT INTO ${esc(LEGACY_TABLE)} VALUES
                     (${facetId}, 1, NULL, 5),
                     (${facetId}, ${numeric(storeBId)}, 'from the Channel row', 7),
                     (${facetId}, ${noStoreChannelId}, 'no Store', 1)`,
            );
            await queryRunner.query(
                `INSERT INTO ${esc(LEGACY_ASSETS_TABLE)} VALUES (${facetId}, ${numeric(storeBId)}, 2)`,
            );
        });

        it('copies the values of the Channels which have a Store', async () => {
            const result = await migrateStoreCustomFieldValues(queryRunner);
            expect(result).toEqual({ Facet: { copied: 2, skipped: 1, relationRows: 1 } });
            expect(await facetIn(STORE_B_TOKEN)).toEqual({
                storeNote: 'from the Channel row',
                storePriority: 7,
                storeAssets: [{ id: 'T_2' }],
            });
            expect(await facetIn(E2E_DEFAULT_CHANNEL_TOKEN)).toEqual({
                storeNote: null,
                storePriority: 5,
                storeAssets: [],
            });
        });

        it('keeps the values which the new server wrote when it runs again', async () => {
            adminClient.setChannelToken(STORE_B_TOKEN);
            await adminClient.query(UPDATE_FACET, {
                input: { id: FACET_ID, customFields: { storeNote: 'from v4', storeAssetsIds: [] } },
            });
            const result = await migrateStoreCustomFieldValues(queryRunner);
            expect(result).toEqual({ Facet: { copied: 0, skipped: 1, relationRows: 0 } });
            expect(await facetIn(STORE_B_TOKEN)).toEqual({
                storeNote: 'from v4',
                storePriority: 7,
                storeAssets: [],
            });
        });

        it('removeLegacyStoreCustomFieldValueTables() drops the Channel tables', async () => {
            const result = await removeLegacyStoreCustomFieldValueTables(queryRunner);
            expect(result.droppedTables.sort()).toEqual([LEGACY_TABLE, LEGACY_ASSETS_TABLE].sort());
            expect(await queryRunner.hasTable(LEGACY_TABLE)).toBe(false);
            expect(await queryRunner.hasTable(LEGACY_ASSETS_TABLE)).toBe(false);
            expect(await facetIn(STORE_B_TOKEN)).toEqual(
                expect.objectContaining({ storeNote: 'from v4', storePriority: 7 }),
            );
        });
    });
});
