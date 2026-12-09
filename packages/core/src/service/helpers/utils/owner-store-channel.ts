import { ID } from '@vendure/common/lib/shared-types';

import { ChannelAware } from '../../../common/types/common-types';
import { idsAreEqual } from '../../../common/utils';
import { Channel } from '../../../entity/channel/channel.entity';

/**
 * @description
 * Adds the Channel of the owner Store to a new entity's Channels, so that an entity created for
 * another Store, for example by a global admin, can be read and edited in that Store. Call it after
 * `ChannelService.assignToCurrentChannel()`. Does nothing for a global owner.
 *
 * @internal
 */
export function assignToOwnerStoreChannel(entity: ChannelAware, ownerStoreId: ID | null) {
    if (ownerStoreId == null) {
        return;
    }
    // TODO(v4-channels P1-2): a Store-owned row is listed in its own Store with no assignment row; the Store's Channel has the Store's id while Channel exists.
    if (!entity.channels.some(channel => idsAreEqual(channel.id, ownerStoreId))) {
        entity.channels.push({ id: ownerStoreId } as Channel);
    }
}
