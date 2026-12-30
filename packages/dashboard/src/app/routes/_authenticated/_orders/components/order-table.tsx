import { JsonViewer } from '@/vdb/components/data-display/json-viewer.js';
import { Money } from '@/vdb/components/data-display/money.js';
import { getColumnVisibility } from '@/vdb/components/data-table/data-table-utils.js';
import { DataTable } from '@/vdb/components/data-table/data-table.js';
import { useGeneratedColumns } from '@/vdb/components/data-table/use-generated-columns.js';
import { VendureImage } from '@/vdb/components/shared/vendure-image.js';
import { Button } from '@/vdb/components/ui/button.js';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/vdb/components/ui/dropdown-menu.js';
import { addCustomFields } from '@/vdb/framework/document-introspection/add-custom-fields.js';
import { getFieldsFromDocumentNode } from '@/vdb/framework/document-introspection/get-document-structure.js';
import { ResultOf } from '@/vdb/graphql/graphql.js';
import { useUserSettings } from '@/vdb/hooks/use-user-settings.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { Ellipsis } from 'lucide-react';
import { Fragment, ReactNode, useMemo } from 'react';

import { VariantLink } from '../../../../common/variant-link.js';
import { orderDetailDocument, orderLineFragment } from '../orders.graphql.js';
import { getDefaultOrderTableColumns } from '../utils/order-utils.js';

import { MoneyGrossNet } from './money-gross-net.js';
import { OrderCharges } from './order-charges.js';
import { getOrderTableRowData, renderKitProductCell } from './order-kit-rows.js';
import { OrderTableTotals } from './order-table-totals.js';

type OrderFragment = NonNullable<ResultOf<typeof orderDetailDocument>['order']>;
type OrderLineFragment = ResultOf<typeof orderLineFragment>;

export interface OrderTableProps {
    order: OrderFragment;
    pageId: string;
}

// Numbers align to the end of their column, header included.
function NumericCell({ children }: Readonly<{ children: ReactNode }>) {
    return <div className="text-end">{children}</div>;
}

