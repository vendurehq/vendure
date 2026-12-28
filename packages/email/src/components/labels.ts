import { useEmailContent } from '../template/email-content';
import { EmailContentSlot } from '../template/email-template';

/*
 * The fixed text inside the shared components, such as "Subtotal". Each one is a content slot, so
 * a template that spreads the slots of the components it uses into its `content` makes the text
 * editable and translatable in the Dashboard. Without the slots, the components use the English
 * defaults.
 */

const slot = (label: string, text: string): EmailContentSlot => ({ label, default: text });

/**
 * @description
 * The content slots of {@link OrderHighlights}. Spread them into a template's `content`.
 *
 * @docsCategory core plugins/Email
 * @docsPage Email components
 * @since 4.0.0
 */
export const orderHighlightsContent = {
    labelOrderNumber: slot('Label: order number', 'Order number'),
    labelDate: slot('Label: date', 'Date'),
    labelTotal: slot('Label: total', 'Total'),
};

/**
 * @description
 * The content slots of {@link OrderSummary}. Spread them into a template's `content`.
 *
 * @docsCategory core plugins/Email
 * @docsPage Email components
 * @since 4.0.0
 */
export const orderSummaryContent = {
    labelQuantity: slot('Label: quantity', 'Qty'),
    labelSubtotal: slot('Label: subtotal', 'Subtotal'),
    labelShipping: slot('Label: shipping', 'Shipping'),
    labelTotal: slot('Label: total', 'Total'),
};

/**
 * @description
 * The content slots of {@link FulfillmentSummary}. Spread them into a template's `content`.
 *
 * @docsCategory core plugins/Email
 * @docsPage Email components
 * @since 4.0.0
 */
export const fulfillmentSummaryContent = {
    labelShippingMethod: slot('Label: shipping method', 'Shipping method'),
    labelTrackingNumber: slot('Label: tracking number', 'Tracking number'),
    labelQuantity: slot('Label: quantity', 'Qty'),
};

/**
 * @description
 * The content slots of {@link EmailButton} with a `fallbackLink`. Spread them into a template's
 * `content`.
 *
 * @docsCategory core plugins/Email
 * @docsPage Email components
 * @since 4.0.0
 */
export const emailButtonContent = {
    labelOpenLink: slot('Label: link under the button', 'Or open this link:'),
};

const defaults: Record<string, string> = Object.fromEntries(
    Object.entries({
        ...orderHighlightsContent,
        ...orderSummaryContent,
        ...fulfillmentSummaryContent,
        ...emailButtonContent,
    }).map(([name, { default: text }]) => [name, text]),
);

/** The text of a component's label: the template's slot when it has one, else the English default. */
export function useEmailLabel(name: string): string {
    const text = useEmailContent()[name];
    return typeof text === 'string' && text !== '' ? text : defaults[name];
}
