import { CurrencyCode } from '@vendure/common/lib/generated-types';
import { PriceList, PriceListEntry } from '@vendure/core';
import { V3_DEFAULT_CHANNEL_CODE } from '@vendure/core/dist/migration-utils/v3-channels';
import { DataSource, IsNull, Table } from 'typeorm';

import { V3ChannelEntity } from '../fixtures/v3-channels/v3-channel-tables';

export interface V3PriceRow {
    createdAt: Date;
    updatedAt: Date;
    price: number;
    channelId: string;
    currencyCode: CurrencyCode;
    variantId: string;
    customFieldsNote: string | null;
}

/**
 * Rewinds the prices to v3: a `product_variant_price` row for each price of each Channel, and no
 * PriceList entries or global default lists. Returns the rows and the number of deleted global lists.
 */
export async function moveEntriesToV3Table(
    rawConnection: DataSource,
): Promise<{ rows: V3PriceRow[]; globalLists: number }> {
    const queryRunner = rawConnection.createQueryRunner();
    try {
        const dateType = rawConnection.options.type === 'postgres' ? 'timestamp' : 'datetime';
        await queryRunner.createTable(
            new Table({
                name: 'product_variant_price',
                columns: [
                    {
                        name: 'id',
                        type: 'integer',
                        isPrimary: true,
                        isGenerated: true,
                        generationStrategy: 'increment',
                    },
                    { name: 'createdAt', type: dateType },
                    { name: 'updatedAt', type: dateType },
                    { name: 'price', type: 'integer' },
                    { name: 'channelId', type: 'integer', isNullable: true },
                    { name: 'currencyCode', type: 'varchar' },
                    { name: 'variantId', type: 'integer', isNullable: true },
                    { name: 'customFieldsNote', type: 'varchar', length: '255', isNullable: true },
                ],
            }),
        );
    } finally {
        await queryRunner.release();
    }
    const defaultChannel = await rawConnection
        .getRepository(V3ChannelEntity)
        .findOneByOrFail({ code: V3_DEFAULT_CHANNEL_CODE });
    const entries = await rawConnection.getRepository(PriceListEntry).find({
        where: { minQuantity: 1, priceList: { ownerSellerId: IsNull() } },
        relations: { priceList: true },
    });
    const rows: V3PriceRow[] = [];
    for (const entry of entries) {
        const list = entry.priceList;
        const channelId =
            list.ownerStoreId == null && list.code.startsWith('default-')
                ? defaultChannel.id
                : list.isBase
                  ? list.ownerStoreId
                  : undefined;
        if (channelId != null) {
            rows.push({
                createdAt: entry.createdAt,
                updatedAt: entry.updatedAt,
                price: entry.price as number,
                channelId: String(channelId),
                currencyCode: list.currencyCode,
                variantId: String(entry.productVariantId),
                customFieldsNote: `v3 ${String(entry.productVariantId)}`,
            });
        }
    }
    await insertV3Rows(rawConnection, rows);
    await rawConnection.getRepository(PriceListEntry).delete({ minQuantity: 1 });
    const { affected } = await rawConnection
        .getRepository(PriceList)
        .delete({ ownerStoreId: IsNull(), ownerSellerId: IsNull(), isBase: false });
    return { rows, globalLists: affected ?? 0 };
}

export async function insertV3Rows(rawConnection: DataSource, rows: V3PriceRow[]) {
    await rawConnection
        .createQueryBuilder()
        .insert()
        .into('product_variant_price', Object.keys(rows[0]))
        .values(rows)
        .execute();
}
