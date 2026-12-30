import { ConfigurableOperationInput } from '@/vdb/components/shared/configurable-operation-input.js';
import { getInitialConfigArgValue } from '@/vdb/components/shared/configurable-operation-utils.js';
import { FormFieldWrapper } from '@/vdb/components/shared/form-field-wrapper.js';
import { Button } from '@/vdb/components/ui/button.js';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/vdb/components/ui/dialog.js';
import { Form } from '@/vdb/components/ui/form.js';
import { Input } from '@/vdb/components/ui/input.js';
import { Label } from '@/vdb/components/ui/label.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ConfigurableOperationInput as ConfigurableOperationInputType } from '@vendure/common/lib/generated-types';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';

import { fulfillmentHandlersDocument, fulfillOrderDocument } from '../orders.graphql.js';
import { getAvailableKitUnits, getKitLineQuantities, getOrderTableRows } from '../utils/order-line-groups.js';
import { Order } from '../utils/order-types.js';

interface FulfillOrderDialogProps {
    order: Order;
    onSuccess?: () => void;
}

interface FormData {
    handler: ConfigurableOperationInputType;
}

interface FulfillmentQuantity {
    fulfillCount: number;
    max: number;
}

export function FulfillOrderDialog({ order, onSuccess }: Readonly<FulfillOrderDialogProps>) {
    const scopedApi = useScopedApi();
    const { t } = useLingui();
    const [isSubmitting, setIsSubmitting] = useState(false);
    const [open, setOpen] = useState(false);
    const [fulfillmentQuantities, setFulfillmentQuantities] = useState<{
        [lineId: string]: FulfillmentQuantity;
    }>({});
    const [handlerArgsValid, setHandlerArgsValid] = useState(true);

    // Get fulfillment handlers
    const { data: fulfillmentHandlersData } = useQuery({
        queryKey: ['fulfillmentHandlers'],
        queryFn: () => scopedApi.query(fulfillmentHandlersDocument),
        staleTime: 1000 * 60 * 60 * 5,
    });

    const fulfillOrderMutation = useMutation({
        mutationFn: scopedApi.mutate(fulfillOrderDocument),
        onSuccess: (result: any) => {
            const { addFulfillmentToOrder } = result;
            if (addFulfillmentToOrder.__typename === 'Fulfillment') {
                toast(t`Successfully fulfilled order`);
                onSuccess?.();
            } else {
                toast(t`Failed to fulfill order`, {
                    description: addFulfillmentToOrder.message,
                });
            }
        },
        onError: error => {
            toast(t`Failed to fulfill order`, {
                description: error instanceof Error ? error.message : 'Unknown error',
            });
        },
    });

    const form = useForm<FormData>({
        defaultValues: {
            handler: {
                code: '',
                arguments: [],
            },
        },
    });

    // Initialize fulfillment quantities when dialog opens
    const initializeFulfillmentQuantities = () => {
        const quantities: { [lineId: string]: FulfillmentQuantity } = {};
        order.lines.forEach(line => {
            const fulfillCount = getFulfillableCount(line);
            quantities[line.id] = { fulfillCount, max: fulfillCount };
        });
        setFulfillmentQuantities(quantities);

        // Set default fulfillment handler
        const defaultHandler =
            fulfillmentHandlersData?.fulfillmentHandlers.find(
                h => h.code === order.shippingLines[0]?.shippingMethod?.fulfillmentHandlerCode,
            ) ?? fulfillmentHandlersData?.fulfillmentHandlers[0];

        if (defaultHandler) {
            form.setValue('handler', {
                code: defaultHandler.code,
                arguments: defaultHandler.args.map(arg => ({
                    name: arg.name,
                    value: getInitialConfigArgValue(arg),
                })),
            });
        }
    };

    const getFulfillableCount = (line: Order['lines'][number]): number => {
        // `tracksInventory` is resolved by the server (StockLevel, then variant, then Store), so
        // the dialog does not re-implement that resolution.
        const { tracksInventory, stockOnHand } = line.productVariant;
        const unfulfilledCount = getUnfulfilledCount(line);
        return tracksInventory ? Math.min(unfulfilledCount, stockOnHand) : unfulfilledCount;
    };

    const getUnfulfilledCount = (line: Order['lines'][number]): number => {
        const fulfilled =
            order.fulfillments
                ?.filter(f => f.state !== 'Cancelled')
                .map(f => f.lines)
                .flat()
                .filter(row => row.orderLineId === line.id)
                .reduce((sum, row) => sum + row.quantity, 0) ?? 0;
        return line.quantity - fulfilled;
    };

    const updateFulfillmentQuantity = (lineId: string, fulfillCount: number) => {
        setFulfillmentQuantities(prev => ({
            ...prev,
            [lineId]: { ...prev[lineId], fulfillCount },
        }));
    };

    const renderLineRow = (line: Order['lines'][number], isKitLine: boolean) => {
        const quantity = fulfillmentQuantities[line.id];
        if (!quantity || quantity.max <= 0) return null;

        return (
            <div
                key={line.id}
                className={`flex items-center justify-between p-3 border rounded-md ${isKitLine ? 'ms-6' : ''}`}
            >
                <div className="flex-1">
                    <div className="font-medium">{line.productVariant.name}</div>
                    <div className="text-sm text-muted-foreground">SKU: {line.productVariant.sku}</div>
                    <div className="text-sm text-muted-foreground">
                        <Trans>
                            {quantity.max} of {line.quantity} available to fulfill
                        </Trans>
                    </div>
                </div>
                <div className="flex items-center space-x-2">
                    <Label htmlFor={`quantity-${line.id}`}>
                        <Trans>Quantity</Trans>
                    </Label>
                    <Input
                        id={`quantity-${line.id}`}
                        type="number"
                        min="0"
                        max={quantity.max}
                        value={quantity.fulfillCount}
                        data-testid="fulfill-quantity"
                        onChange={e => {
                            const value = Number.parseInt(e.target.value) || 0;
                            updateFulfillmentQuantity(line.id, value);
                        }}
                        className="w-20"
                    />
                </div>
            </div>
        );
    };

    // The header of a kit. Its quantity fills the quantity of each of its lines, so that whole
    // kits are fulfilled. The lines can still be changed one by one.
    const renderKitRow = (group: Order['lineGroups'][number], lines: Array<Order['lines'][number]>) => {
        const maxKits = getAvailableKitUnits(lines, line => fulfillmentQuantities[line.id]?.max ?? 0);
        if (!lines.some(line => (fulfillmentQuantities[line.id]?.max ?? 0) > 0)) {
            return null;
        }
        const kits = getAvailableKitUnits(lines, line => fulfillmentQuantities[line.id]?.fulfillCount ?? 0);
        return (
            <div
                key={`kit-${group.id}`}
                className="flex items-center justify-between p-3 border rounded-md bg-muted/50"
                data-testid="fulfill-kit"
            >
                <div className="flex-1">
                    <div className="font-medium">
                        {group.name}{' '}
                        <span className="text-muted-foreground font-normal">
                            (<Trans>Kit</Trans>)
                        </span>
                    </div>
                    <div className="text-sm text-muted-foreground">SKU: {group.sku}</div>
                    <div className="text-sm text-muted-foreground">
                        <Trans>
                            {maxKits} of {group.quantity} kits available to fulfill
                        </Trans>
                    </div>
                </div>
                <div className="flex items-center space-x-2">
                    <Label htmlFor={`kit-quantity-${group.id}`}>
                        <Trans>Kits</Trans>
                    </Label>
                    <Input
                        id={`kit-quantity-${group.id}`}
                        type="number"
                        min="0"
                        max={maxKits}
                        value={kits}
                        data-testid="fulfill-kit-quantity"
                        onChange={e => {
                            const value = Math.min(Number.parseInt(e.target.value) || 0, maxKits);
                            const quantities = getKitLineQuantities(lines, value);
                            setFulfillmentQuantities(prev => {
                                const next = { ...prev };
                                for (const line of lines) {
                                    next[line.id] = { ...prev[line.id], fulfillCount: quantities[line.id] };
                                }
                                return next;
                            });
                        }}
                        className="w-20"
                    />
                </div>
            </div>
        );
    };

    const canSubmit = (): boolean => {
        const totalCount = Object.values(fulfillmentQuantities).reduce(
            (total, { fulfillCount }) => total + fulfillCount,
            0,
        );
        const fulfillmentQuantityIsValid = Object.values(fulfillmentQuantities).every(
            ({ fulfillCount, max }) => fulfillCount <= max && fulfillCount >= 0,
        );
        const formIsValid = form.formState.isValid;
        return formIsValid && totalCount > 0 && fulfillmentQuantityIsValid && handlerArgsValid;
    };

    const handleSubmit = async (data: FormData) => {
        setIsSubmitting(true);
        try {
            const lines = Object.entries(fulfillmentQuantities)
                .filter(([, { fulfillCount }]) => fulfillCount > 0)
                .map(([orderLineId, { fulfillCount }]) => ({
                    orderLineId,
                    quantity: fulfillCount,
                }));

            fulfillOrderMutation.mutate({
                input: {
                    lines,
                    handler: data.handler,
                },
            });
            setOpen(false);
            form.reset();
            setFulfillmentQuantities({});
        } catch (error) {
            toast(t`Failed to fulfill order`, {
                description: error instanceof Error ? error.message : 'Unknown error',
            });
        } finally {
            setIsSubmitting(false);
        }
    };

    const handleCancel = () => {
        form.reset();
        setFulfillmentQuantities({});
        setHandlerArgsValid(true);
        setOpen(false);
    };

    const handleOpen = () => {
        setOpen(true);
        // Initialize quantities after a short delay to ensure data is loaded
        setTimeout(initializeFulfillmentQuantities, 100);
    };

    const fulfillmentHandlers = fulfillmentHandlersData?.fulfillmentHandlers;
    const selectedHandler = fulfillmentHandlers?.find(h => h.code === form.watch('handler.code'));

    return (
        <>
            <Button
                onClick={e => {
                    e.stopPropagation();
                    handleOpen();
                }}
                className="mr-2"
            >
                <Trans>Fulfill order</Trans>
            </Button>
            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent size="xl" className="max-h-[90vh] overflow-hidden flex flex-col">
                    <DialogHeader>
                        <DialogTitle>
                            <Trans>Fulfill order</Trans>
                        </DialogTitle>
                        <DialogDescription>
                            <Trans>Select quantities to fulfill and configure the fulfillment handler</Trans>{' '}
                            {order.type === 'Aggregate' && (
                                <Trans>The items of a seller are fulfilled in the seller order.</Trans>
                            )}
                        </DialogDescription>
                    </DialogHeader>
                    <Form {...form}>
                        <form
                            onSubmit={e => {
                                e.stopPropagation();
                                form.handleSubmit(handleSubmit)(e);
                            }}
                            className="space-y-4 flex-1 overflow-hidden flex flex-col"
                        >
                            <div className="space-y-4 flex-1 overflow-y-auto">
                                <div className="font-medium">
                                    <Trans>Order lines</Trans>
                                </div>
                                {getOrderTableRows(order.lines, order.lineGroups).map(row => {
                                    if (row.type === 'kit') {
                                        return renderKitRow(row.group, row.lines);
                                    }
                                    return renderLineRow(row.line, row.type === 'kit-line');
                                })}
                            </div>

                            {selectedHandler && (
                                <FormFieldWrapper
                                    control={form.control}
                                    name="handler"
                                    label={<Trans>Fulfillment handler</Trans>}
                                    render={({ field }) => (
                                        <ConfigurableOperationInput
                                            operationDefinition={selectedHandler}
                                            value={
                                                field.value ?? { code: selectedHandler.code, arguments: [] }
                                            }
                                            onChange={field.onChange}
                                            readonly={false}
                                            removable={false}
                                            onValidityChange={setHandlerArgsValid}
                                        />
                                    )}
                                />
                            )}

                            <DialogFooter>
                                <Button type="button" variant="outline" onClick={handleCancel}>
                                    <Trans>Cancel</Trans>
                                </Button>
                                <Button type="submit" disabled={!canSubmit() || isSubmitting}>
                                    {isSubmitting ? (
                                        <Trans>Fulfilling...</Trans>
                                    ) : (
                                        <Trans>Fulfill order</Trans>
                                    )}
                                </Button>
                            </DialogFooter>
                        </form>
                    </Form>
                </DialogContent>
            </Dialog>
        </>
    );
}
