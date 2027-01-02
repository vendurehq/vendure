import { Parent, Query, ResolveField, Resolver } from '@nestjs/graphql';
import { Allow, Permission, Product, VendurePlugin } from '@vendure/core';

export const OVERRIDDEN_PRODUCT_NAME = 'name from the plugin';

/**
 * Overrides the built-in `facets` query of the Shop API (declared by `ShopProductsResolver`,
 * next to `products` and `product`), as described in the "Override built-in resolvers" guide.
 */
@Resolver()
export class ShopFacetsOverrideResolver {
    @Query()
    facets() {
        return { items: [], totalItems: 0 };
    }
}

/**
 * Overrides the built-in `facets` query of the Admin API (declared by `FacetResolver`, next to
 * `facet` and `facetValue`).
 */
@Resolver()
export class AdminFacetsOverrideResolver {
    @Query()
    @Allow(Permission.ReadCatalog, Permission.ReadProduct, Permission.ReadFacet)
    facets() {
        return { items: [], totalItems: 0 };
    }
}

/**
 * Overrides the built-in `Product.name` field resolver (declared by `ProductEntityResolver`, next
 * to `slug`, `variants` and the other `Product` fields) in both APIs.
 */
@Resolver('Product')
export class ProductNameOverrideResolver {
    @ResolveField()
    name(@Parent() product: Product) {
        return OVERRIDDEN_PRODUCT_NAME;
    }
}

const QueryType = class {};
Object.defineProperty(QueryType, 'name', { value: 'Query' });

/**
 * A resolver whose type is given by a class reference. NestJS does not register its undecorated
 * methods, so `products` here overrides nothing and the built-in `products` query must stay.
 */
@Resolver(() => QueryType)
export class ClassReferenceHelperResolver {
    products() {
        return { items: [], totalItems: 0 };
    }
}

@VendurePlugin({
    shopApiExtensions: {
        resolvers: [ShopFacetsOverrideResolver, ProductNameOverrideResolver, ClassReferenceHelperResolver],
    },
    adminApiExtensions: {
        resolvers: [AdminFacetsOverrideResolver, ProductNameOverrideResolver],
    },
})
export class TestResolverOverridePlugin {}
