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

    it('reads a child, such as a ProductVariant, by the Seller owner of its parent', () => {
        const shape = getSellerReadShape(
            metadata({
                columns: ['productId'],
                manyToOne: [
                    { propertyName: 'product', isNullable: false, inverseColumns: ['ownerSellerId'] },
                ],
            }),
        );
        expect(shape.kind).toBe('ownedVia');
        expect(shape.kind === 'ownedVia' && shape.foreignKey).toBe('productId');
    });

    it('reads nothing of an entity with no rows of a Seller', () => {
        expect(getSellerReadShape(metadata({ columns: ['storeId'] })).kind).toBe('none');
        // A nullable parent does not make an entity the child of its owner
        expect(
            getSellerReadShape(
                metadata({
                    columns: ['featuredAssetId'],
                    manyToOne: [
                        {
                            propertyName: 'featuredAsset',
                            isNullable: true,
                            inverseColumns: ['ownerSellerId'],
                        },
                    ],
                }),
            ).kind,
        ).toBe('none');
    });
});
