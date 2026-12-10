import React from 'react';

/**
 * @description
 * The props passed to the input component of a price list target type.
 *
 * @docsCategory extensions-api
 * @docsPage PriceListTargetInputs
 * @since 4.0.0
 */
export interface PriceListTargetInputProps {
    /**
     * @description
     * The `targetId` of the target: the id of the targeted entity, or the type's own value.
     */
    value: string | undefined;
    /**
     * @description
     * Sets the `targetId` of the target.
     */
    onChange: (value: string | undefined) => void;
}

/**
 * @description
 * An input for the targets of one type on the price list page. A plugin which registers a
 * `BuyerTargetStrategy` with its own target type can register an input for it here. Without one,
 * the price list page shows a text input for the type's `targetId`.
 *
 * @example
 * ```tsx
 * defineDashboardExtension({
 *     priceListTargetInputs: [
 *         {
 *             type: 'loyaltyTier',
 *             label: 'Loyalty tier',
 *             component: ({ value, onChange }) => (
 *                 <LoyaltyTierSelect value={value} onChange={onChange} />
 *             ),
 *         },
 *     ],
 * });
 * ```
 *
 * @docsCategory extensions-api
 * @docsPage PriceListTargetInputs
 * @since 4.0.0
 */
export interface DashboardPriceListTargetInputDefinition {
    /**
     * @description
     * The target type, as the server's `BuyerTargetStrategy` names it.
     */
    type: string;
    /**
     * @description
     * The name of the type in the target type select. Defaults to the type.
     */
    label?: string;
    /**
     * @description
     * The input for the `targetId` of a target of the type.
     */
    component: React.ComponentType<PriceListTargetInputProps>;
}
