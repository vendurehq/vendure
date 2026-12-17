import { EmptyState, ErrorState, LoadingState } from '@/vdb/components/ui/state-views.js';
import {
    FullWidthPageBlock,
    Page,
    PageLayout,
    PageTitle,
} from '@/vdb/framework/layout-engine/page-layout.js';
import { Trans } from '@lingui/react/macro';
import { createFileRoute } from '@tanstack/react-router';
import { LockKeyhole, PackageSearch, TriangleAlert } from 'lucide-react';
import { useMemo } from 'react';

import { PriceEditor } from './components/price-editor/price-editor.js';
import { usePriceEditorData } from './hooks/use-price-editor-data.js';
import {
    MAX_PRICE_COLUMNS,
    parseIds,
    parseSource,
    validatePriceEditorSearch,
} from './utils/price-editor-search.js';

const pageId = 'price-editor';

export const Route = createFileRoute('/_authenticated/_price-lists/price-lists_/edit-prices')({
    component: PriceEditorPage,
    validateSearch: validatePriceEditorSearch,
    loader: () => ({
        breadcrumb: [
            { path: '/price-lists', label: <Trans>Price lists</Trans> },
            <Trans key="compare-prices">Compare prices</Trans>,
        ],
    }),
});

/**
 * The prices of a set of variants in several price lists side by side. The URL holds the whole
 * view: where the rows come from, the lists in the columns and the page.
 *
 * The code, the route, the test ids and the Market page's action call this the price editor. It
 * is read-only until editing lands, so until then the page and the buttons that open it say
 * "Compare prices".
 */
function PriceEditorPage() {
    const search = Route.useSearch();
    const navigate = Route.useNavigate();
    const source = useMemo(() => parseSource(search.source), [search.source]);
    const columnIds = useMemo(
        () => (search.lists ? parseIds(search.lists, MAX_PRICE_COLUMNS) : undefined),
        [search.lists],
    );
    const page = search.page ?? 1;
    const data = usePriceEditorData(source, columnIds, page);

    return (
        <Page pageId={pageId}>
            <PageTitle>
                <Trans>Compare prices</Trans>
            </PageTitle>
            <PageLayout>
                <FullWidthPageBlock blockId="price-editor">
                    {!source ? (
                        <NoVariants />
                    ) : !data.permissionsLoaded || data.isPending ? (
                        <LoadingState rows={5} label={<Trans>Loading prices…</Trans>} />
                    ) : !data.canRead || data.forbidden ? (
                        <EmptyState
                            icon={<LockKeyhole />}
                            title={<Trans>You can't see these prices</Trans>}
                            description={
                                <Trans>
                                    It takes access to the catalog and to price lists. Ask an administrator
                                    for access.
                                </Trans>
                            }
                        />
                    ) : data.error ? (
                        <ErrorState
                            icon={<TriangleAlert />}
                            title={<Trans>Could not load the prices</Trans>}
                            onRetry={data.retry}
                        />
                    ) : data.totalItems === 0 ? (
                        <NoVariants />
                    ) : (
                        <PriceEditor
                            data={data}
                            page={page}
                            onPageChange={next =>
                                navigate({
                                    to: '.',
                                    search: prev => ({ ...prev, page: next > 1 ? next : undefined }),
                                })
                            }
                            onColumnsChange={ids =>
                                navigate({
                                    to: '.',
                                    search: prev => ({
                                        ...prev,
                                        lists: ids.length ? ids.join(',') : undefined,
                                    }),
                                    replace: true,
                                })
                            }
                        />
                    )}
                </FullWidthPageBlock>
            </PageLayout>
        </Page>
    );
}

function NoVariants() {
    return (
        <EmptyState
            icon={<PackageSearch />}
            title={<Trans>No variants to price</Trans>}
            description={
                <Trans>Open this page from a price list or from the missing prices of a Market.</Trans>
            }
        />
    );
}
