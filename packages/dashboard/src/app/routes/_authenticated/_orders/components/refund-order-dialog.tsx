import { VendureImage } from '@/vdb/components/shared/vendure-image.js';
import { Alert, AlertDescription } from '@/vdb/components/ui/alert.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Checkbox } from '@/vdb/components/ui/checkbox.js';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/vdb/components/ui/dialog.js';
import { Input } from '@/vdb/components/ui/input.js';
import { Label } from '@/vdb/components/ui/label.js';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/vdb/components/ui/select.js';
import { Spinner } from '@/vdb/components/ui/spinner.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/vdb/components/ui/table.js';
import { useDynamicTranslations } from '@/vdb/hooks/use-dynamic-translations.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { forwardRef, useImperativeHandle, useState } from 'react';
import { uiConfig } from 'virtual:vendure-ui-config';

import { useRefundOrder } from '../hooks/use-refund-order.js';
import { getAvailableKitUnits, getOrderTableRows } from '../utils/order-line-groups.js';
import { Order } from '../utils/order-types.js';
import {
    getMaxRefundableQuantity,
    getRefundableQuantity,
    getShippingLineLabel,
    lineCanBeRefunded,
} from '../utils/order-utils.js';
import { getKitLineSelections, RefundTarget } from '../utils/refund-utils.js';

