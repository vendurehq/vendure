import { RequestContext } from '../../api/common/request-context';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';

import { VariantComponent, VariantComponentStrategy } from './variant-component-strategy';

/**
 * @description
 * No ProductVariant has components: each is sold and stocked as itself.
 *
 * @docsCategory products & stock
 * @since 4.0.0
 */
export class DefaultVariantComponentStrategy implements VariantComponentStrategy {
    getComponents(ctx: RequestContext, productVariant: ProductVariant): VariantComponent[] {
        return [{ productVariantId: productVariant.id, quantity: 1 }];
    }
}
