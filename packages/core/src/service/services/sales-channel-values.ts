import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { UserInputError } from '../../common/error/errors';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { SalesChannel } from '../../entity/sales-channel/sales-channel.entity';
import { isUniqueConstraintViolationError } from '../helpers/utils/db-errors';

/**
 * A SalesChannel's code is unique in its Store, and its token in the installation.
 */
export interface SalesChannelValues {
    storeId?: ID;
    code?: string;
    token?: string;
}

/**
 * Throws `error.sales-channel-code-taken` or `error.sales-channel-token-taken` if another
 * SalesChannel already has the code in the Store or the token. A holder whose value differs only
 * in case (a case-insensitive collation, as on MySQL) counts too, as the unique index would reject
 * it. `exceptId` is the SalesChannel being updated, whose own values don't count.
 */
export async function assertSalesChannelValuesFree(
    ctx: RequestContext,
    connection: TransactionalConnection,
    values: SalesChannelValues,
    exceptId?: ID,
): Promise<void> {
    const repository = connection.getRepository(ctx, SalesChannel);
    const isTaken = (holders: SalesChannel[]) =>
        holders.some(holder => exceptId == null || String(holder.id) !== String(exceptId));
    const { storeId, code, token } = values;
    if (code && storeId != null) {
        const holders = await repository.find({ where: { storeId, code }, select: { id: true } });
        if (isTaken(holders)) {
            throw new UserInputError('error.sales-channel-code-taken', { code });
        }
    }
    if (token) {
        const holders = await repository.find({ where: { token }, select: { id: true } });
        if (isTaken(holders)) {
            throw new UserInputError('error.sales-channel-token-taken', { token });
        }
    }
}

/**
 * Saves through `save`, and turns a violation of the SalesChannel's unique indexes, by a
 * concurrent write which the checks above could not see, into the same error as they give.
 */
export async function saveWithSalesChannelValueErrors<T>(
    values: SalesChannelValues,
    save: () => Promise<T>,
): Promise<T> {
    try {
        return await save();
    } catch (e: unknown) {
        if (!isUniqueConstraintViolationError(e)) {
            throw e;
        }
        const err = e as { message?: string; driverError?: { message?: string } };
        const message = `${err.message ?? ''} ${err.driverError?.message ?? ''}`;
        // Postgres and MySQL name the index, SQLite the columns
        if (/IDX_SALES_CHANNEL_STORE_CODE|sales_channel\.code\b/i.test(message)) {
            throw new UserInputError('error.sales-channel-code-taken', { code: values.code ?? '' });
        }
        throw new UserInputError('error.sales-channel-token-taken', { token: values.token ?? '' });
    }
}
