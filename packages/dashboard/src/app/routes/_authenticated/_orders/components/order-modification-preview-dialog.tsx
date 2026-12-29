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
import { useCustomFieldConfig } from '@/vdb/hooks/use-custom-field-config.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useMutation } from '@tanstack/react-query';
import { ResultOf, VariablesOf } from 'gql.tada';
import { CheckIcon } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { toast } from 'sonner';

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
type ModifyOrderErrorResult = Exclude<
    ResultOf<typeof modifyOrderDocument>['modifyOrder'],
    { __typename: 'Order' }
>;
type ModifiedOrder = Extract<ResultOf<typeof modifyOrderDocument>['modifyOrder'], { __typename: 'Order' }>;

interface OrderModificationPreviewDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    orderSnapshot: OrderFragment;
    modifyOrderInput: ModifyOrderInput;
    /**
     * Called with the saved modification when the server saved it, and without one when the dialog
     * is cancelled.
     */
    onResolve: (saved?: SavedModification) => void;
    /**
     * Called with true when "Apply changes" sends the modification, and with false when it is not saved. The
     * dialog cannot be dismissed meanwhile, so the page keeps it open.
     */
    onConfirmingChange?: (confirming: boolean) => void;
}

export interface SavedModification {
    /** The modification as given in `modifyOrderInput` when it was confirmed */
    input: ModifyOrderInput;
    /** The order as the server returned it with the modification saved */
    order: ModifiedOrder;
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
    onConfirmingChange,
}: Readonly<OrderModificationPreviewDialogProps>) {
    const scopedApi = useScopedApi();
    const { t } = useLingui();
    const { formatCurrency } = useLocalFormat();
    const orderLineCustomFields = useCustomFieldConfig('OrderLine');
    // The previews sent last, so they are sent again only when they change
    const lastRequestsRef = useRef<string | null>(null);
    const scrollRegionRef = useRef<HTMLDivElement>(null);
    const rejectionRef = useRef<HTMLDivElement>(null);
    const titleRef = useRef<HTMLHeadingElement>(null);
    const confirmButtonRef = useRef<HTMLButtonElement>(null);
    const modifyOrderWithCustomFields = addCustomFields(modifyOrderDocument, {
        includeNestedFragments: ['OrderLine', 'Fulfillment'],
    });
    // The modification is previewed twice: re-applying the promotions, and keeping the discounts
    // the order was paid with. When the two differ, the administrator chooses.
    const previewMutation = useMutation({ mutationFn: scopedApi.mutate(modifyOrderWithCustomFields) });
    const keptDiscountsPreviewMutation = useMutation({
        mutationFn: scopedApi.mutate(modifyOrderWithCustomFields),
    });
    const [promotionChoice, setPromotionChoice] = useState<PromotionFreezeChoiceValue | null>(null);
    // Set while a confirmation is sent, and after it saved the modification, so a second activation
    // before the next render sends nothing
    const confirmingRef = useRef(false);
    // The same from the activation for the render, before the request shows as pending
    const [sending, setSending] = useState(false);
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
            scopedApi.mutate(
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
    // While the modification is sent, and after it is saved until the dialog closes. The approved
    // choices and refunds cannot change then.
    const locked = sending || confirmed;
    useEffect(() => {
        if (!open) {
            // A saved modification spends its previews, so the next changes are previewed afresh,
            // also when they are the same
            if (confirmed) {
                previewMutation.reset();
                keptDiscountsPreviewMutation.reset();
                lastRequestsRef.current = null;
                confirmingRef.current = false;
                setSending(false);
            }
            // The result of a confirmation, or the error result which rejected it
            if (confirmMutation.data) confirmMutation.reset();
            return;
        }
        if (previewRequests === lastRequestsRef.current || confirmMutation.isPending || confirmed) {
            return;
        }
        // An error result answers the changes before these previews
        if (confirmMutation.data) confirmMutation.reset();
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

    // What an error result of the preview or the confirmation tells the administrator
    const describeError = (result: ModifyOrderErrorResult) => ({
        // The server message for it says that items were added, but nothing was saved
        message:
            result.__typename === 'InsufficientStockError'
                ? t`There is not enough stock for the requested quantity.`
                : result.message || t`Unknown error`,
        // The lines and shipping lines the change could not price
        problems: result.__typename === 'OrderPricingEstimateError' ? result.problems : [],
    });

    const previewResult = (mutation: typeof previewMutation | undefined) => {
        const result = previewIsCurrent ? mutation?.data?.modifyOrder : undefined;
        const failure = result && result.__typename !== 'Order' ? describeError(result) : null;
        return {
            order: result?.__typename === 'Order' ? result : null,
            error: failure?.message ?? ((previewIsCurrent && mutation?.error?.message) || null),
            problems: failure?.problems ?? [],
        };
    };
    const keptDiscountsPreview = keptDiscountsPreviewVariables ? keptDiscountsPreviewMutation : undefined;
    const reapplied = previewResult(previewMutation);
    const kept = previewResult(keptDiscountsPreview);
    const error = reapplied.error ?? kept.error;
    const errorProblems = reapplied.error ? reapplied.problems : kept.problems;
    const loading = !previewIsCurrent || previewMutation.isPending || !!keptDiscountsPreview?.isPending;
    // The error result of the last confirmation. The server saved nothing, so the preview and the
    // choices made for it stay, and "Apply changes" sends the same modification again.
    const confirmResult = previewIsCurrent ? confirmMutation.data?.modifyOrder : undefined;
    const rejection =
        confirmResult && confirmResult.__typename !== 'Order' ? describeError(confirmResult) : null;

    // "Apply changes" is at the foot of the dialog and the error at the top of its scroll region. Each error
    // result scrolls the region to it. The page does not move, and the focus stays where it is.
    useEffect(() => {
        const region = scrollRegionRef.current;
        const alert = rejectionRef.current;
        if (!region || !alert) return;
        region.scrollTop += alert.getBoundingClientRect().top - region.getBoundingClientRect().top;
    }, [confirmResult]);

    // A refetch which changes the modification while it is confirmed replaces the preview. "Apply changes"
    // then waits for the new preview, and leaves the tab order when the confirmation ends. If it
    // has the focus, the focus moves once to the title, before "Apply changes" loses it to the page.
    const previewReplacedWhileConfirming = confirmMutation.isPending && !previewIsCurrent;
    useLayoutEffect(() => {
        if (previewReplacedWhileConfirming && document.activeElement === confirmButtonRef.current) {
            titleRef.current?.focus({ preventScroll: true });
        }
    }, [previewReplacedWhileConfirming]);
    const discountComparison =
        reapplied.order && kept.order ? compareModificationDiscounts(kept.order, reapplied.order) : [];
    const needsPromotionChoice = discountComparison.length > 0;
    const previewOrder = choosePreviewOrder(
        reapplied.order,
        kept.order,
        needsPromotionChoice,
        promotionChoice,
    );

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

    // Handler of "Apply changes"
    const handleConfirm = async () => {
        if (!previewOrder || loading || confirmingRef.current) return;
        // The modification this preview shows, as the page gave it
        const previewed = modifyOrderInput;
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
        confirmingRef.current = true;
        setSending(true);
        onConfirmingChange?.(true);
        const notSaved = () => {
            confirmingRef.current = false;
            setSending(false);
            onConfirmingChange?.(false);
        };
        let result: Awaited<ReturnType<typeof confirmMutation.mutateAsync>>;
        try {
            result = await confirmMutation.mutateAsync(input);
        } catch (err) {
            notSaved();
            toast.error(t`Failed to modify order`, {
                description: err instanceof Error ? err.message : t`Unknown error`,
            });
            throw err;
        }
        // Only a modified order moves the order on. An error result is shown in the dialog, and a
        // failed request keeps the preview, so either can be confirmed again.
        if (result.modifyOrder.__typename === 'Order') {
            onResolve({ input: previewed, order: result.modifyOrder });
        } else {
            notSaved();
        }
    };

    return (
        <Dialog
            open={open}
            onOpenChange={next => {
                // Not from "Apply changes" until the modification is rejected, or the page closes the dialog
                if (next || !confirmingRef.current) {
                    onOpenChange(next);
                    return;
                }
                // A press on the backdrop leaves the focus on the page behind the dialog, where the
                // keyboard could reach the order. The focus returns to the title once the press ends.
                setTimeout(() => {
                    const title = titleRef.current;
                    if (title && !title.closest('[role="dialog"]')?.contains(document.activeElement)) {
                        title.focus({ preventScroll: true });
                    }
                });
            }}
        >
            <DialogContent
                size="full"
                className="max-h-[90vh] [--dialog-padding:--spacing(8)] overflow-hidden flex flex-col"
            >
                <DialogHeader>
                    <DialogTitle ref={titleRef} tabIndex={-1}>
                        <Trans>Preview order modifications</Trans>
                    </DialogTitle>
                    <DialogDescription>
                        <Trans>Review the changes before applying them to the order.</Trans>
                    </DialogDescription>
                </DialogHeader>
                <div ref={scrollRegionRef} className="space-y-4 flex-1 overflow-y-auto">
                    {loading && <LoadingState variant="spinner" label={<Trans>Loading preview…</Trans>} />}
                    {error && (
                        <Alert tone="critical" data-testid="order-modification-error">
                            <AlertDescription>
                                {error}
                                <PricingProblemList order={orderSnapshot} problems={errorProblems} />
                            </AlertDescription>
                        </Alert>
                    )}
                    {rejection && (
                        <div ref={rejectionRef}>
                            <Alert tone="critical" data-testid="order-modification-confirm-error">
                                <AlertTitle>
                                    <Trans>Failed to modify order</Trans>
                                </AlertTitle>
                                <AlertDescription>
                                    {rejection.message}
                                    <PricingProblemList order={orderSnapshot} problems={rejection.problems} />
                                </AlertDescription>
                            </Alert>
                        </div>
                    )}
                    {needsPromotionChoice && !loading && !error && kept.order && reapplied.order && (
                        <PromotionFreezeChoice
                            rows={discountComparison}
                            keptTotalWithTax={kept.order.totalWithTax}
                            reappliedTotalWithTax={reapplied.order.totalWithTax}
                            currencyCode={orderSnapshot.currencyCode}
                            value={promotionChoice}
                            onChange={choice => {
                                if (!confirmingRef.current) setPromotionChoice(choice);
                            }}
                            disabled={locked}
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
                                                                    disabled={locked}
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
                                                                                    disabled={locked}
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
                                                                disabled={locked}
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
                        render={
                            <Button
                                type="button"
                                variant="secondary"
                                onClick={() => {
                                    if (!confirmingRef.current) onResolve();
                                }}
                                // While the modification is sent, and after it is saved, Cancel keeps the
                                // focus but ignores clicks and keys, as "Apply changes" does
                                focusableWhenDisabled={locked}
                                disabled={locked}
                            />
                        }
                    >
                        <Trans>Cancel</Trans>
                    </DialogClose>
                    <Button
                        ref={confirmButtonRef}
                        type="button"
                        variant="default"
                        onClick={handleConfirm}
                        // While the modification is sent, and after it is saved, "Apply changes" keeps the focus but
                        // ignores clicks and keys, so the keyboard can confirm again after an error
                        // result. When it is disabled for another reason, it leaves the tab order as before.
                        focusableWhenDisabled={locked}
                        disabled={loading || !!error || !previewOrder || locked || !isRefundComplete}
                    >
                        <Trans>Apply changes</Trans>
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}

/**
 * The preview to show and confirm. When the two previews give different discounts, it is the one
 * the administrator chose, and none until they choose.
 */
function choosePreviewOrder<T>(
    reapplied: T | null,
    kept: T | null,
    needsChoice: boolean,
    choice: PromotionFreezeChoiceValue | null,
): T | null {
    if (!needsChoice) return reapplied;
    if (choice === 'keep') return kept;
    if (choice === 'reapply') return reapplied;
    return null;
}

function withFreezePromotions(input: ModifyOrderInput, freezePromotions: boolean): ModifyOrderInput {
    return { ...input, options: { ...input.options, freezePromotions } };
}
