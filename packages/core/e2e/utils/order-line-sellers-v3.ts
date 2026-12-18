import { QueryRunner } from 'typeorm';

import { clearOrderScopes } from './order-stores-migration-suite';

/** Adds the v3 `order_line.sellerChannelId` column, of the type of `order_line.sellerId` */
export async function addLegacySellerChannelColumn(queryRunner: QueryRunner) {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    const sellerIdColumn = (await queryRunner.getTable('order_line'))?.findColumnByName('sellerId');
    if (!sellerIdColumn) {
        throw new Error('order_line.sellerId not found');
    }
    const columnType = sellerIdColumn.length
        ? `${sellerIdColumn.type}(${sellerIdColumn.length})`
        : sellerIdColumn.type;
    await queryRunner.query(
        `ALTER TABLE ${esc('order_line')} ADD ${esc('sellerChannelId')} ${columnType} NULL`,
    );
}

/**
 * Puts the Orders back in the shape v3 left them in: each line records its seller's Channel in
 * `order_line.sellerChannelId`, nothing records a Seller, and no Order has a Store.
 */
export async function rewindOrderLineSellersToV3(queryRunner: QueryRunner) {
    const esc = (name: string) => queryRunner.connection.driver.escape(name);
    await addLegacySellerChannelColumn(queryRunner);
    const sellerChannels: Array<{ id: unknown; sellerId: unknown }> = await queryRunner.query(
        `SELECT ${esc('id')}, ${esc('sellerId')} FROM ${esc('channel')} WHERE ${esc('code')} <> '__default_channel__'`,
    );
    const lines: Array<{ id: unknown; sellerId: unknown }> = await queryRunner.query(
        `SELECT ${esc('id')}, ${esc('sellerId')} FROM ${esc('order_line')} WHERE ${esc('sellerId')} IS NOT NULL`,
    );
    for (const line of lines) {
        const channel = sellerChannels.find(c => String(c.sellerId) === String(line.sellerId));
        await queryRunner.query(
            `UPDATE ${esc('order_line')} SET ${esc('sellerChannelId')} = ${String(channel?.id)}
             WHERE ${esc('id')} = ${String(line.id)}`,
        );
    }
    await queryRunner.query(`UPDATE ${esc('order_line')} SET ${esc('sellerId')} = NULL`);
    await queryRunner.query(`UPDATE ${esc('order')} SET ${esc('sellerId')} = NULL`);
    await clearOrderScopes(queryRunner);
}
