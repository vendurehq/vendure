import { VariablesOf } from 'gql.tada';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { modifyOrderDocument } from '../orders.graphql.js';

import { AddressFragment, Order } from './order-types.js';
import type { ShippingMethodSelection } from './order-utils.js';

type ModifyOrderInput = VariablesOf<typeof modifyOrderDocument>['input'];

export type ProductVariantInfo = {
    productVariantId: string;
    productVariantName: string;
    sku: string;
    productAsset: {
        preview: string;
    };
    price?: number;
    priceWithTax?: number;
};

type SurchargeInput = NonNullable<ModifyOrderInput['surcharges']>[number];

export interface UseModifyOrderReturn {
    modifyOrderInput: ModifyOrderInput;
    addedVariants: Map<string, ProductVariantInfo>;
    addItem: (variant: ProductVariantInfo) => void;
    adjustLine: (params: {
        lineId: string;
        quantity: number;
        customFields: Record<string, any> | undefined;
    }) => void;
    removeLine: (params: { lineId: string }) => void;
    /** Sets the quantity of a kit. A quantity of 0 removes it. */
    adjustLineGroup: (params: { groupId: string; quantity: number }) => void;
    setShippingMethod: (params: ShippingMethodSelection) => void;
    applyCouponCode: (params: { couponCode: string }) => void;
    removeCouponCode: (params: { couponCode: string }) => void;
    updateShippingAddress: (address: AddressFragment) => void;
    updateBillingAddress: (address: AddressFragment) => void;
    updateShippingAddressRaw: (input: NonNullable<ModifyOrderInput['updateShippingAddress']>) => void;
    updateBillingAddressRaw: (input: NonNullable<ModifyOrderInput['updateBillingAddress']>) => void;
    addSurcharge: (surcharge: SurchargeInput) => void;
    setNote: (note: string) => void;
    setRecalculateShipping: (recalculate: boolean) => void;
    setRecalculateTax: (recalculate: boolean) => void;
    hasModifications: boolean;
}

/**
 * Custom hook to manage order modification state and operations
 */
