/* eslint-disable @typescript-eslint/no-non-null-assertion */

import { describe, expectTypeOf, it } from 'vitest';

import { RequestContext } from '../../api/common/request-context';
import { Asset } from '../asset/asset.entity';
import { CustomFacetFields, CustomStockLocationFields } from '../custom-entity-fields';
import { Facet } from '../facet/facet.entity';
import { StockLocation } from '../stock-location/stock-location.entity';

import { FacetStore } from './store-assignment.entities';

// Augmentations apply to the whole type-check program, so a type which no other code constructs is
// augmented, with optional fields.
declare module '../custom-entity-fields' {
    interface CustomFacetFields {
        storeNote?: string | null;
        storeFeaturedAsset?: Asset | null;
    }
}

declare const ctx: RequestContext;
declare const facet: Facet;
declare const stockLocation: StockLocation;

// #490: Store-scoped custom fields are declared and read like other custom fields: entities loaded
// with a RequestContext have the values of its Store on `customFields`.
describe('Store-scoped custom fields of Facet (#490)', () => {
    it('are part of customFields, like other custom fields', () => {
        expectTypeOf(facet.customFields.storeNote).toEqualTypeOf<string | null | undefined>();
    });

    it('are read for another Store with getStoreCustomFields(ctx)', async () => {
        expectTypeOf(facet.getStoreCustomFields(ctx)).toEqualTypeOf<
            Promise<Partial<CustomFacetFields> | undefined>
        >();
        const storeFields = await facet.getStoreCustomFields(ctx);
        expectTypeOf(storeFields!.storeNote).toEqualTypeOf<string | null | undefined>();
        expectTypeOf(storeFields!.storeFeaturedAsset).toEqualTypeOf<Asset | null | undefined>();
    });

    it('only accepts the names of relation fields as relations', () => {
        void facet.getStoreCustomFields(ctx, { relations: ['storeFeaturedAsset'] });
        // @ts-expect-error not a relation
        void facet.getStoreCustomFields(ctx, { relations: ['storeNote'] });
        // @ts-expect-error not a custom field
        void facet.getStoreCustomFields(ctx, { relations: ['featuredAsset'] });
    });

    it('are typed on the assignment row', () => {
        expectTypeOf<FacetStore['customFields']>().toEqualTypeOf<Partial<CustomFacetFields>>();
    });

    it('are typed per entity on every entity with a Store assignment entity', () => {
        expectTypeOf(stockLocation.getStoreCustomFields(ctx)).toEqualTypeOf<
            Promise<Partial<CustomStockLocationFields> | undefined>
        >();
    });
});
