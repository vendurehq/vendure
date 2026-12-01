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
    orderLineFragment,
} from '../orders.graphql.js';
import type { ShippingMethodSelection } from '../utils/order-utils.js';

import { MoneyGrossNet } from './money-gross-net.js';
import { OrderLineCustomFieldsForm } from './order-line-custom-fields-form.js';
import { OrderTableTotals } from './order-table-totals.js';
import { ShippingMethodSelector } from './shipping-method-selector.js';

type OrderFragment = NonNullable<ResultOf<typeof orderDetailDocument>['order']>;

function QuantityCell({
    line,
    onAdjustLine,
    onRemoveLine,
}: {
    line: OrderLineFragment & { customFields?: Record<string, any> };
    onAdjustLine: OrderTableProps['onAdjustLine'];
    onRemoveLine: OrderTableProps['onRemoveLine'];
}) {
    const { t } = useLingui();
    const [localValue, setLocalValue] = useState<string>(String(line.quantity));

    // Sync local value when server state changes (e.g. after mutation completes)
    useEffect(() => {
        setLocalValue(String(line.quantity));
    }, [line.quantity]);

    const commitValue = (removeOnZero: boolean) => {
        const numValue = localValue === '' ? 0 : Number(localValue);
        if (numValue <= 0 || Number.isNaN(numValue)) {
            if (removeOnZero) {
                onRemoveLine({ lineId: line.id });
            } else {
                // Revert to the server value on blur
                setLocalValue(String(line.quantity));
            }
        } else if (numValue !== line.quantity) {
            onAdjustLine({ lineId: line.id, quantity: numValue, customFields: line.customFields });
        }
    };

    return (
        <div className="flex gap-2">
            <Input
                type="number"
                value={localValue}
                min={0}
                placeholder="0"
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
            <Button
                variant="outline"
                type="button"
                size="icon"
                onClick={() => onRemoveLine({ lineId: line.id })}
                aria-label={t`Remove ${line.productVariant.name}`}
            >
                <Trash2 />
            </Button>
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
type OrderLineFragment = ResultOf<typeof orderLineFragment>;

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
    onSetShippingMethod: (event: ShippingMethodSelection) => void;
    onApplyCouponCode: (event: { couponCode: string }) => void;
    onRemoveCouponCode: (event: { couponCode: string }) => void;
    displayTotals?: boolean;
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
    onSetShippingMethod,
    onApplyCouponCode,
    onRemoveCouponCode,
    displayTotals = true,
}: Readonly<OrderTableProps>) {
    const [columnVisibility, setColumnVisibility] = useState<VisibilityState>({});
    const { t } = useLingui();
    const currencyCode = order.currencyCode;
    const columns: Array<ColumnDef<OrderLineFragment & { customFields?: Record<string, any> }>> = useMemo(
        () => [
            {
                header: '',
                accessorKey: 'featuredAsset',
                cell: ({ row }) => {
                    const asset = row.original.featuredAsset;
                    const removing = row.original.quantity === 0;
                    return (
                        <VendureImage className={removing ? 'opacity-50' : ''} asset={asset} preset="tiny" />
                    );
                },
            },
            {
                header: t`Product`,
                accessorKey: 'productVariant.name',
                cell: ({ row }) => {
                    const value = row.original.productVariant.name;
                    const removing = row.original.quantity === 0;
                    return <div className={removing ? 'text-muted-foreground' : ''}>{value}</div>;
                },
            },
            {
                header: t`SKU`,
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
                header: t`Quantity`,
                accessorKey: 'quantity',
                cell: ({ row }) => (
                    <QuantityCell
                        line={row.original}
                        onAdjustLine={onAdjustLine}
                        onRemoveLine={onRemoveLine}
                    />
                ),
            },
            {
                header: () => <div className="text-end">{t`Total`}</div>,
                accessorKey: 'linePriceWithTax',
                cell: ({ row }) => {
                    const value = row.original.linePriceWithTax;
                    const netValue = row.original.linePrice;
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
        ],
        [],
    );

    const data = order.lines;

    const table = useReactTable({
        data,
        columns,
        getCoreRowModel: getCoreRowModel(),
        rowCount: data.length,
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
