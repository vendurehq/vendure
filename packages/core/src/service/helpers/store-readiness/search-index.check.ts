import { COMMAND_EXIT_CODES, defineError } from '@vendure/common/lib/command';

import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Channel } from '../../../entity/channel/channel.entity';
import { SearchPrice } from '../../../plugin/default-search-plugin/entities/search-price.entity';
import { SYNTHETIC_VARIANT_ID } from '../../../plugin/default-search-plugin/indexer/index-item-utils';

import {
    ChannelReadinessInput,
    StoreReadinessFinding,
    StoreReadinessSeverity,
    toFinding,
} from './store-readiness-types';
import { countChannelVariants } from './variant-queries';

export const searchIndexIncomplete = defineError<{ channel: Channel; indexed: number; variants: number }>({
    code: 'store.search.index-incomplete',
    exit: COMMAND_EXIT_CODES.failed,
    message: ({ channel, indexed, variants }) =>
        `The search index of channel "${channel.code}" holds ${indexed} of its ${variants} product variant(s), ` +
        'so customers cannot find the rest. Rebuild the search index.',
});

/**
 * The search index has a price row for every variant of the Store, in one of its Markets at least. The check
 * reads the DefaultSearchPlugin's index. With another search plugin it finds nothing to compare and
 * reports nothing, so a store is never flagged by mistake.
 */
export async function checkSearchIndex(
    { ctx, channel }: ChannelReadinessInput,
    connection: TransactionalConnection,
): Promise<StoreReadinessFinding[]> {
    if (!connection.rawConnection.hasMetadata(SearchPrice)) {
        return [];
    }
    const variants = await countChannelVariants(ctx, connection, channel.id);
    // TODO(v4-channels P7-7): checked per Store, not per Market; a Market without rows and stale rows are not reported.
    // TODO(v4-channels P11-2): a Store has the id of its Channel while Channel exists.
    const row = await connection
        .getRepository(ctx, SearchPrice)
        .createQueryBuilder('price')
        .select('COUNT(DISTINCT price.productVariantId)', 'indexed')
        .where('price.storeId = :storeId', { storeId: channel.id })
        .andWhere('price.productVariantId != :synthetic', { synthetic: SYNTHETIC_VARIANT_ID })
        .getRawOne<{ indexed: number | string }>();
    const indexed = Number(row?.indexed ?? 0);
    if (indexed >= variants) {
        return [];
    }
    return [
        toFinding(
            searchIndexIncomplete,
            StoreReadinessSeverity.WARNING,
            { channel, indexed, variants },
            { channelId: channel.id, dashboardUrl: '/products' },
        ),
    ];
}
