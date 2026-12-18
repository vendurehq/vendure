import { Money } from '@/vdb/components/data-display/money.js';
import { Checkbox } from '@/vdb/components/ui/checkbox.js';
import { Field, FieldLabel } from '@/vdb/components/ui/field.js';
import { Textarea } from '@/vdb/components/ui/textarea.js';
import { Trans } from '@lingui/react/macro';
import { ResultOf, VariablesOf } from 'gql.tada';

import { modifyOrderDocument, orderDetailDocument } from '../orders.graphql.js';
import {
    findSelectedShippingOption,
    getShippingLineLabel,
    getShippingSelections,
    ShippingOptionInfo,
} from '../utils/order-utils.js';

type OrderFragment = NonNullable<ResultOf<typeof orderDetailDocument>['order']>;
type ModifyOrderInput = VariablesOf<typeof modifyOrderDocument>['input'];

type OrderLine = OrderFragment['lines'][number];

interface OrderModificationSummaryProps {
    originalOrder: OrderFragment;
    modifyOrderInput: ModifyOrderInput;
    addedVariants: Map<string, any>; // For displaying added line info
    eligibleShippingMethods: Array<{
        id: string;
        name: string;
        options?: Array<Pick<ShippingOptionInfo, 'code' | 'name'>>;
    }>;
    onNoteChange?: (note: string) => void;
    onRecalculateShippingChange?: (recalculate: boolean) => void;
    onRecalculateTaxChange?: (recalculate: boolean) => void;
}

interface LineAdjustment {
    orderLineId: string;
    name: string;
    oldQuantity: number;
    newQuantity: number;
    oldCustomFields: Record<string, any>;
    newCustomFields: Record<string, any>;
}

