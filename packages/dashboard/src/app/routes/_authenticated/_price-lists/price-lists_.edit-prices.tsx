import { ButtonGroup } from '@/vdb/components/ui/button-group.js';
import { Button } from '@/vdb/components/ui/button.js';
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/vdb/components/ui/dialog.js';
import { Kbd } from '@/vdb/components/ui/kbd.js';
import { toast } from '@/vdb/components/ui/sonner.js';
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
import { plural } from '@lingui/core/macro';
import { Plural, Trans, useLingui } from '@lingui/react/macro';
import { createFileRoute, useBlocker } from '@tanstack/react-router';
import { LockKeyhole, PackageSearch, Redo2, TriangleAlert, Undo2 } from 'lucide-react';
import { useMemo } from 'react';

import { PRICE_LIST_PERMISSIONS } from '../_product-variants/utils/variant-prices.js';

import { PriceEditor } from './components/price-editor/price-editor.js';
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

    return (
        <Page pageId={pageId}>
            <PageTitle>{canEdit ? <Trans>Edit prices</Trans> : <Trans>Compare prices</Trans>}</PageTitle>
            <PageActionBar>
                <ActionBarItem itemId="undo-redo" requiresPermission={PRICE_LIST_PERMISSIONS}>
                    {ready && <UndoRedo editor={editor} />}
                </ActionBarItem>
                <ActionBarItem itemId="save-button" requiresPermission={PRICE_LIST_PERMISSIONS}>
                    {ready && <SaveButton editor={editor} />}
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
            <LeaveGuard unsaved={editor.drafts.size > 0} />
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

/** Saves every draft. More than one part says so, because each part saves on its own. */
function SaveButton({ editor }: Readonly<{ editor: PriceEditorSave }>) {
    const count = editor.drafts.size;
    const parts = editor.parts;
    const onSave = async () => {
        const result = await editor.save();
        if (result && result.saved === result.total) {
            const saved = result.saved;
            toast.success(plural(saved, { one: `Saved ${saved} price`, other: `Saved ${saved} prices` }));
        }
    };
    return (
        <Button
            type="button"
            disabled={!count || editor.invalid > 0 || !!editor.progress}
            onClick={() => void onSave()}
        >
            {parts > 1 ? (
                <Trans>
                    Save {count} prices in {parts} parts
                </Trans>
            ) : count ? (
                <Plural value={count} one="Save # price" other="Save # prices" />
            ) : (
                <Trans>Save</Trans>
            )}
        </Button>
    );
}

/**
 * Asks before leaving the page with unsaved changes. Turning the page or changing the columns
 * stays on it, and keeps the drafts.
 */
function LeaveGuard({ unsaved }: Readonly<{ unsaved: boolean }>) {
    const { proceed, reset, status } = useBlocker({
        shouldBlockFn: ({ current, next }) => unsaved && current.pathname !== next.pathname,
        withResolver: true,
        enableBeforeUnload: () => unsaved,
    });
    return (
        <Dialog open={status === 'blocked'} onOpenChange={reset}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>
                        <Trans>Confirm navigation</Trans>
                    </DialogTitle>
                    <DialogDescription>
                        <Trans>
                            Are you sure you want to navigate away from this page? Any unsaved changes will be
                            lost.
                        </Trans>
                    </DialogDescription>
                </DialogHeader>
                <DialogFooter>
                    <Button variant="outline" onClick={reset}>
                        <Trans>Cancel</Trans>
                    </Button>
                    <Button type="button" onClick={proceed}>
                        <Trans>Confirm</Trans>
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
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
