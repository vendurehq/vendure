import { describe, expect, it } from 'vitest';

import { Seller } from '../entity/seller/seller.entity';

import { getSellerReadShape } from './seller-read-scope';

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
        expect(getSellerReadShape(metadata({ columns: ['ownerStoreId', 'ownerSellerId'] })).kind).toBe(
            'owned',
        );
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
        class ProductVariant {}
        class ProductOption {}
        for (const [target, property] of [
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
