import { MoneyInput } from '@/vdb/components/data-input/money-input.js';
import { FormFieldWrapper } from '@/vdb/components/shared/form-field-wrapper.js';
import { Alert, AlertDescription, AlertTitle } from '@/vdb/components/ui/alert.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Card, CardContent, CardHeader, CardTitle } from '@/vdb/components/ui/card.js';
import {
    Dialog,
    DialogClose,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/vdb/components/ui/dialog.js';
import { Form } from '@/vdb/components/ui/form.js';
import { LoadingState } from '@/vdb/components/ui/state-views.js';
import { Textarea } from '@/vdb/components/ui/textarea.js';
import { addCustomFields } from '@/vdb/framework/document-introspection/add-custom-fields.js';
import { api } from '@/vdb/graphql/api.js';
import { useCustomFieldConfig } from '@/vdb/hooks/use-custom-field-config.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useMutation } from '@tanstack/react-query';
import { ResultOf, VariablesOf } from 'gql.tada';
import { CheckIcon } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';

import { modifyOrderDocument, orderDetailDocument } from '../orders.graphql.js';
import {
    compareModificationDiscounts,
    couponCodesChanged,
    toModifyOrderInput,
} from '../utils/order-utils.js';

import { PricingProblemList } from './order-pricing-status.js';
import { OrderTable } from './order-table.js';
import { PromotionFreezeChoice, PromotionFreezeChoiceValue } from './promotion-freeze-choice.js';

export type OrderFragment = NonNullable<ResultOf<typeof orderDetailDocument>['order']>;
export type ModifyOrderInput = VariablesOf<typeof modifyOrderDocument>['input'];

interface OrderModificationPreviewDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    orderSnapshot: OrderFragment;
    modifyOrderInput: ModifyOrderInput;
    /**
     * The price difference between the order snapshot and the preview order.
     * If the dialog is cancelled, this will be undefined.
     */
    onResolve: (priceDifference?: number) => void;
}

interface PaymentRefundForm {
    payments: Record<string, number>;
    note: string;
}

