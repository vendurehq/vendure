import { getRefundDestinationExtension } from '@/vdb/framework/refund-destination/refund-destination-extensions.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { getUserFacingErrorMessage } from '@/vdb/utils/api-error.js';
import { useLingui } from '@lingui/react/macro';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';

// Must match DEFAULT_REFUND_DESTINATION_CODE from @vendure/common/lib/shared-constants.
// Can't import the value directly because @vendure/common is CJS and Vite
// can't extract named exports from CJS modules at runtime.
const DEFAULT_REFUND_DESTINATION_CODE = 'default';

import {
    cancelOrderDocument,
    previewRefundLineTotalDocument,
    refundDestinationsDocument,
    refundOrderDocument,
} from '../orders.graphql.js';
import { Order } from '../utils/order-types.js';
import { getRefundedQuantity } from '../utils/order-utils.js';
import {
    allocateRefundTotal,
    calculateRefundTotal,
    getOrderLineInputFromSelections,
    getRefundablePayments,
    LineSelection,
    reconcileRefundTargets,
    RefundTarget,
} from '../utils/refund-utils.js';

export interface UseRefundOrderReturn {
    // State
    lineSelections: Record<string, LineSelection>;
    refundShippingLineIds: string[];
    selectedReason: string;
    customReason: string;
    manuallySetRefundTotal: boolean;
    refundTotal: number;
    refundTargets: RefundTarget[];
    isSubmitting: boolean;

    // Derived
    reason: string;
    totalRefundableAmount: number;
    amountToRefundTotal: number;
    /** The refundable balance of each Payment, keyed by payment id. */
    paymentCapacity: Record<string, number>;
    /** The label and refundable balance of each Payment, for rendering the payment picker. */
    paymentOptions: Array<{ id: string; label: string; refundableAmount: number }>;
    validationErrors: string[];
    canSubmit: boolean;
    isCalculating: boolean;
    isCancelling: boolean;

    // Callbacks
    onRefundQuantityChange: (lineId: string, quantity: number) => void;
    onCancelChange: (lineId: string, cancel: boolean) => void;
    /** Sets the selection of several lines at once, for example the lines of a kit. */
    onLineSelectionsChange: (selections: Record<string, LineSelection>) => void;
    toggleShippingRefund: (lineId: string) => void;
    onTargetSelected: (targetId: string, selected: boolean) => void;
    onTargetAmountChange: (targetId: string, amount: number, selected?: boolean) => void;
    onTargetPaymentChange: (targetId: string, paymentId: string) => void;
    onTargetArgsChange: (targetId: string, args: Record<string, any> | undefined) => void;
    onManualRefundTotalChange: (value: number) => void;
    setSelectedReason: (reason: string) => void;
    setCustomReason: (reason: string) => void;
    setManuallySetRefundTotal: (value: boolean) => void;

    // Actions
    handleSubmit: () => Promise<void>;
    resetState: () => void;
}

