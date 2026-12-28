import { Button } from '@/vdb/components/ui/button.js';
import { DescriptionList, DescriptionListItem } from '@/vdb/components/ui/description-list.js';
import {
    Drawer,
    DrawerContent,
    DrawerDescription,
    DrawerFooter,
    DrawerHeader,
    DrawerTitle,
} from '@/vdb/components/ui/drawer.js';
import { Progress, ProgressLabel } from '@/vdb/components/ui/progress.js';
import {
    Sheet,
    SheetContent,
    SheetDescription,
    SheetFooter,
    SheetHeader,
    SheetTitle,
} from '@/vdb/components/ui/sheet.js';
import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import { toast } from '@/vdb/components/ui/sonner.js';
import { EmptyState } from '@/vdb/components/ui/state-views.js';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/vdb/components/ui/table.js';
import { ToggleGroup, ToggleGroupItem } from '@/vdb/components/ui/toggle-group.js';
import { api } from '@/vdb/graphql/api.js';
import { useIsMobile } from '@/vdb/hooks/use-mobile.js';
import { plural } from '@lingui/core/macro';
import { Plural, Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { CircleCheck, CircleDashed } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';

import { BuyerPrice } from '../../../../../common/prices/market-price/market-price-preview.js';
import type { VariantPriceList } from '../../../../../common/prices/use-variant-price-lists.js';
import type { PriceEditorData } from '../../hooks/use-price-editor-data.js';
import {
    usePriceEditorReview,
    type PriceEditorReview,
    type ReviewRowState,
} from '../../hooks/use-price-editor-review.js';
import type { PriceEditorSave } from '../../hooks/use-price-editor-save.js';
import { priceListListDocument } from '../../price-lists.graphql.js';
import { rowOutcome, rowsByVariant } from '../../utils/price-editor-review.js';

type Lists = Map<string, VariantPriceList>;

/**
 * Shows what buyers pay now and after the drafts are saved, before they are saved: each changed
 * variant in each Market its changed lists reach. Save stays off until every check has returned or
 * failed visibly. A side sheet on a large screen, a drawer on a phone.
 */
export function PriceReview({
    open,
    onOpenChange,
    data,
    editor,
}: Readonly<{
    open: boolean;
    onOpenChange: (open: boolean) => void;
    data: PriceEditorData;
    editor: PriceEditorSave;
}>) {
    const isMobile = useIsMobile();
    // The popup mounts its content only while it shows, so the checks run only then. Reopening
    // reads the earlier results from the query cache and checks them again.
    const panel = (
        <ReviewPanel data={data} editor={editor} isMobile={isMobile} onClose={() => onOpenChange(false)} />
    );
    if (isMobile) {
        return (
            <Drawer open={open} onOpenChange={onOpenChange}>
                <DrawerContent data-testid="price-review">{panel}</DrawerContent>
            </Drawer>
        );
    }
    return (
        <Sheet open={open} onOpenChange={onOpenChange}>
            <SheetContent size="xl" data-testid="price-review">
                {panel}
            </SheetContent>
        </Sheet>
    );
}

function ReviewPanel({
    data,
    editor,
    isMobile,
    onClose,
}: Readonly<{ data: PriceEditorData; editor: PriceEditorSave; isMobile: boolean; onClose: () => void }>) {
    const drafts = useMemo(() => [...editor.drafts.values()], [editor.drafts]);
    const review = usePriceEditorReview({
        drafts,
        stores: data.stores,
        storesFailed: data.storesFailed,
        retryStores: data.retry,
        global: data.global,
        precision: editor.precision,
        headers: data.readHeaders,
    });
    const named = useWinningLists(review, data);
    const lists = useMemo(
        () =>
            new Map([...data.columns, ...data.sharedDefaults, ...(named ?? [])].map(list => [list.id, list])),
        [data.columns, data.sharedDefaults, named],
    );
    const count = editor.drafts.size;
    const onSave = async () => {
        const result = await editor.save();
        onClose();
        if (result && result.saved === result.total) {
            const saved = result.saved;
            toast.success(plural(saved, { one: `Saved ${saved} price`, other: `Saved ${saved} prices` }));
        }
    };
    const title = <Plural value={count} one="Review # price change" other="Review # price changes" />;
    const description = <ReviewSummary review={review} parts={editor.parts} />;
    const variantIds = useMemo(() => data.variants.map(variant => variant.id), [data.variants]);
    const body = <ReviewBody review={review} lists={lists} variantIds={variantIds} isMobile={isMobile} />;
    const actions = (
        <>
            <Button type="button" variant="outline" onClick={onClose}>
                <Trans>Back</Trans>
            </Button>
            {review.retry && (
                <Button type="button" variant="outline" onClick={review.retry}>
                    <Trans>Retry</Trans>
                </Button>
            )}
            <Button
                type="button"
                disabled={!count || !review.settled || !!editor.progress}
                onClick={() => void onSave()}
            >
                <SaveLabel count={count} parts={editor.parts} />
            </Button>
        </>
    );
    if (isMobile) {
        return (
            <>
                <DrawerHeader>
                    <DrawerTitle>{title}</DrawerTitle>
                    <DrawerDescription render={<div />}>{description}</DrawerDescription>
                </DrawerHeader>
                <div className="min-h-0 flex-1 overflow-y-auto px-4 pt-2">{body}</div>
                <DrawerFooter>{actions}</DrawerFooter>
            </>
        );
    }
    return (
        <>
            <SheetHeader>
                <SheetTitle>{title}</SheetTitle>
                <SheetDescription render={<div />}>{description}</SheetDescription>
            </SheetHeader>
            <div className="px-4">{body}</div>
            <SheetFooter className="flex-row justify-end">{actions}</SheetFooter>
        </>
    );
}

/**
 * The lists that win a checked price and are not in the columns, so their names show. At most one
 * page of 100: a list beyond it shows its id.
 */
function useWinningLists(review: PriceEditorReview, data: PriceEditorData) {
    const known = new Set([...data.columns, ...data.sharedDefaults].map(list => list.id));
    const missing = [
        ...new Set(
            review.rows.flatMap(row =>
                row.result ? [row.result.current.priceListId, row.result.proposed?.priceListId] : [],
            ),
        ),
    ]
        .filter((id): id is string => !!id && !known.has(id))
        .sort((a, b) => a.localeCompare(b))
        .slice(0, 100);
    return useQuery({
        queryKey: ['priceEditorReviewLists', missing, data.listHeaders],
        enabled: missing.length > 0,
        retry: false,
        queryFn: async () =>
            (
                await api.query(
                    priceListListDocument,
                    { options: { filter: { id: { in: missing } }, take: missing.length } },
                    data.listHeaders,
                )
            ).priceLists.items,
    }).data;
}

/** The label of Save. More than one part says so, because each part saves on its own. */
function SaveLabel({ count, parts }: Readonly<{ count: number; parts: number }>) {
    if (parts > 1) {
        return (
            <Trans>
                Save {count} price changes in {parts} parts
            </Trans>
        );
    }
    return count ? (
        <Plural value={count} one="Save # price change" other="Save # price changes" />
    ) : (
        <Trans>Save</Trans>
    );
}

function ReviewSummary({ review, parts }: Readonly<{ review: PriceEditorReview; parts: number }>) {
    const { t } = useLingui();
    const { checked, markets, otherListWins } = review.counts;
    const unreached = review.unreached.length;
    const notFullyChecked = review.notFullyChecked.length;
    const seller = review.sellerDrafts.length;
    return (
        <div className="space-y-1" data-testid="price-review-summary">
            {review.settled ? (
                <p className="text-foreground">
                    {t`${plural(checked, { one: '# buyer price', other: '# buyer prices' })} checked in ${plural(markets, { one: '# Market', other: '# Markets' })}.`}
                </p>
            ) : review.stores === 'failed' ? (
                <p className="text-destructive-text">
                    <Trans>Not checked: the Markets could not be loaded</Trans>
                </p>
            ) : (
                <Progress value={review.requests.done} max={Math.max(review.requests.total, 1)}>
                    <ProgressLabel>
                        <Trans>Checking buyer prices…</Trans>
                    </ProgressLabel>
                </Progress>
            )}
            <p>
                <Trans>
                    For a guest buyer through each Market’s Sales Channel, with the Market’s tax setup. Carts,
                    promotions and delivery are not included.
                </Trans>
            </p>
            {otherListWins > 0 && (
                <p>
                    <Plural
                        value={otherListWins}
                        one="# buyer price stays the same because another list wins."
                        other="# buyer prices stay the same because another list wins."
                    />
                </p>
            )}
            {unreached > 0 && (
                <p>
                    <Plural
                        value={unreached}
                        one="# change applies in no Market that sells the variant."
                        other="# changes apply in no Market that sells the variant."
                    />
                </p>
            )}
            {notFullyChecked > 0 && (
                <p>
                    <Plural
                        value={notFullyChecked}
                        one="# change is not fully checked: it may apply in Markets that are not loaded."
                        other="# changes are not fully checked: they may apply in Markets that are not loaded."
                    />
                </p>
            )}
            {seller > 0 && (
                <p>
                    <Plural
                        value={seller}
                        one="# change to Seller prices is not checked."
                        other="# changes to Seller prices are not checked."
                    />
                </p>
            )}
            {parts > 1 && (
                <p>
                    <Trans>
                        Each part saves fully or not at all. If a part fails, the parts before it stay saved.
                    </Trans>
                </p>
            )}
        </div>
    );
}

type Filter = 'changes' | 'all';

function ReviewBody({
    review,
    lists,
    variantIds,
    isMobile,
}: Readonly<{
    review: PriceEditorReview;
    lists: Lists;
    /** The editor's variants in their order, which the review keeps. */
    variantIds: readonly string[];
    isMobile: boolean;
}>) {
    const [filter, setFilter] = useState<Filter>('changes');
    const shown = review.rows.filter(
        row => filter === 'all' || !row.result || rowOutcome(row, row.result).kind === 'changed',
    );
    const variants = rowsByVariant(shown, variantIds);
    const storeNames = new Set(review.rows.map(row => row.storeId)).size > 1;
    return (
        <div className="space-y-4 pb-4">
            <ToggleGroup
                variant="outline"
                size="sm"
                value={[filter]}
                onValueChange={values => {
                    // Keep one item pressed: a click on the pressed item clears the group.
                    if (values.length > 0) {
                        setFilter(values[0] as Filter);
                    }
                }}
            >
                <ToggleGroupItem value="changes">
                    <Trans>Changes only</Trans>
                </ToggleGroupItem>
                <ToggleGroupItem value="all">
                    <Trans>Everything checked</Trans>
                </ToggleGroupItem>
            </ToggleGroup>
            {!shown.length && review.settled && review.counts.checked > 0 ? (
                <EmptyState
                    size="sm"
                    icon={<CircleCheck />}
                    title={<Trans>No buyer price changes</Trans>}
                    description={<Trans>Every checked buyer price stays the same.</Trans>}
                />
            ) : !shown.length && review.settled ? (
                // Every change is in a Seller's list or applies in no Market, as the summary says.
                <EmptyState
                    size="sm"
                    icon={<CircleDashed />}
                    title={<Trans>No buyer prices checked</Trans>}
                    description={
                        <Trans>None of the changes applies in a Market that the review can check.</Trans>
                    }
                />
            ) : (
                variants.map(rows => (
                    <section
                        key={rows[0].variant.id}
                        className="space-y-2"
                        data-testid="price-review-variant"
                    >
                        <h3 className="text-style-card-title">{rows[0].variant.name}</h3>
                        {isMobile ? (
                            <ReviewList rows={rows} lists={lists} storeNames={storeNames} />
                        ) : (
                            <ReviewTable rows={rows} lists={lists} storeNames={storeNames} />
                        )}
                    </section>
                ))
            )}
        </div>
    );
}

/** The Market of a row, with its Store when the review spans Stores, and the tier past quantity 1. */
function MarketName({ row, storeNames }: Readonly<{ row: ReviewRowState; storeNames: boolean }>) {
    const minQuantity = row.quantity;
    return (
        <>
            {storeNames ? `${row.storeCode} · ${row.marketCode}` : row.marketCode}
            {minQuantity > 1 && (
                <span className="block text-xs font-normal text-muted-foreground tabular-nums">
                    <Trans>{minQuantity} or more</Trans>
                </span>
            )}
        </>
    );
}

function ReviewTable({
    rows,
    lists,
    storeNames,
}: Readonly<{ rows: ReviewRowState[]; lists: Lists; storeNames: boolean }>) {
    return (
        // Fixed widths line up the columns of every variant's table.
        <Table className="table-fixed">
            <TableHeader>
                <TableRow>
                    <TableHead className="w-1/5">
                        <Trans>Market</Trans>
                    </TableHead>
                    <TableHead className="w-2/5">
                        <Trans>Now</Trans>
                    </TableHead>
                    <TableHead className="w-2/5">
                        <Trans>After saving</Trans>
                    </TableHead>
                </TableRow>
            </TableHeader>
            <TableBody>
                {rows.map(row => (
                    <TableRow key={row.key} {...rowAttributes(row)}>
                        <TableCell className="align-top font-medium whitespace-normal break-words">
                            <MarketName row={row} storeNames={storeNames} />
                        </TableCell>
                        {row.result ? (
                            <>
                                <TableCell className="align-top whitespace-normal">
                                    <BuyerPrice
                                        result={row.result.current}
                                        currencyCode={row.result.currencyCode}
                                        lists={lists}
                                    />
                                </TableCell>
                                <TableCell className="align-top whitespace-normal">
                                    <After row={row} lists={lists} />
                                </TableCell>
                            </>
                        ) : (
                            <TableCell colSpan={2} className="align-top whitespace-normal">
                                <NotCheckedText row={row} />
                            </TableCell>
                        )}
                    </TableRow>
                ))}
            </TableBody>
        </Table>
    );
}

function ReviewList({
    rows,
    lists,
    storeNames,
}: Readonly<{ rows: ReviewRowState[]; lists: Lists; storeNames: boolean }>) {
    return (
        <ul className="divide-y rounded-md border">
            {rows.map(row => (
                <li key={row.key} className="space-y-2 p-3 text-sm" {...rowAttributes(row)}>
                    <p className="font-medium">
                        <MarketName row={row} storeNames={storeNames} />
                    </p>
                    {row.result ? (
                        <DescriptionList orientation="horizontal">
                            <DescriptionListItem label={<Trans>Now</Trans>}>
                                <BuyerPrice
                                    result={row.result.current}
                                    currencyCode={row.result.currencyCode}
                                    lists={lists}
                                />
                            </DescriptionListItem>
                            <DescriptionListItem label={<Trans>After saving</Trans>}>
                                <After row={row} lists={lists} />
                            </DescriptionListItem>
                        </DescriptionList>
                    ) : (
                        <NotCheckedText row={row} />
                    )}
                </li>
            ))}
        </ul>
    );
}

function rowAttributes(row: ReviewRowState) {
    return {
        'data-testid': 'price-review-row',
        'data-market': row.marketCode,
        'data-quantity': row.quantity,
        'data-outcome': row.result ? rowOutcome(row, row.result).kind : row.notChecked,
    };
}

/** The price after saving, and why it stays the same when another list wins. */
function After({ row, lists }: Readonly<{ row: ReviewRowState; lists: Lists }>) {
    const { t } = useLingui();
    if (!row.result) {
        return null;
    }
    const outcome = rowOutcome(row, row.result);
    const proposed = row.result.proposed ?? row.result.current;
    let note: ReactNode;
    if (outcome.kind === 'otherListWins') {
        // The same words as an unnamed source, so a list without a name reads the same everywhere.
        const name = lists.get(outcome.priceListId)?.name ?? t`Price list ${outcome.priceListId}`;
        note = <Trans>Unchanged: {name} wins</Trans>;
    } else if (outcome.kind === 'unchanged') {
        note = <Trans>Unchanged</Trans>;
    }
    return (
        <div className="space-y-1">
            <BuyerPrice result={proposed} currencyCode={row.result.currencyCode} lists={lists} />
            {note && <p className="text-xs text-muted-foreground">{note}</p>}
        </div>
    );
}

function NotCheckedText({ row }: Readonly<{ row: ReviewRowState }>) {
    switch (row.notChecked) {
        case 'loading':
            return <Skeleton className="h-5 w-40" />;
        case 'forbidden':
            return (
                <p className="text-muted-foreground">
                    <Trans>Not checked: your role can't preview this Store</Trans>
                </p>
            );
        case 'noChannel':
            return (
                <p className="text-muted-foreground">
                    <Trans>Not checked: no Sales Channel sells in this Market</Trans>
                </p>
            );
        default:
            return (
                <p className="text-muted-foreground">
                    <Trans>Not checked: the check failed</Trans>
                </p>
            );
    }
}
