import { QueryRunner } from 'typeorm';

/**
 * Rebuilds the v3 `product_channels_channel` and `collection_channels_channel` tables from the v4
 * `product_store` and `collection_store` rows, and deletes the v4 rows: the shape of a database
 * after the generated v4 statements have run, and before `migrateCatalogAssignmentsToStores()`.
 */
export async function rewindCatalogAssignmentsToV3Tables(queryRunner: QueryRunner): Promise<void> {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    await queryRunner.query(
        `CREATE TABLE ${esc('product_channels_channel')} AS
         SELECT ${esc('productId')}, ${esc('storeId')} AS ${esc('channelId')}, ${esc('enabled')}
         FROM ${esc('product_store')}`,
    );
    await queryRunner.query(
        `CREATE TABLE ${esc('collection_channels_channel')} AS
         SELECT ${esc('collectionId')}, ${esc('storeId')} AS ${esc('channelId')}
         FROM ${esc('collection_store')}`,
    );
    await queryRunner.query(`DELETE FROM ${esc('product_store')}`);
    await queryRunner.query(`DELETE FROM ${esc('collection_store')}`);
}

/**
 * Copies the rows of the v3 tables back to the v4 tables as they were, and drops the v3 tables.
 * It does not use `migrateCatalogAssignmentsToStores()`, which leaves out the rows of an `ALL_EXCEPT`
 * Store which lists the entity without one.
 */
export async function restoreCatalogAssignmentsFromV3Tables(queryRunner: QueryRunner): Promise<void> {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    if (await queryRunner.hasTable('product_channels_channel')) {
        await queryRunner.query(
            `INSERT INTO ${esc('product_store')} (${esc('productId')}, ${esc('storeId')}, ${esc('enabled')})
             SELECT ${esc('productId')}, ${esc('channelId')}, ${esc('enabled')} FROM ${esc('product_channels_channel')}`,
        );
    }
    if (await queryRunner.hasTable('collection_channels_channel')) {
        await queryRunner.query(
            `INSERT INTO ${esc('collection_store')} (${esc('collectionId')}, ${esc('storeId')})
             SELECT ${esc('collectionId')}, ${esc('channelId')} FROM ${esc('collection_channels_channel')}`,
        );
    }
    await dropV3CatalogAssignmentTables(queryRunner);
}

export async function dropV3CatalogAssignmentTables(queryRunner: QueryRunner): Promise<void> {
    for (const table of ['product_channels_channel', 'collection_channels_channel']) {
        if (await queryRunner.hasTable(table)) {
            await queryRunner.dropTable(table);
        }
    }
}

/** The v3 Channel tables which the Store tables of Store-scoped custom field values replace. */
const v3ValueTables = [
    { table: 'facet', legacy: 'facet_channels_channel', store: 'facet_store', id: 'facetId' },
    {
        table: 'facet_value',
        legacy: 'facet_value_channels_channel',
        store: 'facet_value_store',
        id: 'facetValueId',
    },
    { table: 'asset', legacy: 'asset_channels_channel', store: 'asset_store', id: 'assetId' },
    {
        table: 'product_option_group',
        legacy: 'product_option_group_channels_channel',
        store: 'product_option_group_store',
        id: 'productOptionGroupId',
    },
    {
        table: 'product_option',
        legacy: 'product_option_channels_channel',
        store: 'product_option_store',
        id: 'productOptionId',
    },
];

/**
 * Builds the v3 Channel tables of Facets, FacetValues, Assets, ProductOptionGroups and
 * ProductOptions, which v4 has no entity for, and deletes the rows of their v4 Store tables. A v3
 * server assigned each of them to the default Channel and to the Channel it was created in, the
 * Channel of its owner Store, assigning a Product, variant or Collection to a Channel assigned its
 * Assets and options, and the assign mutations added the others, which v4 writes as Store rows. No
 * custom field column is copied.
 */
