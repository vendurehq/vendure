import { VariablesOf } from 'gql.tada';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { modifyOrderDocument } from '../orders.graphql.js';

import { AddressFragment, Order } from './order-types.js';
import { couponCodesChanged, type ShippingMethodSelection } from './order-utils.js';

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
    /**
     * Drops the changes of a modification which the server saved, and keeps the changes made since it
     * was sent. Each change is dropped only when it is still the one that was sent.
     */
    discardSavedChanges: (sent: ModifyOrderInput, saved: { couponCodes: string[] }) => void;
    hasModifications: boolean;
}

const defaultOptions: ModifyOrderInput['options'] = { recalculateShipping: true };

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
        options: defaultOptions,
        dryRun: true,
    });

    const [addedVariants, setAddedVariants] = useState<Map<string, ProductVariantInfo>>(new Map());
    // The input of the last render, for a modification saved after it
    const inputRef = useRef(modifyOrderInput);
    useEffect(() => {
        inputRef.current = modifyOrderInput;
    });

    // Sync orderId and couponCodes when order changes
    useEffect(() => {
        setModifyOrderInput(prev => ({
            ...prev,
            orderId: order?.id ?? '',
            couponCodes: order?.couponCodes ?? [],
        }));
    }, [order?.id]);

    // The changes belong to the first order the hook is given, so they are never compared with another
    // order. Its coupon codes start as no change, also when the order loads after the first render.
    const [changesOrderId, setChangesOrderId] = useState<string>();
    // The coupon codes which are no change, and the codes of the order as last rendered. They differ
    // after a saved modification, until the order is refetched.
    const [savedCouponCodes, setSavedCouponCodes] = useState<string[]>([]);
    const [orderCouponCodesSeen, setOrderCouponCodesSeen] = useState<string[]>([]);
    if (order && changesOrderId === undefined) {
        setChangesOrderId(order.id);
        setSavedCouponCodes(order.couponCodes ?? []);
        setOrderCouponCodesSeen(order.couponCodes ?? []);
        setModifyOrderInput(prev => ({ ...prev, orderId: order.id, couponCodes: order.couponCodes ?? [] }));
    }
    // A refetch of the same order can save a change already. Each line or kit change which the
    // refreshed order matches is dropped while rendering it, so no commit shows the refreshed order
    // with that change still pending, and the preview cannot confirm it again. A change matches the
    // order only after a refetch: the handlers below never record one. When the refetch saved other
    // coupon codes, the coupon codes added or removed here are applied to the saved ones, so the
    // input never removes a code added elsewhere, or adds back one removed elsewhere.
    // After the modification is confirmed, the order leaves the Modifying state and is refetched
    // while the preview is still open. Its input must not change then, or the preview runs again.
    if (order && order.id === changesOrderId && order.state === 'Modifying') {
        const orderCouponCodes = order.couponCodes ?? [];
        const couponCodesSaved = couponCodesChanged(orderCouponCodesSeen, orderCouponCodes);
        if (couponCodesSaved) {
            setOrderCouponCodesSeen(orderCouponCodes);
            setSavedCouponCodes(orderCouponCodes);
        }
        const withoutSaved = withoutSavedChanges(modifyOrderInput, order);
        if (withoutSaved !== modifyOrderInput || couponCodesSaved) {
            setModifyOrderInput(
                couponCodesSaved
                    ? {
                          ...withoutSaved,
                          couponCodes: withCouponCodeEdits(
                              orderCouponCodes,
                              savedCouponCodes,
                              modifyOrderInput.couponCodes ?? [],
                          ),
                      }
                    : withoutSaved,
            );
        }
    }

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
                    const existing = (prev.adjustOrderLines ?? []).find(l => l.orderLineId === lineId);

                    // If back to original and custom fields unchanged, remove from adjustments
                    if (matchesSavedLine(originalLine, { quantity, customFields: normalizedCustomFields })) {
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

    const discardSavedChanges = useCallback((sent: ModifyOrderInput, saved: { couponCodes: string[] }) => {
        const unsent = <T>(changes: T[] | null | undefined, sentChanges: T[] | null | undefined) =>
            (changes ?? []).filter(change => !sentChanges?.includes(change));
        const ifUnsent = <T>(change: T, sentChange: T) => (change === sentChange ? undefined : change);
        setModifyOrderInput(prev => ({
            ...prev,
            addItems: unsent(prev.addItems, sent.addItems),
            adjustOrderLines: unsent(prev.adjustOrderLines, sent.adjustOrderLines),
            adjustOrderLineGroups: unsent(prev.adjustOrderLineGroups, sent.adjustOrderLineGroups),
            surcharges: unsent(prev.surcharges, sent.surcharges),
            shippingMethods: ifUnsent(prev.shippingMethods, sent.shippingMethods),
            updateShippingAddress: ifUnsent(prev.updateShippingAddress, sent.updateShippingAddress),
            updateBillingAddress: ifUnsent(prev.updateBillingAddress, sent.updateBillingAddress),
            note: ifUnsent(prev.note, sent.note) ?? '',
            options: ifUnsent(prev.options, sent.options) ?? defaultOptions,
            // The saved codes, unless they changed since. A later change starts from the sent codes.
            couponCodes: prev.couponCodes === sent.couponCodes ? saved.couponCodes : prev.couponCodes,
        }));
        // The variants of the items sent, unless an item added since needs them
        const addedSince = unsent(inputRef.current.addItems, sent.addItems);
        setAddedVariants(variants => {
            const kept = new Map(variants);
            for (const item of sent.addItems ?? []) {
                if (!addedSince.some(added => added.productVariantId === item.productVariantId)) {
                    kept.delete(item.productVariantId);
                }
            }
            return kept;
        });
        // The saved codes are no change, also before the order is refetched
        setSavedCouponCodes(saved.couponCodes);
    }, []);

    // Check if there are modifications
    const hasModifications = useMemo(() => {
        return (
            (modifyOrderInput.addItems?.length ?? 0) > 0 ||
            (modifyOrderInput.adjustOrderLines?.length ?? 0) > 0 ||
            (modifyOrderInput.adjustOrderLineGroups?.length ?? 0) > 0 ||
            couponCodesChanged(order?.couponCodes ?? [], modifyOrderInput.couponCodes) ||
            (modifyOrderInput.shippingMethods?.length ?? 0) > 0 ||
            (modifyOrderInput.surcharges?.length ?? 0) > 0 ||
            !!modifyOrderInput.updateShippingAddress ||
            !!modifyOrderInput.updateBillingAddress
        );
    }, [modifyOrderInput, order?.couponCodes]);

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
        discardSavedChanges,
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

/**
 * Whether a line change matches the saved line: the same quantity and the same custom fields. A line
 * which is not on the saved order never matches. The custom fields are only in the types of an order
 * and an input when custom fields are configured.
 */
function matchesSavedLine(
    savedLine: { quantity: number; customFields?: unknown } | undefined,
    change: { quantity: number; customFields?: unknown },
): boolean {
    return (
        !!savedLine &&
        savedLine.quantity === change.quantity &&
        JSON.stringify(change.customFields) === JSON.stringify(savedLine.customFields)
    );
}

/**
 * The coupon codes of a refreshed order, with the codes added or removed in the input since the
 * codes saved before applied. The refreshed codes keep their spelling and order, the added codes
 * follow in the order they were added. Codes are compared ignoring case, as the server does.
 */
function withCouponCodeEdits(refreshed: string[], savedBefore: string[], input: string[]): string[] {
    const has = (codes: string[], code: string) => codes.some(c => c.toLowerCase() === code.toLowerCase());
    const result: string[] = [];
    const kept = refreshed.filter(code => !has(savedBefore, code) || has(input, code));
    const added = input.filter(code => !has(savedBefore, code));
    for (const code of [...kept, ...added]) {
        if (!has(result, code)) {
            result.push(code);
        }
    }
    return result;
}

/**
 * The input without the line and kit changes which the order has saved. The same input when there
 * are none.
 */
function withoutSavedChanges(input: ModifyOrderInput, order: Order): ModifyOrderInput {
    const adjustOrderLines = (input.adjustOrderLines ?? []).filter(
        adj =>
            !matchesSavedLine(
                order.lines.find(l => l.id === adj.orderLineId),
                adj,
            ),
    );
    const adjustOrderLineGroups = (input.adjustOrderLineGroups ?? []).filter(
        adj => order.lineGroups.find(g => g.id === adj.orderLineGroupId)?.quantity !== adj.quantity,
    );
    if (
        adjustOrderLines.length === (input.adjustOrderLines?.length ?? 0) &&
        adjustOrderLineGroups.length === (input.adjustOrderLineGroups?.length ?? 0)
    ) {
        return input;
    }
    return { ...input, adjustOrderLines, adjustOrderLineGroups };
}
