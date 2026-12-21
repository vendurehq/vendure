import { describe, expect, it } from 'vitest';

import { OwnedVia } from '../entity/owner/owned-via.decorator';
import { ProductOption } from '../entity/product-option/product-option.entity';
import { ProductVariant } from '../entity/product-variant/product-variant.entity';
import { Seller } from '../entity/seller/seller.entity';

import { getSellerReadShape, sellerReadsGlobalRows } from './seller-read-scope';

/** A stand-in for the TypeORM metadata which getSellerReadShape() reads. */
function metadata(options: {
    columns?: string[];
    target?: any;
    manyToOne?: Array<{ propertyName: string; isNullable: boolean; inverseColumns: string[] }>;
}): any {
    const columns = options.columns ?? [];
    const target = options.target ?? class {};
    return {
        target,
        inheritanceTree: [target],
        findColumnsWithPropertyPath: (path: string) => (columns.includes(path) ? [{}] : []),
        manyToOneRelations: (options.manyToOne ?? []).map(relation => ({
            propertyName: relation.propertyName,
            isNullable: relation.isNullable,
            inverseEntityMetadata: {
                findColumnsWithPropertyPath: (path: string) =>
                    relation.inverseColumns.includes(path) ? [{}] : [],
            },
        })),
    };
}

describe('getSellerReadShape()', () => {
    it('reads the Seller itself by its id', () => {
        expect(getSellerReadShape(metadata({ target: Seller })).kind).toBe('seller');
    });

    it('reads an Owned entity by its Seller owner', () => {
        expect(getSellerReadShape(metadata({ columns: ['ownerStoreId', 'ownerSellerId'] }))).toEqual({
            kind: 'owned',
            includesGlobal: false,
        });
    });

    it('reads the global Facets and FacetValues too', () => {
        class Facet {}
        class FacetValue {}
        for (const target of [Facet, FacetValue]) {
            expect(
                getSellerReadShape(metadata({ target, columns: ['ownerStoreId', 'ownerSellerId'] })),
            ).toEqual({ kind: 'owned', includesGlobal: true });
        }
    });

    it('reads a record of a Seller by its sellerId, narrowed by a storeId', () => {
        expect(getSellerReadShape(metadata({ columns: ['sellerId', 'storeId'] }))).toEqual({
            kind: 'sellerRecord',
            hasStoreId: true,
        });
        expect(getSellerReadShape(metadata({ columns: ['sellerId'] }))).toEqual({
            kind: 'sellerRecord',
            hasStoreId: false,
        });
    });

    it('reads a ProductVariant or a ProductOption by the Seller owner of its nullable parent', () => {
        class ProductVariantSubclass extends ProductVariant {}
        for (const [target, property] of [
            [ProductVariantSubclass, 'product'],
            [ProductVariant, 'product'],
            [ProductOption, 'group'],
        ] as const) {
            const shape = getSellerReadShape(
                metadata({
                    target,
                    columns: [`${property}Id`],
                    manyToOne: [
                        { propertyName: property, isNullable: true, inverseColumns: ['ownerSellerId'] },
                    ],
                }),
            );
            expect(shape.kind).toBe('ownedVia');
            expect(shape.kind === 'ownedVia' && shape.foreignKey).toBe(`${property}Id`);
        }
    });

    it('reads a plugin entity declared with OwnedVia by the Seller owner of its parent', () => {
        class Brand {}
        @OwnedVia(() => Brand, 'brand')
        class BrandLogo {}
        const shape = getSellerReadShape(
            metadata({
                target: BrandLogo,
                columns: ['brandId'],
                manyToOne: [{ propertyName: 'brand', isNullable: false, inverseColumns: ['ownerSellerId'] }],
            }),
        );
        expect(shape.kind === 'ownedVia' && shape.foreignKey).toBe('brandId');
    });

    it('reads nothing of an entity with no rows of a Seller', () => {
        expect(getSellerReadShape(metadata({ columns: ['storeId'] })).kind).toBe('none');
        // A relation to an Owned entity, even a non-nullable one, does not make a row the owner's
        expect(
            getSellerReadShape(
                metadata({
                    columns: ['featuredAssetId'],
                    manyToOne: [
                        {
                            propertyName: 'featuredAsset',
                            isNullable: false,
                            inverseColumns: ['ownerSellerId'],
                        },
                    ],
                }),
            ).kind,
        ).toBe('none');
    });
});

describe('sellerReadsGlobalRows()', () => {
    it('is true for a Facet or a FacetValue, also of a subclass', () => {
        class Facet {}
        class FacetValue {}
        class CustomFacetValue extends FacetValue {}
        class Product {}
        const entities = [new Facet(), new FacetValue(), new CustomFacetValue(), new Product(), {}];
        expect(entities.map(sellerReadsGlobalRows)).toEqual([true, true, true, false, false]);
    });
});
