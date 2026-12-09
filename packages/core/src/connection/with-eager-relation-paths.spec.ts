import { EntityMetadata } from 'typeorm';
import { describe, expect, it } from 'vitest';

import { withEagerRelationPaths } from './with-eager-relation-paths';

interface FakeRelation {
    propertyPath: string;
    inverseEntityMetadata: FakeEntity;
}

interface FakeEntity {
    eagerRelations: FakeRelation[];
    relations: FakeRelation[];
    findRelationWithPropertyPath(path: string): FakeRelation | undefined;
}

function entity(): FakeEntity {
    return {
        eagerRelations: [],
        relations: [],
        findRelationWithPropertyPath(path) {
            return this.relations.find(relation => relation.propertyPath === path);
        },
    };
}

function relate(from: FakeEntity, propertyPath: string, to: FakeEntity, eager = false) {
    const relation = { propertyPath, inverseEntityMetadata: to };
    from.relations.push(relation);
    if (eager) {
        from.eagerRelations.push(relation);
    }
}

function paths(root: FakeEntity, relationPaths: string[]) {
    return withEagerRelationPaths(root as unknown as EntityMetadata, relationPaths).sort();
}

describe('withEagerRelationPaths()', () => {
    const variant = entity();
    const variantTranslation = entity();
    const price = entity();
    const product = entity();
    const productTranslation = entity();
    const asset = entity();
    const assetTranslation = entity();
    const owner = entity();
    const ownerTranslation = entity();
    relate(variant, 'translations', variantTranslation, true);
    relate(variant, 'productVariantPrices', price, true);
    relate(variant, 'product', product);
    relate(variant, 'featuredAsset', asset);
    relate(variant, 'customFields.owner', owner);
    relate(product, 'translations', productTranslation, true);
    relate(product, 'featuredAsset', asset);
    relate(asset, 'translations', assetTranslation, true);
    relate(owner, 'translations', ownerTranslation, true);

    it('adds the eager relations of the entity', () => {
        expect(paths(variant, [])).toEqual(['productVariantPrices', 'translations']);
    });

    it('adds the eager relations of the target of a path', () => {
        expect(paths(variant, ['featuredAsset'])).toEqual([
            'featuredAsset',
            'featuredAsset.translations',
            'productVariantPrices',
            'translations',
        ]);
    });

    it('adds the eager relations of every entity a path passes through', () => {
        expect(paths(variant, ['product.featuredAsset'])).toEqual([
            'product.featuredAsset',
            'product.featuredAsset.translations',
            'product.translations',
            'productVariantPrices',
            'translations',
        ]);
    });

    it('follows a relation declared on an embedded entity', () => {
        expect(paths(variant, ['customFields.owner'])).toEqual([
            'customFields.owner',
            'customFields.owner.translations',
            'productVariantPrices',
            'translations',
        ]);
    });

    it('adds the eager relations of an eager relation', () => {
        const order = entity();
        relate(order, 'featuredAsset', asset, true);
        expect(paths(order, [])).toEqual(['featuredAsset', 'featuredAsset.translations']);
    });
});
