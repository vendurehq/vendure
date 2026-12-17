import { NavigationConfirmation } from '@/vdb/components/shared/navigation-confirmation.js';
import { ButtonGroup } from '@/vdb/components/ui/button-group.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Kbd } from '@/vdb/components/ui/kbd.js';
import { EmptyState, ErrorState, LoadingState } from '@/vdb/components/ui/state-views.js';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/vdb/components/ui/tooltip.js';
import { ActionBarItem } from '@/vdb/framework/layout-engine/action-bar-item-wrapper.js';
import {
    FullWidthPageBlock,
    Page,
    PageActionBar,
    PageLayout,
    PageTitle,
} from '@/vdb/framework/layout-engine/page-layout.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { Plural, Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute } from '@tanstack/react-router';
import { LockKeyhole, PackageSearch, Redo2, TriangleAlert, Undo2 } from 'lucide-react';
import { useMemo, useState } from 'react';

import { PRICE_LIST_PERMISSIONS } from '../_product-variants/utils/variant-prices.js';

import { PriceEditor } from './components/price-editor/price-editor.js';
import { PriceReview } from './components/price-editor/price-review.js';
import { usePriceEditorData } from './hooks/use-price-editor-data.js';
import { usePriceEditorSave, type PriceEditorSave } from './hooks/use-price-editor-save.js';
import {
    canEditPrices,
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
            <Trans key="edit-prices">Edit prices</Trans>,
        ],
    }),
});

/**
 * The prices of a set of variants in several price lists side by side, to change them together.
 * The URL holds the whole view: where the rows come from, the lists in the columns and the page.
 * Changes are drafts until Save, and stay while the page or the columns change.
 */
function PriceEditorPage() {
    const search = Route.useSearch();
    const navigate = Route.useNavigate();
    const { hasPermissions } = usePermissions();
    const source = useMemo(() => parseSource(search.source), [search.source]);
    const columnIds = useMemo(
        () => (search.lists ? parseIds(search.lists, MAX_PRICE_COLUMNS) : undefined),
        [search.lists],
    );
    const page = search.page ?? 1;
    const data = usePriceEditorData(source, columnIds, page);
    const editor = usePriceEditorSave(data.scope, data.readHeaders);
    // A role that can't change price lists sees the same page, read-only.
    const canEdit = canEditPrices(hasPermissions);
    const ready = !!source && data.permissionsLoaded && !data.isPending && data.canRead && !data.forbidden;
    const [reviewing, setReviewing] = useState(false);

    return (
        <Page pageId={pageId}>
            <PageTitle>{canEdit ? <Trans>Edit prices</Trans> : <Trans>Compare prices</Trans>}</PageTitle>
            <PageActionBar>
                <ActionBarItem itemId="undo-redo" requiresPermission={PRICE_LIST_PERMISSIONS}>
                    {ready && <UndoRedo editor={editor} />}
                </ActionBarItem>
                <ActionBarItem itemId="save-button" requiresPermission={PRICE_LIST_PERMISSIONS}>
                    {ready && <ReviewButton editor={editor} onReview={() => setReviewing(true)} />}
                </ActionBarItem>
            </PageActionBar>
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
                            editor={editor}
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
            {ready && canEdit && (
                <PriceReview open={reviewing} onOpenChange={setReviewing} data={data} editor={editor} />
            )}
            <NavigationConfirmation dirty={editor.drafts.size > 0} allowSearchChanges />
        </Page>
    );
}

function UndoRedo({ editor }: Readonly<{ editor: PriceEditorSave }>) {
    const { t } = useLingui();
    const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
    const control = mac ? '⌘' : 'Ctrl';
    const buttons = [
        { label: t`Undo`, keys: `${control} Z`, icon: <Undo2 />, enabled: editor.canUndo, run: editor.undo },
        {
            label: t`Redo`,
            keys: `${control} ⇧ Z`,
            icon: <Redo2 />,
            enabled: editor.canRedo,
            run: editor.redo,
        },
    ];
    return (
        <ButtonGroup>
            {buttons.map(button => (
                <Tooltip key={button.label}>
                    <TooltipTrigger
                        render={
                            <Button
                                type="button"
                                variant="outline"
                                size="icon"
                                aria-label={button.label}
                                disabled={!button.enabled}
                                onClick={button.run}
                            />
                        }
                    >
                        {button.icon}
                    </TooltipTrigger>
                    <TooltipContent>
                        {button.label} <Kbd>{button.keys}</Kbd>
                    </TooltipContent>
                </Tooltip>
            ))}
        </ButtonGroup>
    );
}

/** Opens the review of the drafts, which saves them. */
function ReviewButton({ editor, onReview }: Readonly<{ editor: PriceEditorSave; onReview: () => void }>) {
    const count = editor.drafts.size;
    return (
        <Button type="button" disabled={!count || editor.invalid > 0 || !!editor.progress} onClick={onReview}>
            {count ? (
                <Plural value={count} one="Review # price change" other="Review # price changes" />
            ) : (
                <Trans>Review price changes</Trans>
            )}
        </Button>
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
