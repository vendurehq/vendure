import { describe, expect, it } from 'vitest';

import { RequestContext } from '../../../api/common/request-context';
import { Channel } from '../../../entity/channel/channel.entity';
import { Collection } from '../../../entity/collection/collection.entity';
import { Product } from '../../../entity/product/product.entity';
import { registerStoreRecordEntity } from '../../../entity/store-record/store-record-registry';
import { Store } from '../../../entity/store/store.entity';
import { TaxCategory } from '../../../entity/tax-category/tax-category.entity';
// Registers the assignment entities of Product and Collection
import '../../../entity/channel-assignment/channel-assignment.entities';

import { getReadStoreId, getStoreScope } from './store-scope';

class TestStoreRecord {}
class TestStoreRecordSubclass extends TestStoreRecord {}
registerStoreRecordEntity(TestStoreRecord);

function metadata(target: any, relations: Array<{ propertyName: string; to: any; manyToMany?: boolean }>) {
    return {
        target,
        inheritanceTree: [target, Object.getPrototypeOf(target)].filter(t => t !== Function.prototype),
        relations: relations.map(r => ({
            propertyName: r.propertyName,
            isManyToMany: r.manyToMany ?? true,
            inverseEntityMetadata: { target: r.to },
        })),
    } as any;
}

describe('getStoreScope()', () => {
    it('is storeAware for a many-to-many stores relation', () => {
        expect(getStoreScope(metadata(class Brand {}, [{ propertyName: 'stores', to: Store }]))).toBe(
            'storeAware',
        );
    });

    it('is not storeAware for a one-to-many stores relation', () => {
        expect(
            getStoreScope(
                metadata(class Pool {}, [{ propertyName: 'stores', to: Store, manyToMany: false }]),
            ),
        ).toBeUndefined();
    });

    it('is storeAssignment for Product and Collection, whose channels rows are keyed by Store', () => {
        expect(getStoreScope(metadata(Product, [{ propertyName: 'channels', to: Channel }]))).toBe(
            'storeAssignment',
        );
        expect(getStoreScope(metadata(Collection, [{ propertyName: 'channels', to: Channel }]))).toBe(
            'storeAssignment',
        );
    });

    it('is undefined for an entity whose channels rows are keyed by Channel', () => {
        expect(
            getStoreScope(metadata(TaxCategory, [{ propertyName: 'channels', to: Channel }])),
        ).toBeUndefined();
    });

    it('is storeRecord for an entity declared with StoreRecordColumns, and its subclasses', () => {
        expect(getStoreScope(metadata(TestStoreRecord, []))).toBe('storeRecord');
        expect(getStoreScope(metadata(TestStoreRecordSubclass, []))).toBe('storeRecord');
    });
});

describe('getReadStoreId()', () => {
    const ctx = (isGlobal: boolean, apiType: 'admin' | 'shop') =>
        ({ isGlobal, apiType, storeId: 7 }) as unknown as RequestContext;

    it('has no limit in a global admin context', () => {
        expect(getReadStoreId(ctx(true, 'admin'))).toBeUndefined();
    });

    it('is the Store of a global Shop API context', () => {
        expect(getReadStoreId(ctx(true, 'shop'))).toBe(7);
    });

    it('is the Store of a Store context', () => {
        expect(getReadStoreId(ctx(false, 'admin'))).toBe(7);
    });
});
