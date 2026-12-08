import { describe, expectTypeOf, it } from 'vitest';

import { RequestContext } from '../../api/common/request-context';
import { Asset } from '../asset/asset.entity';
import { Collection } from '../collection/collection.entity';
import { CustomCollectionFields, CustomStockLocationFields } from '../custom-entity-fields';
import { StockLocation } from '../stock-location/stock-location.entity';

import { CollectionStore } from './channel-assignment.entities';

// Augmentations apply to the whole type-check program, so a type which no other code constructs is
// augmented, with optional fields.
declare module '../custom-entity-fields' {
    interface CustomCollectionFields {
        channelNote?: string | null;
        channelFeaturedAsset?: Asset | null;
    }
}

declare const ctx: RequestContext;
declare const collection: Collection;
declare const stockLocation: StockLocation;

// #490: Store-scoped custom fields are declared and read like other custom fields: entities loaded
// with a RequestContext have the values of its Store on `customFields`.
describe('Store-scoped custom fields of Collection (#490)', () => {
    it('are part of customFields, like other custom fields', () => {
        expectTypeOf(collection.customFields.channelNote).toEqualTypeOf<string | null | undefined>();
    });

    it('are read for another Store with getChannelCustomFields(ctx)', async () => {
        expectTypeOf(collection.getChannelCustomFields(ctx)).toEqualTypeOf<
            Promise<Partial<CustomCollectionFields> | undefined>
        >();
        const storeFields = await collection.getChannelCustomFields(ctx);
        expectTypeOf(storeFields!.channelNote).toEqualTypeOf<string | null | undefined>();
        expectTypeOf(storeFields!.channelFeaturedAsset).toEqualTypeOf<Asset | null | undefined>();
    });

    it('only accepts the names of relation fields as relations', () => {
        void collection.getChannelCustomFields(ctx, { relations: ['channelFeaturedAsset'] });
        // @ts-expect-error not a relation
        void collection.getChannelCustomFields(ctx, { relations: ['channelNote'] });
        // @ts-expect-error not a custom field
        void collection.getChannelCustomFields(ctx, { relations: ['featuredAsset'] });
    });

    it('are typed on the assignment row', () => {
        expectTypeOf<CollectionStore['customFields']>().toEqualTypeOf<Partial<CustomCollectionFields>>();
    });

    it('are typed per entity on every entity with a Store assignment entity', () => {
        expectTypeOf(stockLocation.getChannelCustomFields(ctx)).toEqualTypeOf<
            Promise<Partial<CustomStockLocationFields> | undefined>
        >();
    });
});