export function OrderModificationPreviewDialog({
    open,
    onOpenChange,
    orderSnapshot,
    modifyOrderInput,
    onResolve,
}: Readonly<OrderModificationPreviewDialogProps>) {
    const { t } = useLingui();
    const { formatCurrency } = useLocalFormat();
    const orderLineCustomFields = useCustomFieldConfig('OrderLine');
    // The previews sent last, so they are sent again only when they change
    const lastRequestsRef = useRef<string | null>(null);
    const modifyOrderWithCustomFields = addCustomFields(modifyOrderDocument, {
        includeNestedFragments: ['OrderLine', 'Fulfillment'],
    });
    // The modification is previewed twice: re-applying the promotions, and keeping the discounts
    // the order was paid with. When the two differ, the administrator chooses.
    const previewMutation = useMutation({ mutationFn: api.mutate(modifyOrderWithCustomFields) });
    const keptDiscountsPreviewMutation = useMutation({ mutationFn: api.mutate(modifyOrderWithCustomFields) });
    const [promotionChoice, setPromotionChoice] = useState<PromotionFreezeChoiceValue | null>(null);
    // The server rejects a coupon code change while the promotions are frozen
    const changesCouponCodes = couponCodesChanged(orderSnapshot.couponCodes, modifyOrderInput.couponCodes);

    // Create form with dynamic fields for each payment
    const refundForm = useForm<PaymentRefundForm>({
        defaultValues: {
            note: '',
            payments:
                orderSnapshot.payments?.reduce(
                    (acc, payment) => {
                        acc[payment.id] = 0;
                        return acc;
                    },
                    {} as Record<string, number>,
                ) || {},
        },
    });

    const confirmMutation = useMutation({
        mutationFn: (input: ModifyOrderInput) =>
            api.mutate(
                addCustomFields(modifyOrderDocument, {
                    includeNestedFragments: ['OrderLine', 'Fulfillment'],
                }),
            )({ input }),
    });

    // The previews of the current modification. The kept discounts are not previewed when the
    // coupon codes change.
    const dryRunInput = { ...toModifyOrderInput(modifyOrderInput, orderLineCustomFields), dryRun: true };
    const previewVariables = { input: withFreezePromotions(dryRunInput, false) };
    const keptDiscountsPreviewVariables = changesCouponCodes
        ? undefined
        : { input: withFreezePromotions(dryRunInput, true) };
    const previewRequests = JSON.stringify([previewVariables, keptDiscountsPreviewVariables ?? null]);

    // Send the previews when the dialog opens, or when they change while it is open. Not while the
    // modification is confirmed, or after, until the dialog closes: the order is refetched then,
    // which can change them. When the confirmation fails or returns an error result, the previews
    // are sent if they changed.
    const confirmed = confirmMutation.data?.modifyOrder.__typename === 'Order';
    useEffect(() => {
        if (!open) {
            if (confirmed) confirmMutation.reset();
            return;
        }
        if (previewRequests === lastRequestsRef.current || confirmMutation.isPending || confirmed) {
            return;
        }
        previewMutation.mutate(previewVariables);
        if (keptDiscountsPreviewVariables) {
            keptDiscountsPreviewMutation.mutate(keptDiscountsPreviewVariables);
        } else {
            keptDiscountsPreviewMutation.reset();
        }
        // The discount choice and the refunds belong to the preview they were made for
        setPromotionChoice(null);
        refundForm.reset();
        lastRequestsRef.current = previewRequests;
    }, [open, previewRequests, confirmMutation.status]);

    // A result counts only for the request it answers. When a refetch of the order changes the
    // previews, the results on screen belong to the previews before it until the new ones return.
    const answers = (mutation: typeof previewMutation, variables: typeof previewVariables) =>
        JSON.stringify(mutation.variables) === JSON.stringify(variables);
    const previewIsCurrent =
        answers(previewMutation, previewVariables) &&
        (!keptDiscountsPreviewVariables ||
            answers(keptDiscountsPreviewMutation, keptDiscountsPreviewVariables));

    const previewResult = (mutation: typeof previewMutation | undefined) => {
        const result = previewIsCurrent ? mutation?.data?.modifyOrder : undefined;
        return {
            order: result?.__typename === 'Order' ? result : null,
            error:
                result && result.__typename !== 'Order'
                    ? result.message || t`Unknown error`
                    : (previewIsCurrent && mutation?.error?.message) || null,
            // The lines and shipping lines the change could not price
            problems: result?.__typename === 'OrderPricingEstimateError' ? result.problems : [],
        };
    };
    const keptDiscountsPreview = keptDiscountsPreviewVariables ? keptDiscountsPreviewMutation : undefined;
    const reapplied = previewResult(previewMutation);
    const kept = previewResult(keptDiscountsPreview);
    const error = reapplied.error ?? kept.error;
    const errorProblems = reapplied.error ? reapplied.problems : kept.problems;
    const loading = !previewIsCurrent || previewMutation.isPending || !!keptDiscountsPreview?.isPending;
    const discountComparison =
        reapplied.order && kept.order ? compareModificationDiscounts(kept.order, reapplied.order) : [];
    const needsPromotionChoice = discountComparison.length > 0;
    const previewOrder = needsPromotionChoice
        ? promotionChoice === 'keep'
            ? kept.order
            : promotionChoice === 'reapply'
              ? reapplied.order
              : null
        : reapplied.order;

    // Price difference
    const priceDifference = previewOrder ? previewOrder.totalWithTax - orderSnapshot.totalWithTax : 0;
    const formattedDiff = previewOrder
        ? formatCurrency(Math.abs(priceDifference), previewOrder.currencyCode)
        : '';

    // Calculate total refund amount from form
    const totalRefundAmount =
        orderSnapshot.payments?.reduce((total, payment) => {
            const refundAmount = refundForm.watch(`payments.${payment.id}`) || 0;
            return total + refundAmount;
        }, 0) || 0;

    // Check if total refund matches the required amount
    const isRefundComplete = priceDifference > 0 || totalRefundAmount >= Math.abs(priceDifference);
    const remainingAmount = Math.abs(priceDifference) - totalRefundAmount;

    // Confirm handler
    const handleConfirm = async () => {
        if (!previewOrder || loading) return;
        const modification: ModifyOrderInput = {
            ...toModifyOrderInput(modifyOrderInput, orderLineCustomFields),
            dryRun: false,
        };
        // Send the flag of the preview that was shown, so the result is the one the admin approved.
        // Unless the admin chose to keep the discounts, that is the preview which re-applied them.
        const freezePromotions = needsPromotionChoice && promotionChoice === 'keep';
        const input = withFreezePromotions(modification, freezePromotions);
        if (priceDifference < 0) {
            // Create refunds array from form data
            const { note, payments } = refundForm.getValues();
            const refunds = Object.entries(payments)
                .filter(([_, amount]) => amount > 0)
                .map(([paymentId, amount]) => ({
                    paymentId,
                    amount,
                    reason: note,
                }));

            input.refunds = refunds;
        }
        await confirmMutation.mutateAsync(input);
        onResolve(priceDifference);
    };

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent
                size="full"
                className="max-h-[90vh] [--dialog-padding:--spacing(8)] overflow-hidden flex flex-col"
            >
                <DialogHeader>
                    <DialogTitle>
                        <Trans>Preview order modifications</Trans>
                    </DialogTitle>
                    <DialogDescription>
                        <Trans>Review the changes before applying them to the order.</Trans>
                    </DialogDescription>
                </DialogHeader>
                <div className="space-y-4 flex-1 overflow-y-auto">
                    {loading && <LoadingState variant="spinner" label={<Trans>Loading preview…</Trans>} />}
                    {error && (
                        <Alert tone="critical" data-testid="order-modification-error">
                            <AlertDescription>
                                {error}
                                <PricingProblemList order={orderSnapshot} problems={errorProblems} />
                            </AlertDescription>
                        </Alert>
                    )}
                    {needsPromotionChoice && !loading && !error && kept.order && reapplied.order && (
                        <PromotionFreezeChoice
                            rows={discountComparison}
                            keptTotalWithTax={kept.order.totalWithTax}
                            reappliedTotalWithTax={reapplied.order.totalWithTax}
                            currencyCode={orderSnapshot.currencyCode}
                            value={promotionChoice}
                            onChange={setPromotionChoice}
                        />
                    )}
                    {previewOrder && !loading && !error && (
                        <>
                            <OrderTable pageId="order-modification-preview" order={previewOrder} />
                            {/* Refund/payment UI using Alert */}
                            {priceDifference < 0 && (
                                <>
                                    <Alert tone="critical">
                                        <AlertTitle>
                                            <Trans>Refund required</Trans>
                                        </AlertTitle>
                                        <AlertDescription>
                                            <Trans>
                                                A refund of {formattedDiff} is required. Select payment
                                                amounts and enter a note to proceed.
                                            </Trans>
                                        </AlertDescription>
                                    </Alert>
                                    <Form {...refundForm}>
                                        <form className="space-y-4 mt-4">
                                            {/* Payment Cards */}
                                            <div className="space-y-3">
                                                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                                                    {orderSnapshot.payments?.map(payment => (
                                                        <Card key={payment.id} className="">
                                                            <CardHeader className="">
                                                                <CardTitle className="flex gap-2 items-baseline">
                                                                    <span className="">{payment.method}</span>
                                                                    <span className="text-xs text-muted-foreground">
                                                                        ID: {payment.transactionId}
                                                                    </span>
                                                                </CardTitle>
                                                                <Button
                                                                    type="button"
                                                                    size="sm"
                                                                    variant="outline"
                                                                    className=""
                                                                    onClick={() => {
                                                                        const currentRefundAmount =
                                                                            refundForm.getValues(
                                                                                `payments.${payment.id}`,
                                                                            ) || 0;
                                                                        const availableAmount =
                                                                            payment.amount;
                                                                        const remainingNeeded =
                                                                            Math.abs(priceDifference) -
                                                                            totalRefundAmount;

                                                                        // Calculate how much we can still refund from this payment method
                                                                        const remainingFromThisPayment =
                                                                            availableAmount -
                                                                            currentRefundAmount;

                                                                        // Take the minimum of what's needed and what's available
                                                                        const amountToAdd = Math.min(
                                                                            remainingFromThisPayment,
                                                                            remainingNeeded,
                                                                        );

                                                                        if (amountToAdd > 0) {
                                                                            refundForm.setValue(
                                                                                `payments.${payment.id}`,
                                                                                currentRefundAmount +
                                                                                    amountToAdd,
                                                                            );
                                                                        }
                                                                    }}
                                                                >
                                                                    <Trans>Refund from this method</Trans>
                                                                </Button>
                                                            </CardHeader>
                                                            <CardContent className="pt-0">
                                                                <div className="flex flex-col gap-3">
                                                                    <div className="text-sm text-muted-foreground">
                                                                        <Trans>Available:</Trans>{' '}
                                                                        {formatCurrency(
                                                                            payment.amount,
                                                                            orderSnapshot.currencyCode,
                                                                        )}
                                                                    </div>
                                                                    <div className="w-full">
                                                                        <Controller
                                                                            name={`payments.${payment.id}`}
                                                                            control={refundForm.control}
                                                                            render={({ field }) => (
                                                                                <MoneyInput
                                                                                    {...field}
                                                                                    value={field.value || 0}
                                                                                    onChange={field.onChange}
                                                                                    currency={
                                                                                        orderSnapshot.currencyCode
                                                                                    }
                                                                                />
                                                                            )}
                                                                        />
                                                                    </div>
                                                                </div>
                                                            </CardContent>
                                                        </Card>
                                                    ))}
                                                </div>
                                            </div>

                                            {/* Total Refund Summary */}
                                            <div className="bg-muted/50 rounded-lg pb-3">
                                                <div className="flex items-center justify-between p-3">
                                                    <div className="flex items-center gap-2">
                                                        <span className="text-sm font-medium">
                                                            <Trans>Total refund:</Trans>
                                                        </span>
                                                        <span className="text-sm">
                                                            {formatCurrency(
                                                                totalRefundAmount,
                                                                orderSnapshot.currencyCode,
                                                            )}
                                                        </span>
                                                        {isRefundComplete && (
                                                            <CheckIcon className="h-4 w-4 text-success" />
                                                        )}
                                                    </div>
                                                    {!isRefundComplete && (
                                                        <div className="text-sm text-muted-foreground">
                                                            <Trans>Remaining:</Trans>{' '}
                                                            {formatCurrency(
                                                                remainingAmount,
                                                                orderSnapshot.currencyCode,
                                                            )}
                                                        </div>
                                                    )}
                                                </div>
                                                <div className="px-3">
                                                    <FormFieldWrapper
                                                        name="note"
                                                        control={refundForm.control}
                                                        rules={{ required: true }}
                                                        render={({ field }) => (
                                                            <Textarea
                                                                {...field}
                                                                className="bg-background"
                                                                placeholder={t`Enter refund note`}
                                                            />
                                                        )}
                                                    />
                                                </div>
                                            </div>
                                        </form>
                                    </Form>
                                </>
                            )}
                            <div className="w-full flex justify-end">
                                <div className="w-full max-w-lg mb-2">
                                    {priceDifference > 0 && (
                                        <Alert tone="critical">
                                            <AlertTitle>
                                                <Trans>Additional payment required</Trans>
                                            </AlertTitle>
                                            <AlertDescription>
                                                <Trans>
                                                    An additional payment of {formattedDiff} will be required.
                                                </Trans>
                                            </AlertDescription>
                                        </Alert>
                                    )}
                                    {priceDifference === 0 && (
                                        <Alert>
                                            <AlertTitle>
                                                <Trans>No payment or refund required</Trans>
                                            </AlertTitle>
                                            <AlertDescription>
                                                <Trans>
                                                    No payment or refund is required for these changes.
                                                </Trans>
                                            </AlertDescription>
                                        </Alert>
                                    )}
                                </div>
                            </div>
                        </>
                    )}
                </div>
                <DialogFooter>
                    <DialogClose
                        render={<Button type="button" variant="secondary" onClick={() => onResolve()} />}
                    >
                        <Trans>Cancel</Trans>
                    </DialogClose>
                    <Button
                        type="button"
                        variant="default"
                        onClick={handleConfirm}
                        disabled={
                            loading ||
                            !!error ||
                            !previewOrder ||
                            confirmMutation.isPending ||
                            !isRefundComplete
                        }
                    >
                        <Trans>Confirm</Trans>
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

function withFreezePromotions(input: ModifyOrderInput, freezePromotions: boolean): ModifyOrderInput {
    return { ...input, options: { ...input.options, freezePromotions } };
}