function RefundTargetRow({
    target,
    currencyCode,
    paymentOptions,
    toMajorUnits,
    toMinorUnits,
    onAmountChange,
    onSelectedChange,
    onPaymentChange,
    onArgsChange,
}: {
    target: RefundTarget;
    currencyCode: string;
    paymentOptions: Array<{ id: string; label: string; refundableAmount: number }>;
    toMajorUnits: (value: number) => number;
    toMinorUnits: (value: number) => number;
    onAmountChange: (targetId: string, amount: number, selected?: boolean) => void;
    onSelectedChange: (targetId: string, selected: boolean) => void;
    onPaymentChange: (targetId: string, paymentId: string) => void;
    onArgsChange: (targetId: string, args: Record<string, any> | undefined) => void;
}) {
    const { formatCurrency } = useLocalFormat();
    const Icon = target.icon;
    const ConfigComponent = target.component;
    const eligiblePayments = paymentOptions.filter(p => target.eligiblePaymentIds.includes(p.id));
    const selectedPayment = eligiblePayments.find(p => p.id === target.paymentId);
    // A destination which can draw on more than one Payment needs the administrator to say which,
    // since the refundable balance it consumes belongs to that specific Payment.
    const showPaymentPicker = target.type === 'destination' && eligiblePayments.length > 1;

    return (
        <div
            className="border rounded-md p-3 space-y-2"
            data-testid={`refund-target-${target.destinationCode ?? target.id}`}
        >
            <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                    <Checkbox
                        checked={target.selected}
                        onCheckedChange={checked => onSelectedChange(target.id, !!checked)}
                    />
                    {Icon && <Icon className="h-4 w-4 text-muted-foreground" />}
                    <div>
                        <div className="font-medium">{target.label}</div>
                        {selectedPayment && (
                            <div className="text-sm text-muted-foreground">
                                <Trans>Available</Trans>:{' '}
                                {formatCurrency(selectedPayment.refundableAmount, currencyCode)}
                            </div>
                        )}
                    </div>
                </div>
                <div className="flex items-center gap-2">
                    <Label className="text-sm">
                        <Trans>Amount</Trans>:
                    </Label>
                    <Input
                        type="number"
                        step={toMajorUnits(1)}
                        data-testid="refund-target-amount"
                        value={target.amountToRefund ? toMajorUnits(target.amountToRefund) : ''}
                        placeholder="0"
                        max={selectedPayment ? toMajorUnits(selectedPayment.refundableAmount) : undefined}
                        onChange={e => {
                            const amount = toMinorUnits(Number.parseFloat(e.target.value) || 0);
                            onAmountChange(target.id, amount, amount > 0);
                        }}
                        className="w-24"
                    />
                    <span className="text-muted-foreground text-sm">{currencyCode}</span>
                </div>
            </div>
            {showPaymentPicker && (
                <div className="flex items-center gap-2 pl-6">
                    <Label className="text-sm text-muted-foreground">
                        <Trans>Draw from</Trans>:
                    </Label>
                    <Select
                        value={target.paymentId}
                        items={Object.fromEntries(
                            eligiblePayments.map(payment => [
                                payment.id,
                                `${payment.label} (${formatCurrency(payment.refundableAmount, currencyCode)})`,
                            ]),
                        )}
                        onValueChange={value => value && onPaymentChange(target.id, value)}
                    >
                        <SelectTrigger
                            className="w-64"
                            data-testid={`refund-target-payment-${target.destinationCode ?? target.id}`}
                        >
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            {eligiblePayments.map(payment => (
                                <SelectItem key={payment.id} value={payment.id}>
                                    {payment.label} ({formatCurrency(payment.refundableAmount, currencyCode)})
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </div>
            )}
            {target.selected && ConfigComponent && (
                <div
                    className="pl-6"
                    data-testid={`refund-target-config-${target.destinationCode ?? target.id}`}
                >
                    <ConfigComponent
                        amount={target.amountToRefund}
                        paymentId={target.paymentId}
                        currencyCode={currencyCode}
                        value={target.args}
                        onChange={(args: Record<string, any> | undefined) => onArgsChange(target.id, args)}
                    />
                </div>
            )}
        </div>
    );
}

interface RefundOrderDialogProps {
    readonly order: Order;
    readonly onSuccess?: () => void;
}

export interface RefundOrderDialogRef {
    open: () => void;
}

export const RefundOrderDialog = forwardRef<RefundOrderDialogRef, RefundOrderDialogProps>(
    function RefundOrderDialog({ order, onSuccess }, ref) {
        const { t } = useLingui();
        const { getTranslatedRefundReason } = useDynamicTranslations();
        const { formatCurrency, toMajorUnits, toMinorUnits } = useLocalFormat();
        const [open, setOpen] = useState(false);

        const refund = useRefundOrder(order, () => {
            setOpen(false);
            onSuccess?.();
        });

        useImperativeHandle(ref, () => ({
            open: () => {
                refund.resetState();
                setOpen(true);
            },
        }));

        const { refundReasons } = uiConfig.orders;

        const handleClose = () => {
            setOpen(false);
        };

        const renderLineRow = (line: Order['lines'][number], isKitLine: boolean) => {
            const canRefund = lineCanBeRefunded(order, line);
            const maxRefundable = getMaxRefundableQuantity(order, line);
            const refundableQuantity = getRefundableQuantity(line);
            const selection = refund.lineSelections[line.id];

            if (!canRefund) return null;

            return (
                <TableRow key={line.id} data-testid={isKitLine ? 'refund-kit-line' : undefined}>
                    <TableCell>
                        <VendureImage
                            asset={line.featuredAsset}
                            preset="tiny"
                            className="w-10 h-10 object-cover"
                        />
                    </TableCell>
                    <TableCell className={isKitLine ? 'whitespace-normal ps-8' : 'whitespace-normal'}>
                        <div className={isKitLine ? 'text-muted-foreground' : 'font-medium'}>
                            {line.productVariant.name}
                        </div>
                        <div className="text-muted-foreground text-xs">
                            <Trans>SKU:</Trans> {line.productVariant.sku}
                        </div>
                    </TableCell>
                    <TableCell className="text-end">
                        {formatCurrency(line.proratedUnitPriceWithTax, order.currencyCode)}
                    </TableCell>
                    <TableCell className="whitespace-normal text-center">
                        {refundableQuantity}
                        {maxRefundable < refundableQuantity && (
                            <div className="text-xs text-muted-foreground">
                                <Trans>({maxRefundable} refundable)</Trans>
                            </div>
                        )}
                    </TableCell>
                    {isKitLine ? (
                        <>
                            <TableCell className="text-center text-muted-foreground">
                                {selection?.quantity || 0}
                            </TableCell>
                            <TableCell />
                        </>
                    ) : (
                        <>
                            <TableCell className="text-center">
                                <Input
                                    type="number"
                                    min={0}
                                    max={maxRefundable}
                                    value={selection?.quantity || ''}
                                    placeholder="0"
                                    data-testid="refund-quantity"
                                    onChange={e => {
                                        const value = Math.min(
                                            Math.max(0, Number.parseInt(e.target.value, 10) || 0),
                                            maxRefundable,
                                        );
                                        refund.onRefundQuantityChange(line.id, value);
                                    }}
                                    className="w-20 text-right"
                                />
                            </TableCell>
                            <TableCell className="text-center">
                                <div className="flex items-center justify-center">
                                    <Checkbox
                                        checked={selection?.cancel ?? false}
                                        disabled={!selection?.quantity}
                                        onCheckedChange={checked => refund.onCancelChange(line.id, !!checked)}
                                    />
                                </div>
                            </TableCell>
                        </>
                    )}
                </TableRow>
            );
        };

        // A kit is refunded and cancelled by whole kits: its quantity sets the quantity of each of
        // its lines.
        const renderKitRow = (group: Order['lineGroups'][number], lines: Array<Order['lines'][number]>) => {
            if (!lines.some(line => lineCanBeRefunded(order, line))) {
                return null;
            }
            const maxRefundable = (line: Order['lines'][number]) => getMaxRefundableQuantity(order, line);
            const maxKits = getAvailableKitUnits(lines, maxRefundable);
            const selectedKits = getAvailableKitUnits(
                lines,
                line => refund.lineSelections[line.id]?.quantity ?? 0,
            );
            const cancel = lines.every(line => refund.lineSelections[line.id]?.cancel);
            return (
                <TableRow key={`kit-${group.id}`} data-testid="refund-kit">
                    <TableCell>
                        <VendureImage
                            asset={group.featuredAsset}
                            preset="tiny"
                            className="w-10 h-10 object-cover"
                        />
                    </TableCell>
                    <TableCell className="whitespace-normal">
                        <div className="font-medium">
                            {group.name}{' '}
                            <span className="text-muted-foreground font-normal">
                                (<Trans>Kit</Trans>)
                            </span>
                        </div>
                        <div className="text-muted-foreground text-xs">
                            <Trans>SKU:</Trans> {group.sku}
                        </div>
                    </TableCell>
                    <TableCell className="text-end">
                        {formatCurrency(group.unitPriceWithTax, order.currencyCode)}
                    </TableCell>
                    <TableCell className="whitespace-normal text-center">
                        {group.quantity}
                        {maxKits < group.quantity && (
                            <div className="text-xs text-muted-foreground">
                                <Trans>({maxKits} refundable)</Trans>
                            </div>
                        )}
                    </TableCell>
                    <TableCell className="text-center">
                        <Input
                            type="number"
                            min={0}
                            max={maxKits}
                            value={selectedKits || ''}
                            placeholder="0"
                            data-testid="refund-kit-quantity"
                            onChange={e => {
                                const kits = Math.min(
                                    Math.max(0, Number.parseInt(e.target.value, 10) || 0),
                                    maxKits,
                                );
                                // Like a line, a kit is cancelled by default when it is first selected
                                const cancelKits = selectedKits === 0 ? true : cancel;
                                refund.onLineSelectionsChange(
                                    getKitLineSelections(lines, kits, cancelKits, maxRefundable),
                                );
                            }}
                            className="w-20 text-right"
                        />
                    </TableCell>
                    <TableCell className="text-center">
                        <div className="flex items-center justify-center">
                            <Checkbox
                                checked={selectedKits > 0 && cancel}
                                disabled={!selectedKits}
                                onCheckedChange={checked =>
                                    refund.onLineSelectionsChange(
                                        getKitLineSelections(lines, selectedKits, !!checked, maxRefundable),
                                    )
                                }
                            />
                        </div>
                    </TableCell>
                </TableRow>
            );
        };

        const remaining = refund.refundTotal - refund.amountToRefundTotal;

        const renderTargetRows = (type: RefundTarget['type']) =>
            refund.refundTargets
                .filter(rt => rt.type === type)
                .map(target => (
                    <RefundTargetRow
                        key={target.id}
                        target={target}
                        currencyCode={order.currencyCode}
                        paymentOptions={refund.paymentOptions}
                        toMajorUnits={toMajorUnits}
                        toMinorUnits={toMinorUnits}
                        onAmountChange={refund.onTargetAmountChange}
                        onSelectedChange={refund.onTargetSelected}
                        onPaymentChange={refund.onTargetPaymentChange}
                        onArgsChange={refund.onTargetArgsChange}
                    />
                ));

        return (
            <Dialog open={open} onOpenChange={setOpen}>
                <DialogContent size="xl" className="max-h-[90vh] overflow-y-auto">
                    <DialogHeader>
                        <DialogTitle>
                            <Trans>Refund order</Trans>
                        </DialogTitle>
                        <DialogDescription>
                            <Trans>
                                Select items to refund. Items with “Cancel items” checked are also cancelled
                                and returned to available stock.
                            </Trans>{' '}
                            {order.type === 'Aggregate' && (
                                <Trans>Refund the items of a seller in the seller order.</Trans>
                            )}
                        </DialogDescription>
                    </DialogHeader>

                    <div className="space-y-6">
                        {/* Order Lines Table */}
                        <div className="space-y-2">
                            <h3 className="text-style-card-title">
                                <Trans>Order lines</Trans>
                            </h3>
                            <Table>
                                <TableHeader>
                                    <TableRow>
                                        <TableHead className="w-16">
                                            <Trans>Image</Trans>
                                        </TableHead>
                                        <TableHead>
                                            <Trans>Product</Trans>
                                        </TableHead>
                                        <TableHead className="text-end">
                                            <Trans>Unit price</Trans>
                                        </TableHead>
                                        <TableHead className="text-center">
                                            <Trans>Qty</Trans>
                                        </TableHead>
                                        <TableHead className="w-24 text-center">
                                            <Trans>Refund</Trans>
                                        </TableHead>
                                        <TableHead className="text-center">
                                            <Trans>Cancel items</Trans>
                                        </TableHead>
                                    </TableRow>
                                </TableHeader>
                                <TableBody>
                                    {getOrderTableRows(order.lines, order.lineGroups).map(row => {
                                        if (row.type === 'kit') {
                                            return renderKitRow(row.group, row.lines);
                                        }
                                        return renderLineRow(row.line, row.type === 'kit-line');
                                    })}
                                </TableBody>
                            </Table>
                        </div>

                        {/* Shipping Refund */}
                        {order.shippingLines.length > 0 && (
                            <div className="space-y-2">
                                <h3 className="text-style-card-title">
                                    <Trans>Shipping</Trans>
                                </h3>
                                <div className="space-y-2">
                                    {order.shippingLines.map(shippingLine => (
                                        <div key={shippingLine.id} className="flex items-center gap-2">
                                            <Checkbox
                                                checked={refund.refundShippingLineIds.includes(
                                                    shippingLine.id,
                                                )}
                                                onCheckedChange={() =>
                                                    refund.toggleShippingRefund(shippingLine.id)
                                                }
                                            />
                                            <Label className="font-normal">
                                                <Trans>Refund shipping</Trans>:{' '}
                                                {getShippingLineLabel(shippingLine)} -{' '}
                                                {formatCurrency(
                                                    shippingLine.discountedPriceWithTax,
                                                    order.currencyCode,
                                                )}
                                            </Label>
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}

                        {/* Reason Selection */}
                        <div className="space-y-2">
                            <h3 className="text-style-card-title">
                                <Trans>Reason</Trans>
                            </h3>
                            <Select
                                items={Object.fromEntries(
                                    refundReasons.map(r => [r.value, getTranslatedRefundReason(r.label)]),
                                )}
                                value={refund.selectedReason}
                                onValueChange={value => {
                                    if (value != null) refund.setSelectedReason(value);
                                }}
                            >
                                <SelectTrigger className="w-full">
                                    <SelectValue placeholder={t`Select a reason...`} />
                                </SelectTrigger>
                                <SelectContent>
                                    {refundReasons.map(reasonOption => (
                                        <SelectItem key={reasonOption.value} value={reasonOption.value}>
                                            {getTranslatedRefundReason(reasonOption.label)}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                            {refund.selectedReason === 'other' && (
                                <Input
                                    placeholder={t`Enter custom reason...`}
                                    value={refund.customReason}
                                    onChange={e => refund.setCustomReason(e.target.value)}
                                    className="mt-2"
                                />
                            )}
                        </div>

                        {/* Refund Total */}
                        <div className="space-y-2">
                            <div className="flex items-center gap-2">
                                <h3 className="text-style-card-title">
                                    <Trans>Refund total</Trans>
                                </h3>
                                <div className="flex items-center gap-2">
                                    <Checkbox
                                        checked={refund.manuallySetRefundTotal}
                                        onCheckedChange={checked =>
                                            refund.setManuallySetRefundTotal(!!checked)
                                        }
                                    />
                                    <Label className="font-normal text-sm text-muted-foreground">
                                        <Trans>Override</Trans>
                                    </Label>
                                </div>
                            </div>
                            <div className="flex items-center gap-2">
                                <Input
                                    type="number"
                                    step={toMajorUnits(1)}
                                    value={refund.refundTotal ? toMajorUnits(refund.refundTotal) : ''}
                                    placeholder="0"
                                    onChange={e =>
                                        refund.onManualRefundTotalChange(
                                            toMinorUnits(Number.parseFloat(e.target.value) || 0),
                                        )
                                    }
                                    disabled={!refund.manuallySetRefundTotal}
                                    className="w-32"
                                />
                                {refund.isCalculating && <Spinner />}
                                <span className="text-muted-foreground">{order.currencyCode}</span>
                                <span className="text-muted-foreground text-sm">
                                    <Trans>
                                        (max:{' '}
                                        {formatCurrency(refund.totalRefundableAmount, order.currencyCode)})
                                    </Trans>
                                </span>
                            </div>
                        </div>

                        {/* Payment methods */}
                        <div className="space-y-2">
                            <h3 className="text-style-card-title">
                                <Trans>Payment methods</Trans>
                            </h3>
                            <div className="space-y-3">{renderTargetRows('payment')}</div>
                        </div>

                        {/* Refund destinations */}
                        {refund.refundTargets.some(rt => rt.type === 'destination') && (
                            <div className="space-y-2">
                                <h3 className="text-style-card-title">
                                    <Trans>Other refund destinations</Trans>
                                </h3>
                                <div className="space-y-3">{renderTargetRows('destination')}</div>
                            </div>
                        )}

                        {/* Allocation summary */}
                        {refund.refundTotal > 0 && (
                            <div
                                className={`text-sm flex justify-between px-1 ${remaining === 0 ? 'text-muted-foreground' : 'text-destructive font-medium'}`}
                            >
                                <span>
                                    <Trans>Allocated</Trans>:{' '}
                                    {formatCurrency(refund.amountToRefundTotal, order.currencyCode)}
                                    {' / '}
                                    {formatCurrency(refund.refundTotal, order.currencyCode)}
                                </span>
                                {remaining !== 0 && (
                                    <span>
                                        <Trans>Remaining</Trans>:{' '}
                                        {formatCurrency(remaining, order.currencyCode)}
                                    </span>
                                )}
                            </div>
                        )}

                        {/* Validation Errors */}
                        {refund.validationErrors.length > 0 && (
                            <div className="space-y-2">
                                {refund.validationErrors.map(error => (
                                    <Alert key={error} tone="critical">
                                        <AlertDescription>{error}</AlertDescription>
                                    </Alert>
                                ))}
                            </div>
                        )}
                    </div>

                    <DialogFooter>
                        <Button variant="outline" onClick={handleClose} disabled={refund.isSubmitting}>
                            <Trans>Cancel</Trans>
                        </Button>
                        <Button
                            onClick={() => void refund.handleSubmit()}
                            disabled={!refund.canSubmit || refund.isSubmitting}
                        >
                            {refund.isSubmitting ? (
                                <Trans>Processing...</Trans>
                            ) : (
                                <Trans>Refund {formatCurrency(refund.refundTotal, order.currencyCode)}</Trans>
                            )}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        );
    },
);