export function useModifyOrder(order: Order | null | undefined): UseModifyOrderReturn {
    const [modifyOrderInput, setModifyOrderInput] = useState<ModifyOrderInput>({
        orderId: '',
        addItems: [],
        adjustOrderLines: [],
        adjustOrderLineGroups: [],
        surcharges: [],
        note: '',
        couponCodes: [],
        options: {
            recalculateShipping: true,
        },
        dryRun: true,
    });

    const [addedVariants, setAddedVariants] = useState<Map<string, ProductVariantInfo>>(new Map());

    // Sync orderId and couponCodes when order changes
    useEffect(() => {
        setModifyOrderInput(prev => ({
            ...prev,
            orderId: order?.id ?? '',
            couponCodes: order?.couponCodes ?? [],
        }));
    }, [order?.id]);

    // Add item or increment existing line
    const addItem = useCallback(
        (variant: ProductVariantInfo) => {
            const existingGroup = order?.lineGroups.find(
                group => group.productVariant.id === variant.productVariantId,
            );
            if (existingGroup) {
                // A kit which is on the order already gets one more unit
                setModifyOrderInput(prev => {
                    const quantity =
                        (prev.adjustOrderLineGroups?.find(adj => adj.orderLineGroupId === existingGroup.id)
                            ?.quantity ?? existingGroup.quantity) + 1;
                    return {
                        ...prev,
                        adjustOrderLineGroups: setGroupQuantity(prev, existingGroup, quantity),
                    };
                });
                return;
            }
            setModifyOrderInput(prev => {
                // A line of a kit changes only with its kit
                const existingLine = order?.lines.find(
                    line => line.productVariant.id === variant.productVariantId && !line.group,
                );

                if (existingLine) {
                    const existingAdjustment = prev.adjustOrderLines?.find(
                        adj => adj.orderLineId === existingLine.id,
                    );

                    if (existingAdjustment) {
                        const newQuantity = existingAdjustment.quantity + 1;

                        // If back to original quantity, remove from adjustments
                        if (newQuantity === Number(existingLine.quantity)) {
                            return {
                                ...prev,
                                adjustOrderLines: (prev.adjustOrderLines ?? []).filter(
                                    adj => adj.orderLineId !== existingLine.id,
                                ),
                            };
                        }

                        return {
                            ...prev,
                            adjustOrderLines:
                                prev.adjustOrderLines?.map(adj =>
                                    adj.orderLineId === existingLine.id
                                        ? { ...adj, quantity: newQuantity }
                                        : adj,
                                ) ?? [],
                        };
                    } else {
                        return {
                            ...prev,
                            adjustOrderLines: [
                                ...(prev.adjustOrderLines ?? []),
                                { orderLineId: existingLine.id, quantity: existingLine.quantity + 1 },
                            ],
                        };
                    }
                } else {
                    return {
                        ...prev,
                        addItems: [
                            ...(prev.addItems ?? []),
                            { productVariantId: variant.productVariantId, quantity: 1 },
                        ],
                    };
                }
            });

            setAddedVariants(prev => {
                const newMap = new Map(prev);
                newMap.set(variant.productVariantId, variant);
                return newMap;
            });
        },
        [order],
    );

    // Adjust line quantity or custom fields
    const adjustLine = useCallback(
        ({
            lineId,
            quantity,
            customFields,
        }: {
            lineId: string;
            quantity: number;
            customFields: Record<string, any> | undefined;
        }) => {
            if (lineId.startsWith('added-')) {
                const productVariantId = lineId.replace('added-', '');
                setModifyOrderInput(prev => ({
                    ...prev,
                    addItems: (prev.addItems ?? []).map(item =>
                        item.productVariantId === productVariantId
                            ? { ...item, quantity, customFields }
                            : item,
                    ),
                }));
            } else {
                let normalizedCustomFields: Record<string, any> | undefined = customFields;
                if (normalizedCustomFields && Object.keys(normalizedCustomFields).length === 0) {
                    normalizedCustomFields = undefined;
                }

                setModifyOrderInput(prev => {
                    const originalLine = order?.lines.find(l => l.id === lineId);
                    const isBackToOriginal = originalLine?.quantity === quantity;

                    const originalCustomFields = (originalLine as any)?.customFields;
                    const customFieldsChanged =
                        JSON.stringify(normalizedCustomFields) !== JSON.stringify(originalCustomFields);

                    const existing = (prev.adjustOrderLines ?? []).find(l => l.orderLineId === lineId);

                    // If back to original and custom fields unchanged, remove from adjustments
                    if (isBackToOriginal && !customFieldsChanged) {
                        return {
                            ...prev,
                            adjustOrderLines: (prev.adjustOrderLines ?? []).filter(
                                l => l.orderLineId !== lineId,
                            ),
                        };
                    }

                    const adjustOrderLines = existing
                        ? (prev.adjustOrderLines ?? []).map(l =>
                              l.orderLineId === lineId
                                  ? { ...l, quantity, customFields: normalizedCustomFields }
                                  : l,
                          )
                        : [
                              ...(prev.adjustOrderLines ?? []),
                              { orderLineId: lineId, quantity, customFields: normalizedCustomFields },
                          ];
                    return { ...prev, adjustOrderLines };
                });
            }
        },
        [order],
    );

    // Remove line
    const removeLine = useCallback(({ lineId }: { lineId: string }) => {
        if (lineId.startsWith('added-')) {
            const productVariantId = lineId.replace('added-', '');
            setModifyOrderInput(prev => ({
                ...prev,
                addItems: (prev.addItems ?? []).filter(item => item.productVariantId !== productVariantId),
            }));
            setAddedVariants(prev => {
                const newMap = new Map(prev);
                newMap.delete(productVariantId);
                return newMap;
            });
        } else {
            setModifyOrderInput(prev => {
                const existingAdjustment = (prev.adjustOrderLines ?? []).find(l => l.orderLineId === lineId);
                const adjustOrderLines = existingAdjustment
                    ? (prev.adjustOrderLines ?? []).map(l =>
                          l.orderLineId === lineId ? { ...l, quantity: 0 } : l,
                      )
                    : [...(prev.adjustOrderLines ?? []), { orderLineId: lineId, quantity: 0 }];
                return {
                    ...prev,
                    adjustOrderLines,
                };
            });
        }
    }, []);

    // Set the quantity of a kit
    const adjustLineGroup = useCallback(
        ({ groupId, quantity }: { groupId: string; quantity: number }) => {
            const group = order?.lineGroups.find(g => g.id === groupId);
            if (!group) {
                return;
            }
            setModifyOrderInput(prev => ({
                ...prev,
                adjustOrderLineGroups: setGroupQuantity(prev, group, quantity),
            }));
        },
        [order],
    );

    // Set shipping method
    const setShippingMethod = useCallback(
        ({ shippingMethodId, shippingOptionCode }: ShippingMethodSelection) => {
            setModifyOrderInput(prev => ({
                ...prev,
                shippingMethods: [{ shippingMethodId, shippingOptionCode }],
            }));
        },
        [],
    );

    // Apply coupon code
    const applyCouponCode = useCallback(({ couponCode }: { couponCode: string }) => {
        setModifyOrderInput(prev => ({
            ...prev,
            couponCodes: prev.couponCodes?.includes(couponCode)
                ? prev.couponCodes
                : [...(prev.couponCodes ?? []), couponCode],
        }));
    }, []);

    // Remove coupon code
    const removeCouponCode = useCallback(({ couponCode }: { couponCode: string }) => {
        setModifyOrderInput(prev => ({
            ...prev,
            couponCodes: (prev.couponCodes ?? []).filter(code => code !== couponCode),
        }));
    }, []);

    // Update shipping address
    const updateShippingAddress = useCallback((address: AddressFragment) => {
        setModifyOrderInput(prev => ({
            ...prev,
            updateShippingAddress: {
                streetLine1: address.streetLine1,
                streetLine2: address.streetLine2,
                city: address.city,
                countryCode: address.country.code,
                fullName: address.fullName,
                postalCode: address.postalCode,
                province: address.province,
                company: address.company,
                phoneNumber: address.phoneNumber,
            },
        }));
    }, []);

    // Update billing address
    const updateBillingAddress = useCallback((address: AddressFragment) => {
        setModifyOrderInput(prev => ({
            ...prev,
            updateBillingAddress: {
                streetLine1: address.streetLine1,
                streetLine2: address.streetLine2,
                city: address.city,
                countryCode: address.country.code,
                fullName: address.fullName,
                postalCode: address.postalCode,
                province: address.province,
                company: address.company,
                phoneNumber: address.phoneNumber,
            },
        }));
    }, []);

    // Update shipping address from a raw input (e.g. a new ad-hoc address entered inline)
    const updateShippingAddressRaw = useCallback(
        (input: NonNullable<ModifyOrderInput['updateShippingAddress']>) => {
            setModifyOrderInput(prev => ({
                ...prev,
                updateShippingAddress: input,
            }));
        },
        [],
    );

    // Update billing address from a raw input (e.g. a new ad-hoc address entered inline)
    const updateBillingAddressRaw = useCallback(
        (input: NonNullable<ModifyOrderInput['updateBillingAddress']>) => {
            setModifyOrderInput(prev => ({
                ...prev,
                updateBillingAddress: input,
            }));
        },
        [],
    );

    // Add surcharge
    const addSurcharge = useCallback((surcharge: SurchargeInput) => {
        setModifyOrderInput(prev => ({
            ...prev,
            surcharges: [...(prev.surcharges ?? []), surcharge],
        }));
    }, []);

    // Set note
    const setNote = useCallback((note: string) => {
        setModifyOrderInput(prev => ({
            ...prev,
            note: note || '',
        }));
    }, []);

    // Set recalculate shipping
    const setRecalculateShipping = useCallback((recalculate: boolean) => {
        setModifyOrderInput(prev => ({
            ...prev,
            options: {
                ...prev.options,
                recalculateShipping: recalculate,
            },
        }));
    }, []);

    // Set whether to ask the tax strategy again for every line, replacing paid tax amounts
    const setRecalculateTax = useCallback((recalculate: boolean) => {
        setModifyOrderInput(prev => ({
            ...prev,
            options: {
                ...prev.options,
                recalculateTax: recalculate,
            },
        }));
    }, []);

    // Check if there are modifications
    const hasModifications = useMemo(() => {
        return (
            (modifyOrderInput.addItems?.length ?? 0) > 0 ||
            (modifyOrderInput.adjustOrderLines?.length ?? 0) > 0 ||
            (modifyOrderInput.adjustOrderLineGroups?.length ?? 0) > 0 ||
            (modifyOrderInput.couponCodes?.length ?? 0) > 0 ||
            (modifyOrderInput.shippingMethods?.length ?? 0) > 0 ||
            (modifyOrderInput.surcharges?.length ?? 0) > 0 ||
            !!modifyOrderInput.updateShippingAddress ||
            !!modifyOrderInput.updateBillingAddress
        );
    }, [modifyOrderInput]);

    return {
        modifyOrderInput,
        addedVariants,
        addItem,
        adjustLine,
        removeLine,
        adjustLineGroup,
        setShippingMethod,
        applyCouponCode,
        removeCouponCode,
        updateShippingAddress,
        updateBillingAddress,
        updateShippingAddressRaw,
        updateBillingAddressRaw,
        addSurcharge,
        setNote,
        setRecalculateShipping,
        setRecalculateTax,
        hasModifications,
    };
}

/**
 * Returns the kit adjustments with the new quantity of the kit. A kit which is back to its quantity
 * on the order is left out.
 */
function setGroupQuantity(
    input: ModifyOrderInput,
    group: { id: string; quantity: number },
    quantity: number,
): NonNullable<ModifyOrderInput['adjustOrderLineGroups']> {
    const others = (input.adjustOrderLineGroups ?? []).filter(adj => adj.orderLineGroupId !== group.id);
    return quantity === group.quantity ? others : [...others, { orderLineGroupId: group.id, quantity }];
}
