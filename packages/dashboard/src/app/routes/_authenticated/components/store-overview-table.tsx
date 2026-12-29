import { useStoreCodeLabel } from '@/vdb/components/shared/store-code-label.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Input } from '@/vdb/components/ui/input.js';
import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import { EmptyState } from '@/vdb/components/ui/state-views.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/vdb/components/ui/table.js';
import type { DefinedDateRange } from '@/vdb/framework/dashboard-widget/widget-filters-context.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { Plural, Trans, useLingui } from '@lingui/react/macro';
import { Link } from '@tanstack/react-router';
import { DataTableRowLink } from '@vendure-io/ui/components/molecules/data-table/data-table';
import { TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';

import { getRevenueAmounts, MAX_PLAIN_STORES } from './store-overview.js';
import { type StoreOverviewRow, useStoreOverview } from './use-store-overview.js';

/**
 * The Stores of the administrator side by side, each with its orders in its own currency. A click on
 * a row shows that Store in the widgets below.
 */
export function StoreOverviewTable({ dateRange }: Readonly<{ dateRange: DefinedDateRange }>) {
    const { t } = useLingui();
    const overview = useStoreOverview(dateRange);
    const { rows, isLoading, canReadOrders, storeCount } = overview;
    const showsFigures = isLoading || canReadOrders;

    return (
        <div className="flex flex-col gap-3 text-sm" data-testid="store-overview">
            {overview.isMany && (
                <Input
                    type="search"
                    value={overview.searchTerm}
                    onChange={event => overview.setSearchTerm(event.target.value)}
                    aria-label={t`Search Stores...`}
                    placeholder={t`Search Stores...`}
                />
            )}
            {overview.isError && (
                <div role="alert" className="flex flex-wrap items-center gap-2">
                    <TriangleAlert aria-hidden="true" className="size-4 text-warning" />
                    <Trans>Could not load the orders of the Stores.</Trans>
                    <Button variant="outline" size="sm" onClick={overview.retry}>
                        <Trans>Retry</Trans>
                    </Button>
                </div>
            )}
            {!isLoading && rows.length === 0 ? (
                <EmptyState size="sm" title={<Trans>No Stores found.</Trans>} />
            ) : (
                // The columns of the figures have a width, so that nothing moves when they arrive
                <Table>
                    <TableHeader>
                        <TableRow>
                            <TableHead>
                                <Trans>Store</Trans>
                            </TableHead>
                            <TableHead className="lg:w-28">
                                <Trans>Currency</Trans>
                            </TableHead>
                            {showsFigures && (
                                <>
                                    <TableHead className="text-end lg:w-60">
                                        <Trans>Revenue</Trans>
                                    </TableHead>
                                    <TableHead className="text-end lg:w-32">
                                        <Trans>Orders</Trans>
                                    </TableHead>
                                </>
                            )}
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {isLoading
                            ? Array.from({ length: Math.min(storeCount, MAX_PLAIN_STORES) }, (_, index) => (
                                  <SkeletonRow key={index} />
                              ))
                            : rows.map(row => (
                                  <StoreRow
                                      key={row.store.id}
                                      row={row}
                                      isSelected={row.store.id === overview.selectedStoreId}
                                      showsFigures={showsFigures}
                                  />
                              ))}
                    </TableBody>
                </Table>
            )}
            {overview.isMany && !overview.isListed && (
                <Button variant="ghost" size="sm" className="-ms-2.5 self-start" onClick={overview.showAll}>
                    {/* "one" is for languages in which 21 takes the singular, such as Russian. English never
                        uses it, because there are more than six Stores. */}
                    <Plural value={storeCount} one="Show # Store" other="Show all # Stores" />
                </Button>
            )}
            {overview.hasNextPage && (
                <Button
                    variant="outline"
                    size="sm"
                    className="self-start"
                    disabled={overview.isFetchingNextPage}
                    onClick={overview.fetchNextPage}
                >
                    <Trans>Load more</Trans>
                </Button>
            )}
        </div>
    );
}

interface StoreRowProps {
    row: StoreOverviewRow;
    isSelected: boolean;
    showsFigures: boolean;
}

function StoreRow({
    row: { store, summary, isLoadingSummary },
    isSelected,
    showsFigures,
}: Readonly<StoreRowProps>) {
    const storeCodeLabel = useStoreCodeLabel();
    const { formatNumber } = useLocalFormat();
    const missing = isLoadingSummary ? <Skeleton className="ms-auto h-4 w-16" /> : '—';
    return (
        <TableRow className="group/row" data-state={isSelected ? 'selected' : undefined}>
            <TableCell className="whitespace-normal break-words">
                <DataTableRowLink
                    render={
                        <Link
                            to="/"
                            search={prev => ({ ...prev, store: store.id })}
                            // The widgets below change, so the page stays where it is
                            resetScroll={false}
                        />
                    }
                    aria-current={isSelected}
                >
                    {storeCodeLabel(store.code)}
                </DataTableRowLink>
            </TableCell>
            <TableCell className="text-muted-foreground">{store.defaultMarket.currencyCode}</TableCell>
            {showsFigures && (
                <>
                    <NumberCell>{summary ? <Revenue summary={summary} /> : missing}</NumberCell>
                    <NumberCell>{summary ? formatNumber(summary.orderCount) : missing}</NumberCell>
                </>
            )}
        </TableRow>
    );
}

function NumberCell({ children }: Readonly<{ children: ReactNode }>) {
    return <TableCell className="text-end tabular-nums">{children}</TableCell>;
}

/** The revenue in each currency the Store sold in. Amounts in different currencies have no sum. */
function Revenue({ summary }: Readonly<{ summary: NonNullable<StoreOverviewRow['summary']> }>) {
    const { formatCurrency } = useLocalFormat();
    return (
        <span className="flex flex-wrap justify-end gap-x-3">
            {getRevenueAmounts(summary).map(({ currencyCode, totalWithTax }) => (
                <bdi key={currencyCode}>{formatCurrency(totalWithTax, currencyCode)}</bdi>
            ))}
        </span>
    );
}

function SkeletonRow() {
    return (
        <TableRow aria-hidden="true">
            <TableCell>
                <Skeleton className="h-5 w-32" />
            </TableCell>
            <TableCell>
                <Skeleton className="h-4 w-8" />
            </TableCell>
            <NumberCell>
                <Skeleton className="ms-auto h-4 w-16" />
            </NumberCell>
            <NumberCell>
                <Skeleton className="ms-auto h-4 w-8" />
            </NumberCell>
        </TableRow>
    );
}