export function OrderModificationSummary({
    originalOrder,
    modifyOrderInput,
    addedVariants,
    eligibleShippingMethods,
    onNoteChange,
    onRecalculateShippingChange,
    onRecalculateTaxChange,
}: Readonly<OrderModificationSummaryProps>) {
    // A placed order keeps the tax that was paid unless the modification recalculates it, so the
    // option applies to every order that has tax lines.
    const hasTax = originalOrder.taxSummary.length > 0;
    // Map by line id for quick lookup
    const originalLineMap = new Map(originalOrder.lines.map(line => [line.id, line]));

    // Adjusted lines: in both, but quantity changed
    const adjustedLines = (modifyOrderInput.adjustOrderLines ?? [])
        .map((adj: NonNullable<ModifyOrderInput['adjustOrderLines']>[number] & { customFields?: any }) => {
            const orig = originalLineMap.get(adj.orderLineId);
            if (
                orig &&
                (adj.quantity !== orig.quantity ||
                    JSON.stringify(adj.customFields) !== JSON.stringify((orig as any).customFields)) &&
                adj.quantity > 0
            ) {
                return {
                    orderLineId: adj.orderLineId,
                    name: orig.productVariant.name,
                    oldQuantity: orig.quantity,
                    newQuantity: adj.quantity,
                    oldCustomFields: (orig as any).customFields,
                    newCustomFields: adj.customFields,
                };
            }
            return null;
        })
        .filter(Boolean) as LineAdjustment[];

    // Kits with a new quantity. A quantity of 0 removes the kit.
    const adjustedKits = (modifyOrderInput.adjustOrderLineGroups ?? [])
        .map(adj => {
            const orig = originalOrder.lineGroups.find(group => group.id === adj.orderLineGroupId);
            return orig
                ? { id: orig.id, name: orig.name, oldQuantity: orig.quantity, newQuantity: adj.quantity }
                : null;
        })
        .filter(kit => kit != null);

    // Added lines: from addItems
    const addedLines = (modifyOrderInput.addItems ?? [])
        .map(item => {
            const variantInfo = addedVariants.get(item.productVariantId);
            return variantInfo
                ? {
                      id: `added-${item.productVariantId}`,
                      name: variantInfo.productVariantName,
                      quantity: item.quantity,
                  }
                : null;
        })
        .filter(Boolean) as Array<{ id: string; name: string; quantity: number }>;

    // Removed lines: quantity set to 0 in adjustOrderLines
    const removedLines = (modifyOrderInput.adjustOrderLines ?? [])
        .map(adj => {
            const orig = originalLineMap.get(adj.orderLineId);
            if (orig && adj.quantity === 0) {
                return orig;
            }
            return null;
        })
        .filter(Boolean) as OrderLine[];

    // Coupon code changes
    const originalCoupons = new Set(originalOrder.couponCodes ?? []);
    const modifiedCoupons = new Set(modifyOrderInput.couponCodes ?? []);
    const addedCouponCodes = Array.from(modifiedCoupons).filter(code => !originalCoupons.has(code));
    const removedCouponCodes = Array.from(originalCoupons).filter(code => !modifiedCoupons.has(code));

    // Shipping method change detection
    const originalShippingLine = originalOrder.shippingLines?.[0];
    const modifiedShipping = getShippingSelections(modifyOrderInput)?.[0];
    let shippingMethodChanged = false;
    let newShippingMethodName = '';
    if (modifiedShipping) {
        const method = eligibleShippingMethods.find(m => m.id === modifiedShipping.shippingMethodId);
        const option = findSelectedShippingOption(method?.options, modifiedShipping.shippingOptionCode);
        if (
            modifiedShipping.shippingMethodId !== originalShippingLine?.shippingMethod?.id ||
            (option?.code ?? null) !== (originalShippingLine?.shippingOptionCode ?? null)
        ) {
            shippingMethodChanged = true;
            newShippingMethodName = getShippingLineLabel({
                shippingMethod: { name: method?.name || modifiedShipping.shippingMethodId },
                shippingOptionName: option?.name,
            });
        }
    }

    // Added surcharges
    const addedSurcharges = modifyOrderInput.surcharges ?? [];

    const hasNoModifications =
        adjustedLines.length === 0 &&
        adjustedKits.length === 0 &&
        addedLines.length === 0 &&
        removedLines.length === 0 &&
        addedCouponCodes.length === 0 &&
        removedCouponCodes.length === 0 &&
        addedSurcharges.length === 0 &&
        !modifyOrderInput.updateShippingAddress &&
        !modifyOrderInput.updateBillingAddress &&
        !shippingMethodChanged;

    return (
        <div className="text-sm">
            {/* Address changes */}
            {modifyOrderInput.updateShippingAddress && (
                <div className="mb-2">
                    <span className="font-medium">
                        <Trans>Shipping address changed</Trans>
                    </span>
                </div>
            )}
            {modifyOrderInput.updateBillingAddress && (
                <div className="mb-2">
                    <span className="font-medium">
                        <Trans>Billing address changed</Trans>
                    </span>
                </div>
            )}
            {shippingMethodChanged && (
                <div className="mb-2">
                    <span className="font-medium">
                        <Trans>Shipping method changed</Trans>: {newShippingMethodName}
                    </span>
                </div>
            )}
            {adjustedLines.length > 0 && (
                <div className="mb-2">
                    <div className="font-medium">
                        <Trans>Adjusting {adjustedLines.length} lines</Trans>
                    </div>
                    <ul className="list-disc ml-4">
                        {adjustedLines.map(line => (
                            <li key={line.orderLineId} className="">
                                <div className="flex items-center gap-2">
                                    {line.name}:{' '}
                                    {line.oldQuantity !== line.newQuantity && (
                                        <div>
                                            <span className="text-muted-foreground">
                                                {line.oldQuantity} →{' '}
                                            </span>

                                            {line.newQuantity}
                                        </div>
                                    )}
                                </div>
                                {JSON.stringify(line.oldCustomFields) !==
                                    JSON.stringify(line.newCustomFields) && (
                                    <span className="text-muted-foreground">
                                        <Trans>Custom fields changed</Trans>
                                    </span>
                                )}
                            </li>
                        ))}
                    </ul>
                </div>
            )}
            {adjustedKits.length > 0 && (
                <div className="mb-2">
                    <div className="font-medium">
                        <Trans>Adjusting {adjustedKits.length} kit(s)</Trans>
                    </div>
                    <ul className="list-disc ml-4">
                        {adjustedKits.map(kit => (
                            <li key={kit.id}>
                                {kit.name}:{' '}
                                <span className="text-muted-foreground">{kit.oldQuantity} → </span>
                                {kit.newQuantity === 0 ? <Trans>removed</Trans> : kit.newQuantity}
                            </li>
                        ))}
                    </ul>
                </div>
            )}
            {addedLines.length > 0 && (
                <div className="mb-2">
                    <div className="font-medium">
                        <Trans>Adding {addedLines.length} item(s)</Trans>
                    </div>
                    <ul className="list-disc ml-4">
                        {addedLines.map(line => (
                            <li key={line.id}>
                                {line.name} x {line.quantity}
                            </li>
                        ))}
                    </ul>
                </div>
            )}
            {removedLines.length > 0 && (
                <div className="mb-2">
                    <div className="font-medium">
                        <Trans>Removing {removedLines.length} item(s)</Trans>
                    </div>
                    <ul className="list-disc ml-4">
                        {removedLines.map(line => (
                            <li key={line.id}>{line.productVariant.name}</li>
                        ))}
                    </ul>
                </div>
            )}
            {addedCouponCodes.length > 0 && (
                <div className="mb-2">
                    <div className="font-medium">
                        <Trans>Added coupon codes</Trans>
                    </div>
                    <ul className="list-disc ml-4">
                        {addedCouponCodes.map(code => (
                            <li key={code}>{code}</li>
                        ))}
                    </ul>
                </div>
            )}
            {removedCouponCodes.length > 0 && (
                <div className="mb-2">
                    <div className="font-medium">
                        <Trans>Removed coupon codes</Trans>
                    </div>
                    <ul className="list-disc ml-4">
                        {removedCouponCodes.map(code => (
                            <li key={code}>{code}</li>
                        ))}
                    </ul>
                </div>
            )}
            {addedSurcharges.length > 0 && (
                <div className="mb-2">
                    <div className="font-medium">
                        <Trans>Adding {addedSurcharges.length} surcharge(s)</Trans>
                    </div>
                    <ul className="list-disc ml-4">
                        {addedSurcharges.map((surcharge, index) => (
                            <li key={`surcharge-${index}`}>
                                <div className="flex items-center gap-1">
                                    <span>{surcharge.description}:</span>
                                    <Money value={surcharge.price} currency={originalOrder.currencyCode} />
                                </div>
                            </li>
                        ))}
                    </ul>
                </div>
            )}
            {hasNoModifications && (
                <div className="text-muted-foreground">
                    <Trans>No modifications made</Trans>
                </div>
            )}
            <Field orientation="horizontal" className="mt-4" data-testid="recalculate-shipping-field">
                <Checkbox
                    id="recalculate-shipping"
                    disabled={hasNoModifications}
                    checked={modifyOrderInput.options?.recalculateShipping ?? true}
                    onCheckedChange={checked => onRecalculateShippingChange?.(!!checked)}
                />
                <FieldLabel htmlFor="recalculate-shipping">
                    <Trans>Recalculate shipping</Trans>
                </FieldLabel>
            </Field>
            {hasTax && (
                <Field orientation="horizontal" className="mt-2" data-testid="recalculate-tax-field">
                    <Checkbox
                        id="recalculate-tax"
                        disabled={hasNoModifications}
                        checked={modifyOrderInput.options?.recalculateTax ?? false}
                        onCheckedChange={checked => onRecalculateTaxChange?.(!!checked)}
                    />
                    <FieldLabel htmlFor="recalculate-tax">
                        <Trans>Recalculate tax, replacing the tax that was paid</Trans>
                    </FieldLabel>
                </Field>
            )}
            <div className="mb-4 mt-4">
                <div className="font-medium mb-2">
                    <Trans>Note</Trans>
                </div>
                <Textarea
                    disabled={hasNoModifications}
                    value={modifyOrderInput.note ?? ''}
                    onChange={e => onNoteChange?.(e.target.value)}
                />
            </div>
        </div>
    );
}
