import { SingleRelationInput } from '@/vdb/components/data-input/relation-input.js';
import { ProductVariantSelector } from '@/vdb/components/shared/product-variant-selector.js';
import { VendureImage } from '@/vdb/components/shared/vendure-image.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Input } from '@/vdb/components/ui/input.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/vdb/components/ui/table.js';
import { ResultOf } from '@/vdb/graphql/graphql.js';
import { Trans, useLingui } from '@lingui/react/macro';
import {
    ColumnDef,
    flexRender,
    getCoreRowModel,
    useReactTable,
    VisibilityState,
} from '@tanstack/react-table';
import { Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import {
    couponCodeSelectorPromotionListDocument,
    draftOrderEligibleShippingMethodsDocument,
    orderDetailDocument,
} from '../orders.graphql.js';
import type { ShippingMethodSelection } from '../utils/order-utils.js';

import { MoneyGrossNet } from './money-gross-net.js';
import { OrderCharges } from './order-charges.js';
import { getOrderTableRowData, OrderTableRowData, renderKitProductCell } from './order-kit-rows.js';
import { OrderLineCustomFieldsForm } from './order-line-custom-fields-form.js';
import { OrderTableTotals } from './order-table-totals.js';
import { ShippingMethodSelector } from './shipping-method-selector.js';

type OrderFragment = NonNullable<ResultOf<typeof orderDetailDocument>['order']>;

type EditOrderTableRow = OrderTableRowData & {
    customFields?: Record<string, any>;
    /** The quantity differs from the saved order, so the stored total is out of date */
    isTotalPending?: boolean;
};

/**
 * The quantity input and remove button of a row. A quantity of 0 removes the row on Enter, and is
 * reverted on blur.
 */
function QuantityInput({
    quantity,
    onAdjust,
    onRemove,
    quantityLabel,
    removeLabel,
}: Readonly<{
    quantity: number;
    onAdjust: (quantity: number) => void;
    onRemove: () => void;
    quantityLabel: string;
    removeLabel: string;
}>) {
    const [localValue, setLocalValue] = useState<string>(String(quantity));

    // Sync local value when server state changes (e.g. after mutation completes)
    useEffect(() => {
        setLocalValue(String(quantity));
    }, [quantity]);

    const commitValue = (removeOnZero: boolean) => {
        const numValue = localValue === '' ? 0 : Number(localValue);
        if (numValue <= 0 || Number.isNaN(numValue)) {
            if (removeOnZero) {
                onRemove();
            } else {
                // Revert to the server value on blur
                setLocalValue(String(quantity));
            }
        } else if (numValue !== quantity) {
            onAdjust(numValue);
        }
    };

    return (
        <>
            <Input
                type="number"
                value={localValue}
                min={0}
                placeholder="0"
                className="min-w-20"
                aria-label={quantityLabel}
                data-testid="order-line-quantity"
                onChange={e => setLocalValue(e.target.value)}
                onKeyDown={e => {
                    if (e.key === 'Enter') {
                        e.preventDefault();
                        commitValue(true);
                    }
                }}
                onBlur={() => commitValue(false)}
            />
            <Button variant="outline" type="button" size="icon" onClick={onRemove} aria-label={removeLabel}>
                <Trash2 />
            </Button>
        </>
    );
}

function QuantityCell({
    line,
    onAdjustLine,
    onRemoveLine,
    onAdjustLineGroup,
}: {
    line: EditOrderTableRow;
    onAdjustLine: OrderTableProps['onAdjustLine'];
    onRemoveLine: OrderTableProps['onRemoveLine'];
    onAdjustLineGroup: OrderTableProps['onAdjustLineGroup'];
}) {
    const { t } = useLingui();
    const { kitGroup } = line;
    if (kitGroup) {
        // A kit changes as a whole: its lines change with it
        return (
            <div className="flex gap-2" data-testid="order-kit-quantity">
                <QuantityInput
                    quantity={kitGroup.quantity}
                    onAdjust={quantity => onAdjustLineGroup({ groupId: kitGroup.id, quantity })}
                    onRemove={() => onAdjustLineGroup({ groupId: kitGroup.id, quantity: 0 })}
                    quantityLabel={t`Quantity (${kitGroup.name})`}
                    removeLabel={t`Remove ${kitGroup.name}`}
                />
            </div>
        );
    }
    if (line.isKitLine) {
        return <div className="text-muted-foreground px-3">{line.quantity}</div>;
    }
    return (
        <div className="flex gap-2">
            <QuantityInput
                quantity={line.quantity}
                onAdjust={quantity =>
                    onAdjustLine({ lineId: line.id, quantity, customFields: line.customFields })
                }
                onRemove={() => onRemoveLine({ lineId: line.id })}
                quantityLabel={t`Quantity (${line.productVariant.name})`}
                removeLabel={t`Remove ${line.productVariant.name}`}
            />
            {line.customFields && (
                <OrderLineCustomFieldsForm
                    onUpdate={customFields => {
                        onAdjustLine({
                            lineId: line.id,
                            quantity: line.quantity,
                            customFields,
                        });
                    }}
                    value={line.customFields}
                />
            )}
        </div>
    );
}

/** The callbacks of a quantity cell. The table passes the current ones in its `meta`. */
type QuantityCallbacks = Pick<OrderTableProps, 'onAdjustLine' | 'onRemoveLine' | 'onAdjustLineGroup'>;

type ShippingMethodQuote = ResultOf<
    typeof draftOrderEligibleShippingMethodsDocument
>['eligibleShippingMethodsForDraftOrder'][number];

export interface OrderTableProps {
    order: OrderFragment;
    eligibleShippingMethods: ShippingMethodQuote[];
    /** The request for the eligible shipping methods is running and has no answer yet */
    isLoadingShippingMethods?: boolean;
    /** The request for the eligible shipping methods failed */
    shippingMethodsError?: Error | null;
    onRetryShippingMethods?: () => void;
    onAddItem: (variant: {
        productVariantId: string;
        productVariantName: string;
        sku: string;
        productAsset: any;
        price?: any;
        priceWithTax?: any;
    }) => void;
    onAdjustLine: (event: {
        lineId: string;
        quantity: number;
        customFields: Record<string, any> | undefined;
    }) => void;
    onRemoveLine: (event: { lineId: string }) => void;
    /** Sets the quantity of a kit. A quantity of 0 removes it. */
    onAdjustLineGroup: (event: { groupId: string; quantity: number }) => void;
    onSetShippingMethod: (event: ShippingMethodSelection) => void;
    onApplyCouponCode: (event: { couponCode: string }) => void;
    onRemoveCouponCode: (event: { couponCode: string }) => void;
    displayTotals?: boolean;
    /**
     * The saved order, when `order` holds unsaved quantities. The total of a saved line or kit
     * whose quantity differs from it waits for the preview, since only the server can price it.
     */
    savedOrder?: Pick<OrderFragment, 'lines' | 'lineGroups'>;
}

export function EditOrderTable({
    order,
    eligibleShippingMethods,
    isLoadingShippingMethods,
    shippingMethodsError,
    onRetryShippingMethods,
    onAddItem,
    onAdjustLine,
    onRemoveLine,
    onAdjustLineGroup,
    onSetShippingMethod,
    onApplyCouponCode,
    onRemoveCouponCode,
    displayTotals = true,
    savedOrder,
}: Readonly<OrderTableProps>) {
    const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
    const { t } = useLingui();
    const currencyCode = order.currencyCode;
    // The columns are created once, so that a cell keeps its state (such as an edited quantity).
    // A header translates when it renders, so it follows a language change. A quantity cell takes
    // its callbacks from the table meta, so it uses the current ones after the order is refreshed.
    const columns: Array<ColumnDef<EditOrderTableRow>> = useMemo(
        () => [
            {
                header: '',
                accessorKey: 'featuredAsset',
                cell: ({ row }) => {
                    const asset = row.original.featuredAsset;
                    const removing = row.original.quantity === 0;
                    return (
                        <div className={row.original.isKitLine ? 'ps-6' : undefined}>
                            <VendureImage
                                className={removing ? 'opacity-50' : ''}
                                asset={asset}
                                preset="tiny"
                            />
                        </div>
                    );
                },
            },
            {
                header: () => t`Product`,
                accessorKey: 'productVariant.name',
                cell: ({ row }) => {
                    const kitCell = renderKitProductCell(row.original, { link: false, showSku: false });
                    if (kitCell) {
                        return kitCell;
                    }
                    const value = row.original.productVariant.name;
                    const removing = row.original.quantity === 0;
                    return <div className={removing ? 'text-muted-foreground' : ''}>{value}</div>;
                },
            },
            {
                header: () => t`SKU`,
                accessorKey: 'productVariant.sku',
            },
            {
                header: () => <div className="text-end">{t`Unit price`}</div>,
                accessorKey: 'unitPriceWithTax',
                cell: ({ row }) => {
                    const value = row.original.unitPriceWithTax;
                    const netValue = row.original.unitPrice;
                    return (
                        <div className="text-end">
                            <MoneyGrossNet
                                priceWithTax={value}
                                price={netValue}
                                currencyCode={currencyCode}
                            />
                        </div>
                    );
                },
            },
            {
                header: () => t`Quantity`,
                accessorKey: 'quantity',
                // The meta is written below, where `satisfies QuantityCallbacks` checks it
                cell: ({ row, table }) => (
                    <QuantityCell line={row.original} {...(table.options.meta as QuantityCallbacks)} />
                ),
            },
            {
                header: () => <div className="text-end">{t`Total`}</div>,
                accessorKey: 'linePriceWithTax',
                cell: ({ row }) => {
                    if (row.original.isTotalPending) {
                        return <div className="text-end text-muted-foreground">{t`Pending preview`}</div>;
                    }
                    const value = row.original.linePriceWithTax;
                    const netValue = row.original.linePrice;
                    return (
                        <div className="text-end">
                            <MoneyGrossNet
                                priceWithTax={value}
                                price={netValue}
                                currencyCode={currencyCode}
                            />
                            <OrderCharges charges={row.original.charges} currencyCode={currencyCode} />
                        </div>
                    );
                },
            },
        ],
        [],
    );

    const data = useMemo((): EditOrderTableRow[] => {
        const rows = getOrderTableRowData(order.lines, order.lineGroups);
        if (!savedOrder) {
            return rows;
        }
        const savedLineQuantities = new Map(savedOrder.lines.map(line => [line.id, line.quantity]));
        const savedGroupQuantities = new Map(savedOrder.lineGroups?.map(group => [group.id, group.quantity]));
        return rows.map(row => {
            // A kit header has the ID of its group. A line which is not saved yet has no saved total.
            const savedQuantity = row.kitGroup
                ? savedGroupQuantities.get(row.kitGroup.id)
                : savedLineQuantities.get(row.id);
            const isTotalPending = savedQuantity != null && savedQuantity !== row.quantity;
            return isTotalPending ? { ...row, isTotalPending } : row;
        });
    }, [order, savedOrder]);

    const table = useReactTable({
        data,
        columns,
        getCoreRowModel: getCoreRowModel(),
        rowCount: data.length,
        meta: { onAdjustLine, onRemoveLine, onAdjustLineGroup } satisfies QuantityCallbacks,
        onColumnVisibilityChange: setColumnVisibility,
        state: {
            columnVisibility,
        },
    });

    return (
        <div className="w-full">
            <div className="">
                <Table>
                    <TableHeader>
                        {table.getHeaderGroups().map(headerGroup => (
                            <TableRow key={headerGroup.id}>
                                {headerGroup.headers.map(header => {
                                    return (
                                        <TableHead key={header.id}>
                                            {header.isPlaceholder
                                                ? null
                                                : flexRender(
                                                      header.column.columnDef.header,
                                                      header.getContext(),
                                                  )}
                                        </TableHead>
                                    );
                                })}
                            </TableRow>
                        ))}
                    </TableHeader>
                    <TableBody>
                        {table.getRowModel().rows?.length
                            ? table.getRowModel().rows.map(row => (
                                  <TableRow key={row.id} data-state={row.getIsSelected() && 'selected'}>
                                      {row.getVisibleCells().map(cell => (
                                          <TableCell key={cell.id}>
                                              {flexRender(cell.column.columnDef.cell, cell.getContext())}
                                          </TableCell>
                                      ))}
                                  </TableRow>
                              ))
                            : null}
                        <TableRow>
                            <TableCell colSpan={columns.length}>
                                <div className="my-4 flex justify-center">
                                    <div className="max-w-lg">
                                        <ProductVariantSelector onProductVariantSelect={onAddItem} />
                                    </div>
                                </div>
                            </TableCell>
                        </TableRow>
                        <TableRow>
                            <TableCell colSpan={columns.length}>
                                <ShippingMethodSelector
                                    eligibleShippingMethods={eligibleShippingMethods}
                                    isLoading={isLoadingShippingMethods}
                                    error={shippingMethodsError}
                                    onRetry={onRetryShippingMethods}
                                    selectedShippingMethodId={order.shippingLines?.[0]?.shippingMethod?.id}
                                    selectedShippingOptionCode={order.shippingLines?.[0]?.shippingOptionCode}
                                    currencyCode={currencyCode}
                                    onSelect={onSetShippingMethod}
                                />
                            </TableCell>
                        </TableRow>
                        <TableRow>
                            <TableCell colSpan={columns.length}>
                                <div className="flex gap-4">
                                    {order.couponCodes?.length > 0 && (
                                        <div className="flex flex-wrap gap-2">
                                            {order.couponCodes.map(name => (
                                                <div
                                                    key={name}
                                                    className="flex items-center gap-2 px-3 py-1 text-sm border rounded-md"
                                                >
                                                    <span>{name}</span>
                                                    <Button
                                                        type="button"
                                                        variant="ghost"
                                                        size="icon-xs"
                                                        aria-label={t`Remove ${name}`}
                                                        onClick={() =>
                                                            onRemoveCouponCode({ couponCode: name })
                                                        }
                                                    >
                                                        <Trash2 className="size-4" />
                                                    </Button>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                    <SingleRelationInput
                                        config={{
                                            listQuery: couponCodeSelectorPromotionListDocument,
                                            idKey: 'couponCode',
                                            labelKey: 'couponCode',
                                            placeholder: 'Search coupon codes...',
                                            label: (item: any) => `${item.couponCode} (${item.name})`,
                                        }}
                                        value={''}
                                        selectorLabel={<Trans>Add coupon code</Trans>}
                                        onBlur={() => {}}
                                        name={'couponCode'}
                                        ref={() => {}}
                                        onChange={code => onApplyCouponCode({ couponCode: code })}
                                    />
                                </div>
                            </TableCell>
                        </TableRow>
                        {displayTotals && <OrderTableTotals order={order} columnCount={columns.length} />}
                    </TableBody>
                </Table>
            </div>
        </div>
    );
}
