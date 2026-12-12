import { PaymentMethod, Promotion, ShippingMethod, TransactionalConnection } from '@vendure/core';

/**
 * Adds the v3 Channel row of a Promotion, ShippingMethod or PaymentMethod. Since 4.0 the API's
 * assign mutations for these write nothing, as the owner Store decides where they apply, so the
 * fixture writes the rows which a v3 database has directly.
 */
export async function addV3ChannelRow(
    connection: TransactionalConnection,
    entity: typeof Promotion | typeof ShippingMethod | typeof PaymentMethod,
    entityId: string,
    channelId: string,
) {
    const decode = (id: string) => id.replace(/^T_/, '');
    await connection.rawConnection
        .createQueryBuilder()
        .relation(entity, 'channels')
        .of(decode(entityId))
        .add(decode(channelId));
}
