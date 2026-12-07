import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { InjectableStrategy } from '../../common/types/injectable-strategy';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';

/**
 * @description
 * A ProductVariant whose stock another ProductVariant uses, and how many units of it one unit of
 * that variant uses. Returned by the {@link StockComponentStrategy}.
 *
 * @docsCategory products & stock
 * @since 4.0.0
 */
export interface StockComponent {
    productVariantId: ID;
    /**
     * @description
     * The units of the component which one unit of the variant uses. A positive integer.
     */
    quantity: number;
}

/**
 * @description
 * Defines whose stock a ProductVariant uses. By default a ProductVariant uses its own stock. A
 * strategy can make a variant use the stock of other variants instead, for example a bundle
 * which is made of two other products. Such a variant has no stock of its own: core does not
 * read or change its StockLevels.
 *
 * When a variant has components:
 *
 * - Its saleable stock is the lowest saleable stock of its components, each divided by the
 *   component quantity and rounded down. A component which does not track inventory sets no
 *   limit. If no component tracks inventory, the variant has no limit.
 * - Stock reservations, allocations, sales, cancellations and releases are recorded for the
 *   components, not for the variant. The {@link StockLocationStrategy} is called once for each
 *   component, with a copy of the OrderLine whose `productVariant`, `productVariantId` and
 *   `quantity` are those of the component.
 * - The stock locks lock the StockLevels of the components.
 * - The components use the offer of the OrderLine: a line of a Seller uses the stock of the
 *   components at the locations of that Seller.
 *
 * The components of an OrderLine are fixed when its stock is first allocated. After that, core
 * reads them from the stock movements of the line, and does not call the strategy for the line
 * again. A change to the components of a variant therefore does not change the stock movements
 * of an Order which is already placed.
 *
 * Components are one level deep: the stock of a component is always its own stock, also if the
 * strategy gives components for the component.
 *
 * The result is cached for the duration of a request.
 *
 * :::info
 *
 * This is configured via the `catalogOptions.stockComponentStrategy` property of
 * your VendureConfig.
 *
 * :::
 *
 * :::caution
 *
 * The `inStock` value of the search index is calculated when a variant is indexed. A change to
 * the stock of a component does not reindex the variants which use it. Reindex them, for example
 * on the {@link StockMovementEvent}, if the search results must show them as out of stock.
 *
 * :::
 *
 * @docsCategory products & stock
 * @since 4.0.0
 */
export interface StockComponentStrategy extends InjectableStrategy {
    /**
     * @description
     * Returns the components whose stock the ProductVariant uses. Return the variant itself with
     * quantity 1 to use its own stock. The list must not be empty, and each quantity must be a
     * positive integer. The ProductVariant may come without its relations.
     */
    getStockComponents(
        ctx: RequestContext,
        productVariant: ProductVariant,
    ): StockComponent[] | Promise<StockComponent[]>;
}