// Factory function to create customizeColumns with inline components
function FulfillmentLinesMenu({ fulfillmentLines }: Readonly<{ fulfillmentLines: unknown }>) {
    const { t } = useLingui();
    return (
        <DropdownMenu>
            <DropdownMenuTrigger
                render={<Button variant="ghost" size="icon" aria-label={t`Show fulfillment lines`} />}
            >
                <Ellipsis />
            </DropdownMenuTrigger>
            <DropdownMenuContent>
                <JsonViewer data={fulfillmentLines} viewOnly rootFontSize={12} />
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

function createCustomizeColumns(currencyCode: string, sellerNames: Map<string, string>) {
    return {
        sellerId: {
            header: () => <Trans>Seller</Trans>,
            cell: ({ row }: { row: any }) => sellerNames.get(row.original.sellerId) ?? null,
        },
        featuredAsset: {
            header: () => <Trans>Image</Trans>,
            accessorKey: 'featuredAsset',
            cell: ({ row }: { row: any }) => {
                const asset = row.original.featuredAsset;
                const fallbackAsset =
                    row.original.productVariant?.featuredAsset ??
                    row.original.productVariant?.product?.featuredAsset;
                return (
                    <div className={row.original.isKitLine ? 'ps-6' : undefined}>
                        <VendureImage asset={asset ?? fallbackAsset} preset="tiny" />
                    </div>
                );
            },
        },
        productVariant: {
            header: () => <Trans>Product</Trans>,
            cell: ({ row }: { row: any }) => {
                const kitCell = renderKitProductCell(row.original, { link: true, showSku: true });
                if (kitCell) {
                    return kitCell;
                }
                return <VariantLink variant={row.original.productVariant} />;
            },
        },
        unitPriceWithTax: {
            header: () => (
                <NumericCell>
                    <Trans>Unit price</Trans>
                </NumericCell>
            ),
            accessorKey: 'unitPriceWithTax',
            cell: ({ row }: { row: any }) => {
                const value = row.original.unitPriceWithTax;
                const netValue = row.original.unitPrice;
                return (
                    <NumericCell>
                        <MoneyGrossNet priceWithTax={value} price={netValue} currencyCode={currencyCode} />
                    </NumericCell>
                );
            },
        },
        fulfillmentLines: {
            cell: ({ row }: { row: any }) => (
                <FulfillmentLinesMenu fulfillmentLines={row.original.fulfillmentLines} />
            ),
        },
        quantity: {
            header: () => (
                <NumericCell>
                    <Trans>Quantity</Trans>
                </NumericCell>
            ),
            accessorKey: 'quantity',
            cell: ({ row }: { row: any }) => (
                <NumericCell>
                    <span className="tabular-nums">{row.original.quantity}</span>
                </NumericCell>
            ),
        },
        unitPrice: {
            cell: ({ row }: { row: any }) => (
                <NumericCell>
                    <Money currency={currencyCode} value={row.original.unitPrice} />
                </NumericCell>
            ),
        },
        proratedUnitPrice: {
            cell: ({ row }: { row: any }) => (
                <NumericCell>
                    <Money currency={currencyCode} value={row.original.proratedUnitPrice} />
                </NumericCell>
            ),
        },
        proratedUnitPriceWithTax: {
            cell: ({ row }: { row: any }) => (
                <NumericCell>
                    <Money currency={currencyCode} value={row.original.proratedUnitPriceWithTax} />
                </NumericCell>
            ),
        },
        linePrice: {
            cell: ({ row }: { row: any }) => (
                <NumericCell>
                    <Money currency={currencyCode} value={row.original.linePrice} />
                </NumericCell>
            ),
        },
        discountedLinePrice: {
            cell: ({ row }: { row: any }) => (
                <NumericCell>
                    <Money currency={currencyCode} value={row.original.discountedLinePrice} />
                </NumericCell>
            ),
        },
        lineTax: {
            cell: ({ row }: { row: any }) => (
                <NumericCell>
                    <Money currency={currencyCode} value={row.original.lineTax} />
                </NumericCell>
            ),
        },
        linePriceWithTax: {
            header: () => (
                <NumericCell>
                    <Trans>Total</Trans>
                </NumericCell>
            ),
            accessorKey: 'linePriceWithTax',
            cell: ({ row, table }: { row: any; table: any }) => {
                const value = row.original.linePriceWithTax;
                const netValue = row.original.linePrice;
                // The charges column, when shown, lists the charges instead
                const showCharges = !table.getColumn('charges')?.getIsVisible();
                return (
                    <NumericCell>
                        <MoneyGrossNet priceWithTax={value} price={netValue} currencyCode={currencyCode} />
                        {showCharges && (
                            <OrderCharges charges={row.original.charges} currencyCode={currencyCode} />
                        )}
                    </NumericCell>
                );
            },
        },
        charges: {
            header: () => <Trans>Charges</Trans>,
            cell: ({ row }: { row: any }) => (
                <OrderCharges charges={row.original.charges} currencyCode={currencyCode} />
            ),
        },
        discountedLinePriceWithTax: {
            cell: ({ row }: { row: any }) => (
                <NumericCell>
                    <Money currency={currencyCode} value={row.original.discountedLinePriceWithTax} />
                </NumericCell>
            ),
        },
        // The kit of a line is shown by the rows of the table
        group: { meta: { disabled: true } },
        groupQuantity: { meta: { disabled: true } },
        discounts: {
            header: () => <Trans>Discounts</Trans>,
            cell: ({ row }: { row: any }) => {
                const discounts = row.original.discounts;
                if (!discounts?.length) return null;
                return (
                    <div className="grid grid-cols-[auto_1fr] items-start gap-x-2 gap-y-1">
                        {discounts.map((discount: any, index: number) => (
                            <Fragment key={index}>
                                <span>{discount.description}</span>
                                <MoneyGrossNet
                                    priceWithTax={discount.amountWithTax}
                                    price={discount.amount}
                                    currencyCode={currencyCode}
                                />
                            </Fragment>
                        ))}
                    </div>
                );
            },
        },
    };
}

export function OrderTable({ order, pageId }: Readonly<OrderTableProps>) {
    const { setTableSettings, settings } = useUserSettings();
    // An order that Sellers fulfil has the Seller column, so it keeps its own column settings
    const settingsId = order.type === 'Aggregate' ? `${pageId}-aggregate` : pageId;
    const tableSettings = settings.tableSettings?.[settingsId];

    const defaultColumnVisibility = tableSettings?.columnVisibility ?? getDefaultOrderTableColumns(order);
    const columnOrder = tableSettings?.columnOrder ?? [
        'featuredAsset',
        'productVariant',
        'sellerId',
        'unitPriceWithTax',
        'quantity',
        'linePriceWithTax',
    ];
    const currencyCode = order.currencyCode;

    const fields = getFieldsFromDocumentNode(
        addCustomFields(orderDetailDocument, { includeNestedFragments: ['OrderLine'] }),
        ['order', 'lines'],
    );

    const { sellerOrders } = order;
    const customizeColumns = useMemo(() => {
        const sellers = (sellerOrders ?? []).flatMap(({ seller }) => (seller ? [seller] : []));
        return createCustomizeColumns(currencyCode, new Map(sellers.map(({ id, name }) => [id, name])));
    }, [currencyCode, sellerOrders]);

    const { columns, customFieldColumnNames } = useGeneratedColumns({
        fields,
        rowActions: [],
        customizeColumns: customizeColumns as any,
        deleteMutation: undefined,
        defaultColumnOrder: columnOrder,
        includeSelectionColumn: false,
        includeActionsColumn: false,
        enableSorting: false,
    });

    const columnVisibility = getColumnVisibility(columns, defaultColumnVisibility, customFieldColumnNames);
    const data = useMemo(() => getOrderTableRowData(order.lines, order.lineGroups), [order]);

    return (
        <div className="w-full">
            <DataTable
                title={<Trans>Order items</Trans>}
                columns={columns as any}
                data={data as any}
                totalItems={data.length}
                itemsPerPage={data.length}
                disableViewOptions={false}
                defaultColumnVisibility={columnVisibility}
                onColumnVisibilityChange={(_, columnVisibility) => {
                    setTableSettings(settingsId, 'columnVisibility', columnVisibility);
                }}
                setTableOptions={options => ({
                    ...options,
                    manualPagination: false,
                    manualSorting: false,
                    manualFiltering: false,
                })}
                footerRows={({ columnCount }) => <OrderTableTotals order={order} columnCount={columnCount} />}
            />
        </div>
    );
}
