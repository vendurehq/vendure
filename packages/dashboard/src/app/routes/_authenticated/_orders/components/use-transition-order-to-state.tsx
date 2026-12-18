import { Alert, AlertDescription } from '@/vdb/components/ui/alert.js';
import { Button } from '@/vdb/components/ui/button.js';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/vdb/components/ui/dialog.js';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/vdb/components/ui/select.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ResultOf } from 'gql.tada';
import { useState } from 'react';

import { orderHistoryDocument, transitionOrderToStateDocument } from '../orders.graphql.js';

type TransitionResult = ResultOf<typeof transitionOrderToStateDocument>['transitionOrderToState'];

/**
 * The error of a transition that did not happen, or undefined when the Order moved. An
 * OrderLinesNotPurchasableError lists the lines that block it, with the reason of each.
 */
function getTransitionError(result: TransitionResult): string | undefined {
    if (result?.__typename === 'OrderStateTransitionError') {
        return result.transitionError;
    }
    if (result?.__typename === 'OrderLinesNotPurchasableError') {
        const lines = result.lines
            .map(line => `line ${line.orderLineId} (variant ${line.productVariantId}): ${line.reason}`)
            .join('; ');
        return `${result.message}: ${lines}`;
    }
    return undefined;
}

/**
 * The message of a failed request, or `fallback` when the error has no message, so the
 * user always sees that the request failed.
 */
function getRequestErrorMessage(error: unknown, fallback: string) {
    return error instanceof Error && error.message ? error.message : fallback;
}

/**
 * Returns the state the order was in before it entered 'Modifying'.
 * @param orderId The order ID
 */
export function useTransitionOrderToState(orderId: string | undefined) {
    const scopedApi = useScopedApi();
    const { t } = useLingui();
    const [selectStateOpen, setSelectStateOpen] = useState(false);
    const [dialogOptions, setDialogOptions] = useState<
        Pick<ManuallySelectNextStateProps, 'onSuccess' | 'initialError'>
    >({});
    const { data, isLoading, error } = useQuery({
        queryKey: ['orderPreModifyingState', orderId],
        queryFn: async () => {
            const result = await scopedApi.query(orderHistoryDocument, {
                id: orderId!,
                options: {
                    filter: { type: { eq: 'ORDER_STATE_TRANSITION' } },
                    sort: { createdAt: 'DESC' },
                    take: 50, // fetch enough history entries
                },
            });
            const items = result.order?.history?.items ?? [];
            const modifyingEntry = items.find(i => i.data?.to === 'Modifying');
            return modifyingEntry ? (modifyingEntry.data?.from as string | undefined) : '';
        },
        enabled: !!orderId,
    });
    const transitionOrderToStateMutation = useMutation({
        mutationFn: scopedApi.mutate(transitionOrderToStateDocument),
    });

    const transitionToState = async (state: string) => {
        if (orderId) {
            try {
                const { transitionOrderToState } = await transitionOrderToStateMutation.mutateAsync({
                    id: orderId,
                    state,
                });
                return getTransitionError(transitionOrderToState);
            } catch (error) {
                return getRequestErrorMessage(error, t`Failed to transition order to state`);
            }
        }
        return undefined;
    };

    const transitionToPreModifyingState = async () => {
        if (data && orderId) {
            return transitionToState(data);
        } else {
            return t`Could not find the state the order was in before it entered Modifying`;
        }
    };

    return {
        isLoading,
        error,
        preModifyingState: data,
        transitionToPreModifyingState,
        transitionToState,
        nextStateDialogProps: {
            orderId,
            open: selectStateOpen,
            onOpenChange: setSelectStateOpen,
            ...dialogOptions,
        },
        selectNextState: (options: typeof dialogOptions) => {
            setDialogOptions(options);
            setSelectStateOpen(true);
        },
    };
}

interface ManuallySelectNextStateProps {
    orderId: string | undefined;
    open: boolean;
    onOpenChange: (open: boolean) => void;
    onSuccess?: () => void;
    availableStates: string[];
    initialError?: string;
}

/**
 * The dialog in which the user picks the next state of an order. Pass it the
 * `nextStateDialogProps` of `useTransitionOrderToState`.
 */
export function ManuallySelectNextState({
    open,
    orderId,
    ...formProps
}: Readonly<ManuallySelectNextStateProps>) {
    if (!orderId) {
        return null;
    }
    return (
        <Dialog open={open} onOpenChange={formProps.onOpenChange}>
            <DialogContent showCloseButton>
                {/* Mounted while the dialog is open, so each opening starts with no state picked. */}
                <NextStateForm orderId={orderId} {...formProps} />
            </DialogContent>
        </Dialog>
    );
}

function NextStateForm({
    orderId,
    onOpenChange,
    onSuccess,
    availableStates,
    initialError,
}: Readonly<Omit<ManuallySelectNextStateProps, 'open' | 'orderId'> & { orderId: string }>) {
    const scopedApi = useScopedApi();
    const { t } = useLingui();
    const [selectedState, setSelectedState] = useState<string | null>(null);
    const [transitionError, setTransitionError] = useState(initialError);
    const manuallyTransition = useMutation({
        mutationFn: scopedApi.mutate(transitionOrderToStateDocument),
        onSuccess: (result: ResultOf<typeof transitionOrderToStateDocument>) => {
            const errorMessage = getTransitionError(result.transitionOrderToState);
            if (errorMessage) {
                setTransitionError(errorMessage);
            } else {
                setTransitionError(undefined);
                onOpenChange(false);
                onSuccess?.();
            }
        },
        onError: error => {
            setTransitionError(getRequestErrorMessage(error, t`Failed to transition order to state`));
        },
    });
    const onTransitionClick = () => {
        if (!selectedState) {
            return;
        }
        manuallyTransition.mutate({
            id: orderId,
            state: selectedState,
        });
    };
    return (
        <>
            <DialogHeader>
                <DialogTitle>
                    <Trans>Select next state</Trans>
                </DialogTitle>
            </DialogHeader>
            <DialogDescription>
                <Trans>Select the next state for the order</Trans>
            </DialogDescription>
            <Select
                items={Object.fromEntries(availableStates.map(state => [state, state]))}
                value={selectedState}
                onValueChange={value => {
                    if (value != null) setSelectedState(value);
                }}
            >
                <SelectTrigger>
                    <SelectValue placeholder={t`Select a state`} />
                </SelectTrigger>
                <SelectContent>
                    {availableStates.map(state => (
                        <SelectItem key={state} value={state}>
                            {state}
                        </SelectItem>
                    ))}
                </SelectContent>
            </Select>
            {transitionError && (
                <Alert tone="critical">
                    <AlertDescription>
                        <Trans>Error transitioning to state</Trans>: {transitionError}
                    </AlertDescription>
                </Alert>
            )}
            <DialogFooter>
                <Button type="button" disabled={!selectedState} onClick={onTransitionClick}>
                    <Trans>Transition to selected state</Trans>
                </Button>
            </DialogFooter>
        </>
    );
}