export function useRefundOrder(order: Order, onSuccess?: () => void): UseRefundOrderReturn {
    const scopedApi = useScopedApi();
    const { t } = useLingui();
    const { formatCurrency } = useLocalFormat();

    const [isSubmitting, setIsSubmitting] = useState(false);
    const [lineSelections, setLineSelections] = useState<Record<string, LineSelection>>({});
    const [refundShippingLineIds, setRefundShippingLineIds] = useState<string[]>([]);
    const [selectedReason, setSelectedReason] = useState<string>('');
    const [customReason, setCustomReason] = useState('');
    const [manuallySetRefundTotal, setManuallySetRefundTotal] = useState(false);
    const [refundTotal, setRefundTotal] = useState(0);
    const [refundTargets, setRefundTargets] = useState<RefundTarget[]>([]);

    const destinationsQuery = useQuery({
        queryKey: ['refundDestinations', order.id],
        queryFn: () => scopedApi.query(refundDestinationsDocument, { orderId: order.id }),
    });

    const reason = selectedReason === 'other' ? customReason : selectedReason;

    const cancelOrderMutation = useMutation({
        mutationFn: scopedApi.mutate(cancelOrderDocument),
    });

    const refundOrderMutation = useMutation({
        mutationFn: scopedApi.mutate(refundOrderDocument),
    });

    const refundablePayments = useMemo(() => getRefundablePayments(order.payments), [order.payments]);

    const paymentCapacity = useMemo(
        () =>
            Object.fromEntries(refundablePayments.map(p => [p.id, p.refundableAmount])) as Record<
                string,
                number
            >,
        [refundablePayments],
    );

    const paymentOptions = useMemo(
        () =>
            refundablePayments.map(p => ({
                id: p.id,
                label: p.method,
                refundableAmount: p.refundableAmount,
            })),
        [refundablePayments],
    );

    // Build the flat list of refund targets from payments + destinations
    const buildRefundTargets = useCallback((): RefundTarget[] => {
        const paymentTargets: RefundTarget[] = refundablePayments.map((p, index) => ({
            id: `payment-${p.id}`,
            label: p.method,
            type: 'payment',
            paymentId: p.id,
            eligiblePaymentIds: [p.id],
            amountToRefund: 0,
            selected: index === 0,
        }));

        // Destination targets. The default destination is represented by the payment rows, so it is
        // excluded here. A destination is only offered for the Payments the backend reports it as
        // available for.
        const destinations = destinationsQuery.data?.refundDestinations ?? [];
        const destinationTargets: RefundTarget[] = destinations
            .filter(d => d.code !== DEFAULT_REFUND_DESTINATION_CODE)
            .map(d => {
                const eligiblePaymentIds = d.availableForPaymentIds.filter(id => id in paymentCapacity);
                const extension = getRefundDestinationExtension(d.code);
                return {
                    id: `dest-${d.code}`,
                    label: extension?.label ?? d.description,
                    type: 'destination' as const,
                    paymentId: eligiblePaymentIds[0] ?? '',
                    eligiblePaymentIds,
                    destinationCode: d.code,
                    amountToRefund: 0,
                    selected: false,
                    icon: extension?.icon,
                    component: extension?.component,
                };
            })
            .filter(target => target.eligiblePaymentIds.length > 0);

        return [...paymentTargets, ...destinationTargets];
    }, [refundablePayments, paymentCapacity, destinationsQuery.data]);

    const resetState = useCallback(() => {
        const selections: Record<string, LineSelection> = {};
        order.lines.forEach(line => {
            selections[line.id] = { quantity: 0, cancel: false };
        });
        setLineSelections(selections);
        setRefundShippingLineIds([]);
        setSelectedReason('');
        setCustomReason('');
        setManuallySetRefundTotal(false);
        setRefundTotal(0);
        setRefundTargets(buildRefundTargets());
    }, [order, buildRefundTargets]);

    // `buildRefundTargets` returns a rebuilt list when the refundDestinations query resolves and when an
    // order refetch changes the order's payments. Either can happen while the dialog is open, after the
    // administrator has allocated the refund. Replacing the targets with the rebuilt list would reset
    // every amount to zero and select the first payment again.
    useEffect(() => {
        setRefundTargets(prev =>
            reconcileRefundTargets(prev, buildRefundTargets(), refundTotal, paymentCapacity),
        );
    }, [buildRefundTargets, refundTotal, paymentCapacity]);

    const totalRefundableAmount = useMemo(
        () => refundablePayments.reduce((sum, p) => sum + p.refundableAmount, 0),
        [refundablePayments],
    );

    const amountToRefundTotal = useMemo(
        () => refundTargets.reduce((sum, rt) => sum + rt.amountToRefund, 0),
        [refundTargets],
    );

    const selectedLines = order.lines
        .filter(line => lineSelections[line.id]?.quantity > 0)
        .map(line => ({ orderLineId: line.id, quantity: lineSelections[line.id].quantity }));
    const needsPreview = selectedLines.length > 0 && !manuallySetRefundTotal;
    const preview = useQuery({
        queryKey: [
            'previewRefundLineTotal',
            order.id,
            order.updatedAt,
            selectedLines,
            selectedLines.map(line => getRefundedQuantity(order, line.orderLineId)),
        ],
        queryFn: () =>
            scopedApi.query(previewRefundLineTotalDocument, { orderId: order.id, lines: selectedLines }),
        // The key includes the selection, so a pending preview has no data, and the dialog cannot
        // submit the previous selection's total.
        enabled: needsPreview,
    });
    const lineTotal = needsPreview ? preview.data?.previewRefundLineTotal : 0;
    const calculatedTotal =
        lineTotal == null ? undefined : calculateRefundTotal(order, refundShippingLineIds, lineTotal);

    const allocateToTargets = useCallback(
        (total: number) => {
            setRefundTargets(prev => allocateRefundTotal(prev, total, paymentCapacity));
        },
        [paymentCapacity],
    );

    useEffect(() => {
        if (manuallySetRefundTotal || calculatedTotal == null) {
            return;
        }
        // An order refetch gives this callback new dependencies without changing the total. Allocating
        // again at that point would overwrite the amounts the administrator has typed. When a refetch
        // makes the allocation invalid, `reconcileRefundTargets` allocates the total again instead.
        if (calculatedTotal === refundTotal) {
            return;
        }
        setRefundTotal(calculatedTotal);
        allocateToTargets(calculatedTotal);
    }, [manuallySetRefundTotal, calculatedTotal, allocateToTargets, refundTotal]);

    const onRefundQuantityChange = useCallback((lineId: string, quantity: number) => {
        setManuallySetRefundTotal(false);
        setLineSelections(prev => {
            const prevLine = prev[lineId];
            if (!prevLine) return prev;

            const previousQuantity = prevLine.quantity;
            let cancel = prevLine.cancel;

            if (quantity === 0) {
                cancel = false;
            } else if (previousQuantity === 0 && quantity > 0) {
                cancel = true;
            }

            return {
                ...prev,
                [lineId]: { quantity, cancel },
            };
        });
    }, []);

    const onCancelChange = useCallback((lineId: string, cancel: boolean) => {
        setLineSelections(prev => ({
            ...prev,
            [lineId]: { ...prev[lineId], cancel },
        }));
    }, []);

    const onLineSelectionsChange = useCallback((selections: Record<string, LineSelection>) => {
        setManuallySetRefundTotal(false);
        setLineSelections(prev => ({ ...prev, ...selections }));
    }, []);

    const toggleShippingRefund = useCallback((lineId: string) => {
        setManuallySetRefundTotal(false);
        setRefundShippingLineIds(prev => {
            if (prev.includes(lineId)) {
                return prev.filter(id => id !== lineId);
            }
            return [...prev, lineId];
        });
    }, []);

    const onTargetSelected = useCallback(
        (targetId: string, selected: boolean) => {
            setRefundTargets(prev => {
                const updated = prev.map(rt => (rt.id === targetId ? { ...rt, selected } : rt));

                if (!selected) {
                    return updated.map(rt => (rt.id === targetId ? { ...rt, amountToRefund: 0 } : rt));
                }
                const target = updated.find(rt => rt.id === targetId);
                if (!target) {
                    return updated;
                }
                const otherAllocated = updated
                    .filter(rt => rt.id !== targetId && rt.selected)
                    .reduce((sum, rt) => sum + rt.amountToRefund, 0);
                const allocatedToSamePayment = updated
                    .filter(rt => rt.id !== targetId && rt.selected && rt.paymentId === target.paymentId)
                    .reduce((sum, rt) => sum + rt.amountToRefund, 0);
                const paymentRemaining = (paymentCapacity[target.paymentId] ?? 0) - allocatedToSamePayment;
                const outstanding = refundTotal - otherAllocated;
                const amountToRefund = Math.max(0, Math.min(outstanding, paymentRemaining));
                return updated.map(rt => (rt.id === targetId ? { ...rt, amountToRefund } : rt));
            });
        },
        [refundTotal, paymentCapacity],
    );

    const onTargetAmountChange = useCallback((targetId: string, amount: number, selected?: boolean) => {
        setRefundTargets(prev =>
            prev.map(rt => {
                if (rt.id !== targetId) return rt;
                return { ...rt, amountToRefund: amount, ...(selected !== undefined ? { selected } : {}) };
            }),
        );
    }, []);

    const onTargetPaymentChange = useCallback((targetId: string, paymentId: string) => {
        setRefundTargets(prev => prev.map(rt => (rt.id === targetId ? { ...rt, paymentId } : rt)));
    }, []);

    const onTargetArgsChange = useCallback((targetId: string, args: Record<string, any> | undefined) => {
        setRefundTargets(prev => prev.map(rt => (rt.id === targetId ? { ...rt, args } : rt)));
    }, []);

    const onManualRefundTotalChange = useCallback(
        (value: number) => {
            setRefundTotal(value);
            allocateToTargets(value);
        },
        [allocateToTargets],
    );

    const validationErrors = useMemo(() => {
        const errors: string[] = [];
        if (needsPreview && preview.error) errors.push(preview.error.message);

        if (refundTotal < 0) {
            errors.push(t`Refund total cannot be negative`);
        }

        if (refundTotal > totalRefundableAmount) {
            errors.push(
                t`Refund total exceeds maximum refundable amount of ${formatCurrency(totalRefundableAmount, order.currencyCode)}`,
            );
        }

        // Every target draws on a Payment, so the amounts allocated against each Payment must fit
        // within that Payment's refundable balance, however they are split between the original
        // payment method and any destinations.
        const allocatedPerPayment = new Map<string, number>();
        for (const target of refundTargets) {
            if (!target.selected || target.amountToRefund <= 0) continue;
            allocatedPerPayment.set(
                target.paymentId,
                (allocatedPerPayment.get(target.paymentId) ?? 0) + target.amountToRefund,
            );
        }
        for (const [paymentId, allocated] of allocatedPerPayment) {
            const capacity = paymentCapacity[paymentId] ?? 0;
            if (allocated > capacity) {
                const label = paymentOptions.find(p => p.id === paymentId)?.label ?? paymentId;
                errors.push(
                    t`Amounts drawn from payment ${label} exceed its refundable amount of ${formatCurrency(capacity, order.currencyCode)}`,
                );
            }
        }

        if (refundTargets.some(rt => rt.selected && rt.amountToRefund > 0 && !rt.paymentId)) {
            errors.push(t`Every refund destination must draw from a payment`);
        }

        if (amountToRefundTotal !== refundTotal && refundTotal > 0) {
            errors.push(t`Allocated refund amounts must equal refund total`);
        }

        if (refundTotal > 0 && !reason) {
            errors.push(t`A reason for the refund is required`);
        }

        return errors;
    }, [
        needsPreview,
        preview.error,
        refundTotal,
        totalRefundableAmount,
        amountToRefundTotal,
        refundTargets,
        paymentCapacity,
        paymentOptions,
        reason,
        formatCurrency,
        order.currencyCode,
        t,
    ]);

    const isCalculating = needsPreview && preview.isFetching;
    const canSubmit =
        refundTotal > 0 &&
        !!reason &&
        validationErrors.length === 0 &&
        amountToRefundTotal === refundTotal &&
        !isCalculating &&
        (manuallySetRefundTotal || calculatedTotal === refundTotal);

    const isCancelling = useMemo(() => {
        return Object.values(lineSelections).some(line => line.quantity > 0 && line.cancel);
    }, [lineSelections]);

    const handleSubmit = async () => {
        setIsSubmitting(true);

        try {
            const refundLines = getOrderLineInputFromSelections(lineSelections);
            const cancelLines = getOrderLineInputFromSelections(lineSelections, line => line.cancel);

            // Every check runs before any mutation, and the refund runs before the cancellation, so a
            // refund that is refused or fails leaves the Order unchanged.
            const selectedTargets = refundTargets.filter(rt => rt.selected && rt.amountToRefund > 0);
            if (selectedTargets.length === 0) {
                toast.error(t`Failed to process refund`, {
                    description: t`No payment or destination was selected`,
                });
                setIsSubmitting(false);
                return;
            }

            // A single mutation carries every target, so the server validates all of them before
            // any funds move.
            const refundResult = await refundOrderMutation.mutateAsync({
                input: {
                    lines: refundLines,
                    reason,
                    paymentId: selectedTargets[0].paymentId,
                    targets: selectedTargets.map(target => ({
                        paymentId: target.paymentId,
                        amount: target.amountToRefund,
                        destination: target.destinationCode,
                        arguments: target.args,
                    })),
                },
            });

            if (refundResult.refundOrder.__typename === 'RefundIncompleteError') {
                // Some targets were refunded before one failed, and those Refunds are kept on the
                // server. The dialog is closed and the Order reloaded instead of keeping the stale
                // allocation, which would refund the earlier targets again if it were resubmitted.
                const { refunds, failedTargetIndex, failureReason } = refundResult.refundOrder;
                const refundedAmount = formatCurrency(
                    refunds.reduce((sum, r) => sum + r.total, 0),
                    order.currencyCode,
                );
                const refundCount = refunds.length;
                const failedTargetLabel =
                    selectedTargets[failedTargetIndex]?.label ?? String(failedTargetIndex);
                toast.warning(t`Refund only partially completed`, {
                    description: t`${refundedAmount} was refunded in ${refundCount} refund(s), but "${failedTargetLabel}" failed: ${failureReason}. Check the order's payments before trying again.`,
                    duration: Infinity,
                });
                onSuccess?.();
                return;
            }

            if (refundResult.refundOrder.__typename !== 'Refund') {
                toast.error(t`Failed to process refund`, {
                    description: refundResult.refundOrder.message,
                });
                setIsSubmitting(false);
                return;
            }

            // A Refund declined by the payment provider is returned in the 'Failed' state rather than
            // as an error result. Nothing was refunded, so nothing is cancelled.
            if (refundResult.refundOrder.state === 'Failed') {
                if (selectedTargets.length > 1) {
                    // Only the first target's Refund is returned: the others may have been refunded.
                    toast.warning(t`Refund failed for the first payment`, {
                        description: t`Other payments may have been refunded. The order items were not cancelled. Check the order's payments before trying again.`,
                        duration: Infinity,
                    });
                    onSuccess?.();
                    return;
                }
                const declined = (
                    refundResult.refundOrder.metadata as { message?: unknown } | null | undefined
                )?.message;
                toast.error(t`Failed to process refund`, {
                    description:
                        typeof declined === 'string' && declined
                            ? declined
                            : t`The payment provider did not complete the refund. The order items were not cancelled.`,
                });
                setIsSubmitting(false);
                return;
            }

            if (isCancelling && cancelLines.length > 0) {
                let cancelError: string | undefined;
                try {
                    const cancelResult = await cancelOrderMutation.mutateAsync({
                        input: {
                            orderId: order.id,
                            lines: cancelLines,
                            reason,
                            cancelShipping: refundShippingLineIds.length > 0,
                        },
                    });

                    if (cancelResult.cancelOrder.__typename !== 'Order') {
                        cancelError = cancelResult.cancelOrder.message;
                    }
                } catch (error) {
                    cancelError = getUserFacingErrorMessage(error) ?? t`Unknown error`;
                }
                if (cancelError !== undefined) {
                    // The refund has already been made, so the Order is reloaded instead of keeping the dialog
                    // open (resubmitting would refund again). The items stay as they were.
                    toast.warning(t`Refund processed, but the order items were not cancelled`, {
                        description: t`${cancelError}. The refund was kept. The items are still on the order.`,
                        duration: Infinity,
                    });
                    onSuccess?.();
                    return;
                }
            }

            if (refundResult.refundOrder.state === 'Pending') {
                // Accepted but not yet confirmed by the payment provider (or a method without a handler).
                toast.warning(t`Refund pending`, {
                    description: t`The refund has not been confirmed yet. Check that it settles.`,
                });
            } else {
                toast.success(t`Refund processed successfully`);
            }
            onSuccess?.();
        } catch (error) {
            toast.error(t`Failed to process refund`, {
                description: error instanceof Error ? error.message : t`Unknown error`,
            });
        } finally {
            setIsSubmitting(false);
        }
    };

    return {
        // State
        lineSelections,
        refundShippingLineIds,
        selectedReason,
        customReason,
        manuallySetRefundTotal,
        refundTotal,
        refundTargets,
        isSubmitting,

        // Derived
        reason,
        totalRefundableAmount,
        amountToRefundTotal,
        paymentCapacity,
        paymentOptions,
        validationErrors,
        canSubmit,
        isCalculating,
        isCancelling,

        // Callbacks
        onRefundQuantityChange,
        onCancelChange,
        onLineSelectionsChange,
        toggleShippingRefund,
        onTargetSelected,
        onTargetAmountChange,
        onTargetPaymentChange,
        onTargetArgsChange,
        onManualRefundTotalChange,
        setSelectedReason,
        setCustomReason,
        setManuallySetRefundTotal,

        // Actions
        handleSubmit,
        resetState,
    };
}
