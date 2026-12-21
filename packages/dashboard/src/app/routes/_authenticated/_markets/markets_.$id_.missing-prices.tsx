import { useNotPurchasableCauseLabels } from '@/vdb/components/shared/purchasable-status.js';
import { Button } from '@/vdb/components/ui/button.js';
import { TablePagination } from '@/vdb/components/ui/data-table-components.js';
import { EmptyState, ErrorState, LoadingState } from '@/vdb/components/ui/state-views.js';
import { StatusBadge, type Tone } from '@/vdb/components/ui/status-badge.js';
import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import {
    FullWidthPageBlock,
    Page,
    PageActionBar,
    PageLayout,
    PageTitle,
} from '@/vdb/framework/layout-engine/page-layout.js';
import { api } from '@/vdb/graphql/api.js';
import { ResultOf } from '@/vdb/graphql/graphql.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { isForbiddenError } from '@/vdb/utils/is-forbidden-error.js';
import { Plural, Trans, useLingui } from '@lingui/react/macro';
import { queryOptions, useQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import {
    ListRow,
    ListRowChevron,
    ListRowContent,
    ListRowLink,
    ListRowMeta,
    ListRowTrailing,
} from '@vendure-io/ui/components/molecules/list-row';
import { CircleCheck, LockKeyhole, TriangleAlert } from 'lucide-react';

import {
    MISSING_PRICES_PAGE_SIZE,
    previewSalesChannel,
    previewState,
    type PreviewState,
    validateMissingPricesSearch,
} from '../../../common/prices/missing-prices.js';
import {
    canEditPrices,
    canOpenPriceEditor,
    priceEditorLink,
} from '../../../common/prices/price-editor-search.js';

import {
    missingPricesDocument,
    missingPricesPreviewDocument,
    missingPricesSalesChannelsDocument,
} from './markets.graphql.js';

const pageId = 'market-missing-prices';

type MissingPrices = ResultOf<typeof missingPricesDocument>['storeReadinessMissingPrices'];
type Preview = ResultOf<typeof missingPricesPreviewDocument>['previewBuyerPrices'][number];

// Every page asks the server again, so the count drops as soon as a variant gets a price, and the
// server checks the access to the Market's Store on every page.
function missingPricesQuery(marketId: string, page: number) {
    return queryOptions({
        queryKey: ['storeReadinessMissingPrices', marketId, page],
        queryFn: () =>
            api.query(missingPricesDocument, {
                marketId,
                options: { skip: (page - 1) * MISSING_PRICES_PAGE_SIZE, take: MISSING_PRICES_PAGE_SIZE },
            }),
        staleTime: 0,
        retry: false,
        // The previous page stays on screen while the next one loads, but never another Market's list
        placeholderData: (previous, previousQuery) =>
            previousQuery?.queryKey[1] === marketId ? previous : undefined,
    });
}

export const Route = createFileRoute('/_authenticated/_markets/markets_/$id_/missing-prices')({
    component: MissingPricesPage,
    validateSearch: validateMissingPricesSearch,
    loader: ({ params }) => ({
        breadcrumb: [
            { path: '/markets', label: <Trans>Markets</Trans> },
            { path: `/markets/${params.id}`, label: <MarketCrumb marketId={params.id} /> },
            <Trans key="missing-prices">Missing prices</Trans>,
        ],
    }),
});

/** The Market's code from the page's own query, so the breadcrumb costs no extra request. */
function MarketCrumb({ marketId }: Readonly<{ marketId: string }>) {
    const search = Route.useSearch();
    const { data } = useQuery({ ...missingPricesQuery(marketId, search.page ?? 1), enabled: false });
    return data?.storeReadinessMissingPrices.marketCode ?? <Trans>Market</Trans>;
}

function MissingPricesPage() {
    const { id } = Route.useParams();
    const search = Route.useSearch();
    const navigate = Route.useNavigate();
    const { hasPermissions, permissionsLoaded } = usePermissions();
    const page = search.page ?? 1;
    const canRead = hasPermissions(['ReadSettings']) && hasPermissions(['ReadCatalog', 'ReadProduct']);
    const query = useQuery({
        ...missingPricesQuery(id, page),
        enabled: permissionsLoaded && canRead,
    });
    const result = query.data?.storeReadinessMissingPrices;
    const preview = useBuyerPreview(result);

    return (
        <Page pageId={pageId}>
            <PageTitle>
                {result ? (
                    <Trans>
                        Missing {result.currencyCode} prices in {result.marketCode}
                    </Trans>
                ) : (
                    <Trans>Missing prices</Trans>
                )}
            </PageTitle>
            <PageActionBar>
                <ActionBarItem itemId="return-button">
                    <ReturnLink from={search.from} storeId={result?.storeId} />
                </ActionBarItem>
                <ActionBarItem itemId="edit-prices-button">
                    {!!result?.totalItems && canOpenPriceEditor(hasPermissions) && (
                        <Button render={<Link {...priceEditorLink({ kind: 'missing', marketId: id })} />}>
                            {canEditPrices(hasPermissions) ? (
                                <Trans>Edit prices</Trans>
                            ) : (
                                <Trans>Compare prices</Trans>
                            )}
                        </Button>
                    )}
                </ActionBarItem>
            </PageActionBar>
            <PageLayout>
                <FullWidthPageBlock blockId="missing-price-list">
                    {!permissionsLoaded || (canRead && query.isPending) ? (
                        <LoadingState rows={5} label={<Trans>Loading variants…</Trans>} />
                    ) : !canRead || isForbiddenError(query.error) ? (
                        <EmptyState
                            icon={<LockKeyhole />}
                            title={<Trans>You can't see these variants</Trans>}
                            description={
                                <Trans>
                                    It takes the settings and the catalog of this Market's Store. Ask a Store
                                    administrator for access.
                                </Trans>
                            }
                        />
                    ) : query.isError || !result ? (
                        <ErrorState
                            icon={<TriangleAlert />}
                            title={<Trans>Could not load the variants</Trans>}
                            onRetry={() => void query.refetch()}
                        />
                    ) : result.totalItems === 0 ? (
                        <EmptyState
                            icon={<CircleCheck />}
                            title={<Trans>No missing prices</Trans>}
                            description={
                                <Trans>
                                    Every variant this Store sells in {result.marketCode} has a{' '}
                                    {result.currencyCode} price.
                                </Trans>
                            }
                        />
                    ) : (
                        <MissingPriceList
                            result={result}
                            preview={preview}
                            page={page}
                            isFetching={query.isFetching}
                            onPageChange={next =>
                                navigate({
                                    to: '.',
                                    search: prev => ({ ...prev, page: next > 1 ? next : undefined }),
                                })
                            }
                        />
                    )}
                </FullWidthPageBlock>
            </PageLayout>
        </Page>
    );
}

/** Back to the page the merchant came from: the setup checklist or the Store. */
function ReturnLink({ from, storeId }: Readonly<{ from?: 'setup' | 'store'; storeId?: string }>) {
    const { hasPermissions } = usePermissions();
    if (from === 'setup') {
        return (
            // Home shows the checklist of the Market's Store
            <Button variant="outline" render={<Link to="/" search={{ setup: true, store: storeId }} />}>
                <Trans>Back to Store setup</Trans>
            </Button>
        );
    }
    if (from === 'store' && storeId && hasPermissions(['ReadStore'])) {
        return (
            <Button variant="outline" render={<Link to="/stores/$id" params={{ id: storeId }} />}>
                <Trans>Back to Store</Trans>
            </Button>
        );
    }
    return null;
}

/**
 * Buyer prices of the page's variants for a guest, in a sales channel that sells in the Market. A
 * variant here has no catalog price, but the buyer price strategy can still give it one, such as a
 * converted price. One request per page: a page holds at most 25 variants.
 */
function useBuyerPreview(result: MissingPrices | undefined) {
    const { hasPermissions } = usePermissions();
    // The checks `previewBuyerPrices` makes. The page itself already needs ReadSettings and catalog access.
    const canPreview =
        hasPermissions(['ReadStore']) &&
        hasPermissions(['ReadCatalog', 'ReadPriceList']) &&
        hasPermissions(['ReadMarket', 'ReadSettings']) &&
        hasPermissions(['ReadSalesChannel', 'ReadSettings']);
    const storeId = result?.storeId;
    const marketId = result?.marketId;
    const channels = useQuery({
        queryKey: ['missingPricesSalesChannels', storeId],
        queryFn: () => api.query(missingPricesSalesChannelsDocument, { storeId: storeId! }),
        enabled: canPreview && !!storeId,
        retry: false,
        placeholderData: undefined,
    });
    const channel =
        marketId && channels.data
            ? previewSalesChannel(channels.data.salesChannels.items, marketId)
            : undefined;
    const variantIds = result?.items.map(item => item.id) ?? [];
    const previews = useQuery({
        queryKey: ['missingPricesPreview', storeId, marketId, channel?.id, variantIds],
        queryFn: () =>
            api.query(missingPricesPreviewDocument, {
                input: {
                    selections: variantIds.map(productVariantId => ({
                        productVariantId,
                        storeId: storeId!,
                        marketId: marketId!,
                        salesChannelId: channel!.id,
                    })),
                },
            }),
        enabled: !!channel && variantIds.length > 0,
        retry: false,
        // A preview of other rows or another context must never show against these rows
        placeholderData: undefined,
    });
    // One selection per variant, so the variant id identifies each result
    const byVariant = new Map<string, Preview>(
        previews.data?.previewBuyerPrices.map(item => [item.productVariantId, item]),
    );
    const forbidden = isForbiddenError(channels.error) || isForbiddenError(previews.error);
    return {
        channelCode: channel?.code,
        noChannel: channels.isSuccess && !channel,
        unavailable: !canPreview || forbidden,
        failed: (channels.isError || previews.isError) && !forbidden,
        isPending: !!channel && previews.isPending,
        get: (variantId: string) => byVariant.get(variantId),
        retry: () => void (channels.isError ? channels.refetch() : previews.refetch()),
    };
}

function MissingPriceList({
    result,
    preview,
    page,
    isFetching,
    onPageChange,
}: Readonly<{
    result: MissingPrices;
    preview: ReturnType<typeof useBuyerPreview>;
    page: number;
    isFetching: boolean;
    onPageChange: (page: number) => void;
}>) {
    const { currencyCode, marketCode, totalItems } = result;
    return (
        <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-1 text-sm text-muted-foreground">
                <p>
                    <Plural
                        value={totalItems}
                        one={`# variant has no ${currencyCode} price for ${marketCode}, so it can't be bought there. Open it to add its price.`}
                        other={`# variants have no ${currencyCode} price for ${marketCode}, so they can't be bought there. Open a variant to add its price.`}
                    />
                </p>
                <PreviewNote preview={preview} />
            </div>
            <div role="list" aria-busy={isFetching} className="flex flex-col">
                {result.items.map(variant => (
                    <ListRow role="listitem" key={variant.id}>
                        <ListRowContent>
                            <ListRowLink
                                render={<Link to="/product-variants/$id" params={{ id: variant.id }} />}
                            >
                                {variant.name}
                            </ListRowLink>
                            <ListRowMeta>
                                {variant.sku} · {variant.product.name}
                            </ListRowMeta>
                        </ListRowContent>
                        <ListRowTrailing>
                            <PreviewBadge
                                preview={preview}
                                result={preview.get(variant.id)}
                                currencyCode={currencyCode}
                            />
                        </ListRowTrailing>
                        <ListRowChevron />
                    </ListRow>
                ))}
            </div>
            <TablePagination
                page={page}
                pageSize={MISSING_PRICES_PAGE_SIZE}
                totalItems={totalItems}
                isLoading={isFetching}
                onPageChange={onPageChange}
            />
        </div>
    );
}

/** Says in which context the buyer prices are, or why there are none. */
function PreviewNote({ preview }: Readonly<{ preview: ReturnType<typeof useBuyerPreview> }>) {
    if (preview.unavailable) {
        return (
            <p>
                <Trans>Your role can't preview buyer prices, so a converted price would not show here.</Trans>
            </p>
        );
    }
    if (preview.noChannel) {
        return (
            <p>
                <Trans>No Sales Channel sells in this Market, so there are no buyer prices to check.</Trans>
            </p>
        );
    }
    if (preview.failed) {
        return (
            <ErrorState
                size="compact"
                icon={<TriangleAlert />}
                title={<Trans>Could not check the buyer prices</Trans>}
                onRetry={preview.retry}
            />
        );
    }
    if (!preview.channelCode) {
        return null;
    }
    const channelCode = preview.channelCode;
    return (
        <p>
            <Trans>
                Checked for a guest in Sales Channel {channelCode}. A row shows a buyer price only when the
                price strategy still gives one, such as a converted price. It is not a catalog price.
            </Trans>
        </p>
    );
}

/**
 * The buyer price of a row, only where it is not the gap the page is about: every row misses its
 * catalog price, so a missing buyer price shows nothing. A price the buyer price strategy gives,
 * such as a converted one, a reason the variant is not for sale, or an unknown result does.
 */
function PreviewBadge({
    preview,
    result,
    currencyCode,
}: Readonly<{
    preview: ReturnType<typeof useBuyerPreview>;
    result: Preview | undefined;
    currencyCode: string;
}>) {
    const { t } = useLingui();
    const { formatCurrency } = useLocalFormat();
    const reasons = useNotPurchasableCauseLabels();
    if (preview.unavailable || preview.noChannel || preview.failed || preview.isPending) {
        return null;
    }
    const state: PreviewState = previewState(result?.current);
    let tone: Tone;
    let label: string;
    switch (state.kind) {
        case 'missing':
            return null;
        case 'priced': {
            tone = 'success';
            if (state.amount == null) {
                label = t`Buyers get a price`;
            } else {
                const amount = formatCurrency(state.amount, currencyCode);
                label = state.includesTax
                    ? t`Buyers pay ${amount} incl. tax`
                    : t`Buyers pay ${amount} excl. tax`;
            }
            break;
        }
        case 'unavailable':
            tone = 'warning';
            label = (state.reason && reasons[state.reason]) || t`Not purchasable`;
            break;
        default:
            tone = 'neutral';
            label = t`Buyer price unknown`;
    }
    return (
        <StatusBadge appearance="icon" tone={tone} data-preview={state.kind}>
            {label}
        </StatusBadge>
    );
}
