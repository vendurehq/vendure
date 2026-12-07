import { RequestContext } from '../../api/common/request-context';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';

import { StockComponent, StockComponentStrategy } from './stock-component-strategy';

/**
 * @description
 * Each ProductVariant uses its own stock.
 *
 * @docsCategory products & stock
 * @since 4.0.0
 */
export class DefaultStockComponentStrategy implements StockComponentStrategy {
    getStockComponents(ctx: RequestContext, productVariant: ProductVariant): StockComponent[] {
        return [{ productVariantId: productVariant.id, quantity: 1 }];
    }
}
