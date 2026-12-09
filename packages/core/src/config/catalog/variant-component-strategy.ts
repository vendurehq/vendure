import { ID } from '@vendure/common/lib/shared-types';

import { RequestContext } from '../../api/common/request-context';
import { InjectableStrategy } from '../../common/types/injectable-strategy';
import { ProductVariant } from '../../entity/product-variant/product-variant.entity';

/**
 * @description
 * A ProductVariant which is a part of another ProductVariant, and how many units of it one unit
 * of that variant contains. Returned by the {@link VariantComponentStrategy}.
 *
 * @docsCategory products & stock
 * @since 4.0.0
 */
export interface VariantComponent {
    productVariantId: ID;
    /**
     * @description
     * The units of the component which one unit of the variant contains. A positive integer.
     */
    quantity: number;
}

/**
 * @description
 * Defines the components of a ProductVariant. By default a ProductVariant has no components: it
 * is sold and stocked as itself. A strategy can make a variant a kit (a bundle) of other
 * variants, for example a camera kit which contains one camera and two batteries. A kit has no
 * stock of its own.
 *
 * When a kit is added to an Order, Vendure adds an {@link OrderLineGroup} for the kit and one
 * OrderLine for each component. The component lines are ordinary OrderLines of the component
 * variants: they are allocated, fulfilled, cancelled and refunded on their own. The price of the
 * kit is spread over the component lines in proportion to the prices of the components, and each
 * component line is taxed with the TaxCategory of its component.
 *
 * The saleable stock of a kit is the lowest saleable stock of its components, each divided by the
 * component quantity and rounded down. A component which does not track inventory sets no limit.
 *
 * The components of an OrderLineGroup are fixed when the group is created. A later change of the
 * components of the kit does not change the Orders which contain it.
 *
 * Components are one level deep: a component must not have components itself, and a variant must
 * not be a component of itself.
 *
 * The result is cached for the duration of a request.
 *
 * :::info
 *
 * This is configured via the `catalogOptions.variantComponentStrategy` property of
 * your VendureConfig.
 *
 * :::
 *
 * @docsCategory products & stock
 * @since 4.0.0
 */
export interface VariantComponentStrategy extends InjectableStrategy {
    /**
     * @description
     * Returns the components of the ProductVariant. Return the variant itself with quantity 1 for
     * a variant which is not a kit. The list must not be empty, and each quantity must be a
     * positive integer. The ProductVariant may come without its relations.
     */
    getComponents(
        ctx: RequestContext,
        productVariant: ProductVariant,
    ): VariantComponent[] | Promise<VariantComponent[]>;

    /**
     * @description
     * Returns the ids of the kits which contain any of the given ProductVariants. Vendure calls it
     * when the stock of a ProductVariant changes, to update the stock status of the kits in the
     * search index. Without it, the search index is not updated for the kits.
     */
    getVariantsUsingComponents?(ctx: RequestContext, componentVariantIds: ID[]): ID[] | Promise<ID[]>;
}
