import { PermissionGuard } from '@/vdb/components/shared/permission-guard.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/vdb/components/ui/collapsible.js';
import { EmptyState, ErrorState, LoadingState } from '@/vdb/components/ui/state-views.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useScope } from '@/vdb/hooks/use-scope.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { isForbiddenError } from '@/vdb/utils/is-forbidden-error.js';
import type { DashboardScope } from '@/vdb/utils/scope.js';
import { Trans } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { TextLink } from '@vendure-io/ui/components/atoms/text-link';
import { ChevronDown, Globe, LockKeyhole, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';

import { isStoreInScope } from '../../../../common/store-settings-page/settings-page-store.js';
import { missingPricesLink } from '../../_markets/utils/missing-prices.js';
import { storeReadinessDocument } from '../../components/setup-checklist.js';
import type { useStoreMarkets, useStoreSalesChannels } from '../hooks/use-store-settings-lists.js';

export function StoreSettingsList({
    list,
    empty,
    restricted,
    failed,
    children,
}: Readonly<{
    list: ReturnType<typeof useStoreMarkets | typeof useStoreSalesChannels>;
    empty: ReactNode;
    restricted: ReactNode;
    failed: ReactNode;
    children: ReactNode;
}>) {
    if (list.loading) {
        return <LoadingState rows={2} />;
    }
    if (!list.canRead) {
        return <EmptyState size="sm" icon={<LockKeyhole />} title={restricted} />;
    }
    if (list.error || (!list.hasMore && !list.fetching && !list.complete)) {
        return <ErrorState size="sm" icon={<TriangleAlert />} title={failed} onRetry={list.retry} />;
    }
    if (!list.items.length && list.fetching) {
        return <LoadingState rows={2} />;
    }
    if (!list.items.length) {
        return <EmptyState size="sm" icon={<Globe />} title={empty} />;
    }
    const shown = list.items.length;
    const total = list.total;
    return (
        <>
            {children}
            {list.hasMore && (
                <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
                    <Trans>
                        Showing {shown} of {total}
                    </Trans>
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={list.fetching}
                        onClick={list.loadMore}
                    >
                        <Trans>Load more</Trans>
                    </Button>
                </div>
            )}
        </>
    );
}

export function StorefrontCheck() {
    return (
        <Collapsible className="text-sm text-foreground-secondary">
            <div className="flex flex-wrap items-center gap-x-2">
                <Trans>Storefront unverified</Trans>
                <CollapsibleTrigger render={<Button type="button" size="sm" variant="ghost" />}>
                    <Trans>How to check</Trans>
                    <ChevronDown />
                </CollapsibleTrigger>
            </div>
            <CollapsibleContent>
                <p className="pt-1">
                    <Trans>
                        Visit the storefront as a buyer and choose the destination. Check the Sales Channel,
                        active Market and displayed price. Forcing a Market code skips this test.
                    </Trans>
                </p>
                <p className="pt-2">
                    <Trans>
                        Check a cart with items separately. It keeps its original Market until the storefront
                        moves it.
                    </Trans>
                </p>
            </CollapsibleContent>
        </Collapsible>
    );
}

export function ReturnToVariant({ variantId }: Readonly<{ variantId?: string }>) {
    return variantId ? (
        <PermissionGuard requires={['ReadCatalog', 'ReadProduct']}>
            <TextLink render={<Link to="/product-variants/$id" params={{ id: variantId }} preload={false} />}>
                <Trans>Return to variant</Trans>
            </TextLink>
        </PermissionGuard>
    ) : null;
}

// A readiness check also simulates orders. Run it on request for this Store only.
// A price gap of a Market links to the exact variants that miss its price.
export function StorePriceCoverage({
    storeId,
    dashboardScope,
}: Readonly<{
    storeId: string;
    /** The Dashboard's scope, which the price lists and missing prices pages work in. */
    dashboardScope: DashboardScope | undefined;
}>) {
    const { hasPermissions } = usePermissions();
    const { scope } = useScope();
    // The block's scope, which reads the Store's Markets: see `StoreScope`
    const scopedApi = useScopedApi();
    // The price lists and missing prices pages take no Store, so their links show only where the
    // Dashboard's scope covers this Store
    const canOpenPricePages = isStoreInScope(dashboardScope, storeId);
    const allowed = hasPermissions(['ReadSettings']);
    const check = useQuery({
        queryKey: ['storePriceCoverage', storeId, scope, allowed],
        queryFn: () => scopedApi.query(storeReadinessDocument, { storeIds: [storeId] }),
        enabled: false,
        placeholderData: undefined,
        gcTime: 0,
        retry: false,
    });
    const canCheck = allowed && !isForbiddenError(check.error);
    const findings = check.isSuccess ? check.data.storeReadiness.findings : [];
    const storeGaps = findings.filter(
        finding => finding.code === 'store.market.missing-prices' || finding.code === 'store.no-market',
    );
    const sellerGaps = findings.filter(finding => finding.code === 'store.seller-listings-missing-prices');
    const failed = check.isError || findings.some(finding => finding.code === 'store.check.failed');
    return (
        <>
            <div className="flex flex-wrap items-center gap-3 text-sm">
                {canOpenPricePages && (
                    <PermissionGuard requires={['ReadPriceList', 'ReadCatalog']}>
                        <TextLink render={<Link to="/price-lists" />}>
                            <Trans>Price lists</Trans>
                        </TextLink>
                    </PermissionGuard>
                )}
                {canCheck ? (
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={check.isFetching}
                        onClick={() => void check.refetch()}
                    >
                        <Trans>Check for missing prices</Trans>
                    </Button>
                ) : (
                    <span className="text-muted-foreground">
                        <Trans>Ask a Store administrator to check for missing prices.</Trans>
                    </span>
                )}
            </div>
            {canCheck && (check.isFetching || check.isFetchedAfterMount) && (
                <div aria-live="polite" className="space-y-2 text-sm text-foreground-secondary">
                    {check.isFetching ? (
                        <LoadingState variant="spinner" label={<Trans>Checking prices…</Trans>} />
                    ) : (
                        <>
                            {storeGaps.length > 0 && (
                                <div>
                                    <p className="font-medium">
                                        <Trans>Store prices</Trans>
                                    </p>
                                    {/* The server writes these messages in English. In a right-to-left UI,
                                        `auto` keeps their punctuation and numbers in place. */}
                                    {storeGaps.map(finding => (
                                        <p key={finding.message}>
                                            <span dir="auto">{finding.message}</span>
                                            {finding.missingPrices && canOpenPricePages && (
                                                <PermissionGuard requires={['ReadCatalog', 'ReadProduct']}>
                                                    {' '}
                                                    <TextLink
                                                        render={
                                                            <Link
                                                                {...missingPricesLink(
                                                                    finding.missingPrices.marketId,
                                                                    'store',
                                                                )}
                                                            />
                                                        }
                                                    >
                                                        <Trans>Show variants</Trans>
                                                    </TextLink>
                                                </PermissionGuard>
                                            )}
                                        </p>
                                    ))}
                                </div>
                            )}
                            {sellerGaps.length > 0 && (
                                <div>
                                    <p className="font-medium">
                                        <Trans>Seller offers</Trans>
                                    </p>
                                    {sellerGaps.map(finding => (
                                        <p key={finding.message} dir="auto">
                                            {finding.message}
                                        </p>
                                    ))}
                                </div>
                            )}
                            {failed ? (
                                <ErrorState
                                    size="sm"
                                    icon={<TriangleAlert />}
                                    title={<Trans>Could not check price coverage</Trans>}
                                    onRetry={() => void check.refetch()}
                                />
                            ) : !storeGaps.length && !sellerGaps.length ? (
                                <Trans>No missing prices reported for this Store.</Trans>
                            ) : null}
                        </>
                    )}
                </div>
            )}
        </>
    );
}
