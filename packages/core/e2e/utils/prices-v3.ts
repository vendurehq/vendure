import { CurrencyCode } from '@vendure/common/lib/generated-types';
import { DEFAULT_CHANNEL_CODE } from '@vendure/common/lib/shared-constants';
import { PriceList, PriceListEntry } from '@vendure/core';
import { DataSource, IsNull, Table } from 'typeorm';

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
    const esc = (name: string) => rawConnection.driver.escape(name);
    const channels: Array<{ id: string | number; code: string }> = await rawConnection.query(
        `SELECT ${esc('id')} AS ${esc('id')}, ${esc('code')} AS ${esc('code')} FROM ${esc('channel')}`,
    );
    const defaultChannel = channels.find(c => c.code === DEFAULT_CHANNEL_CODE)!;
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
