import { Type } from '@vendure/common/lib/shared-types';
import { TransactionalConnection, VendureEntity } from '@vendure/core';
import { TestServer } from '@vendure/testing';

/**
 * The ids, as the Admin API gives them, of the Channels whose rows an entity with a `channels`
 * relation has. For a Facet, FacetValue, Asset or option group these rows hold its Store-scoped
 * custom field values; reads ignore them, as the owner decides where the entity is read.
 */
export async function channelIdsOfEntity(
    server: TestServer,
    entityType: Type<VendureEntity & { channels: Array<{ id: unknown }> }>,
    id: string,
): Promise<string[]> {
    const entity = await server.app
        .get(TransactionalConnection)
        .rawConnection.getRepository(entityType)
        .findOneOrFail({
            where: { id: Number(id.replace('T_', '')) },
            relations: { channels: true },
        });
    return entity.channels.map(channel => `T_${String(channel.id)}`);
}