export async function rewindStoreValueTablesToV3(queryRunner: QueryRunner): Promise<void> {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const [{ id: defaultChannelId }]: Array<{ id: number }> = await queryRunner.query(
        `SELECT ${esc('id')} FROM ${esc('channel')} WHERE ${esc('code')} = '__default_channel__'`,
    );
    // Assigning a Product, variant or Collection to a Channel also assigned its Assets, and those of
    // a Product or variant its option groups and options
    const shopListing = (variantId: string) =>
        `${esc('listing')} li ON li.${esc('productVariantId')} = ${variantId} AND li.${esc('sellerId')} IS NULL`;
    const productGroups = `SELECT pg.${esc('productOptionGroupId')} AS ${esc('groupId')}, ps.${esc('storeId')} AS ${esc('storeId')}
        FROM ${esc('product_option_groups_product_option_group')} pg
        INNER JOIN ${esc('product_store')} ps ON ps.${esc('productId')} = pg.${esc('productId')}`;
    const variantOptions = `SELECT vo.${esc('productOptionId')} AS ${esc('optionId')}, li.${esc('storeId')} AS ${esc('storeId')}
        FROM ${esc('product_variant_options_product_option')} vo
        INNER JOIN ${shopListing(`vo.${esc('productVariantId')}`)}`;
    const listedIn: Record<string, string[]> = {
        asset: [
            `SELECT pa.${esc('assetId')}, ps.${esc('storeId')} FROM ${esc('product_asset')} pa
             INNER JOIN ${esc('product_store')} ps ON ps.${esc('productId')} = pa.${esc('productId')}`,
            `SELECT va.${esc('assetId')}, li.${esc('storeId')} FROM ${esc('product_variant_asset')} va
             INNER JOIN ${shopListing(`va.${esc('productVariantId')}`)}`,
            `SELECT ca.${esc('assetId')}, cs.${esc('storeId')} FROM ${esc('collection_asset')} ca
             INNER JOIN ${esc('collection_store')} cs ON cs.${esc('collectionId')} = ca.${esc('collectionId')}`,
        ],
        product_option_group: [
            productGroups,
            `SELECT o.${esc('groupId')}, vo.${esc('storeId')} FROM (${variantOptions}) vo
             INNER JOIN ${esc('product_option')} o ON o.${esc('id')} = vo.${esc('optionId')}`,
        ],
        product_option: [
            `SELECT o.${esc('id')}, pg.${esc('storeId')} FROM (${productGroups}) pg
             INNER JOIN ${esc('product_option')} o ON o.${esc('groupId')} = pg.${esc('groupId')}`,
            variantOptions,
        ],
    };
    for (const t of v3ValueTables) {
        // An option is owned through its group
        const owners =
            t.table === 'product_option'
                ? `SELECT o.${esc('id')}, g.${esc('ownerStoreId')} FROM ${esc('product_option')} o
                   INNER JOIN ${esc('product_option_group')} g ON g.${esc('id')} = o.${esc('groupId')}
                   WHERE g.${esc('ownerStoreId')} IS NOT NULL`
                : `SELECT ${esc('id')}, ${esc('ownerStoreId')} FROM ${esc(t.table)}
                   WHERE ${esc('ownerStoreId')} IS NOT NULL`;
        const listed = (listedIn[t.table] ?? []).map(select => ` UNION SELECT * FROM (${select}) l`).join('');
        // Typed columns: on MySQL, CREATE TABLE ... AS gives the UNION's literal a type which reads
        // back as a string
        await queryRunner.query(
            `CREATE TABLE ${esc(t.legacy)} (${esc(t.id)} integer NOT NULL, ${esc('channelId')} integer NOT NULL)`,
        );
        await queryRunner.query(
            `INSERT INTO ${esc(t.legacy)} (${esc(t.id)}, ${esc('channelId')})
             SELECT u.${esc('entityId')}, u.${esc('channelId')} FROM (
                 SELECT ${esc('id')} AS ${esc('entityId')}, ${defaultChannelId} AS ${esc('channelId')} FROM ${esc(t.table)}
                 UNION SELECT * FROM (${owners}) o
                 UNION SELECT ${esc(t.id)}, ${esc('storeId')} FROM ${esc(t.store)}${listed}
             ) u`,
        );
        await queryRunner.query(`DELETE FROM ${esc(t.store)}`);
    }
}
