import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../../api/common/request-context';
import { UserInputError } from '../../../common/error/errors';
import { idsAreEqual } from '../../../common/utils';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Channel } from '../../../entity/channel/channel.entity';
import { SalesChannel } from '../../../entity/sales-channel/sales-channel.entity';
import { Store } from '../../../entity/store/store.entity';

import { isUniqueConstraintViolationError } from './db-errors';

/**
 * A SalesChannel's code is unique in its Store, and its token in the installation. A Channel's
 * code and token are those of its Store's default SalesChannel, so the ChannelService checks a
 * Channel's new values with these rules too.
 */
export interface SalesChannelValues {
    storeId?: ID;
    code?: string;
    token?: string;
}

/**
 * Throws `error.sales-channel-code-taken` or `error.sales-channel-token-taken` if a SalesChannel
 * already has the code in the Store or the token. A holder whose value differs only in case (a
 * case-insensitive collation, as on MySQL) counts too, as the unique index would reject it.
 *
 * `exceptStoreDefaults` skips the holders which are a Store's default SalesChannel: the mirror
 * writes their values from their Channel, whose own uniqueness the Channel's indexes keep.
 * Without it, the tokens of Channels count too, as a Channel written by an older server may not
 * have its SalesChannel yet.
 */
export async function assertSalesChannelValuesFree(
    connection: TransactionalConnection,
    ctx: RequestContext,
    values: SalesChannelValues,
    options: { exceptStoreDefaults?: boolean } = {},
): Promise<void> {
    const repository = connection.getRepository(ctx, SalesChannel);
    const isTaken = async (holders: SalesChannel[]) => {
        for (const holder of holders) {
            if (!options.exceptStoreDefaults || !(await isStoreDefault(connection, ctx, holder))) {
                return true;
            }
        }
        return false;
    };
    const { storeId, code, token } = values;
    if (code && storeId != null) {
        const holders = await repository.find({
            where: { storeId, code },
            select: { id: true, storeId: true },
        });
        if (await isTaken(holders)) {
            throw new UserInputError('error.sales-channel-code-taken', { code });
        }
    }
    if (token) {
        const holders = await repository.find({ where: { token }, select: { id: true, storeId: true } });
        const channelHolders = options.exceptStoreDefaults
            ? []
            : await connection.getRepository(ctx, Channel).find({ where: { token }, select: { id: true } });
        if (channelHolders.length || (await isTaken(holders))) {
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

async function isStoreDefault(
    connection: TransactionalConnection,
    ctx: RequestContext,
    salesChannel: SalesChannel,
): Promise<boolean> {
    const store = await connection.getRepository(ctx, Store).findOne({
        where: { id: salesChannel.storeId },
        select: { id: true, defaultSalesChannelId: true },
    });
    return idsAreEqual(salesChannel.id, store?.defaultSalesChannelId);
}
