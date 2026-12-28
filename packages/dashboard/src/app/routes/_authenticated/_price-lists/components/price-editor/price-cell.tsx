import {
    InputGroup,
    InputGroupAddon,
    InputGroupButton,
    InputGroupInput,
    InputGroupText,
} from '@/vdb/components/ui/input-group.js';
import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import { StatusBadge } from '@/vdb/components/ui/status-badge.js';
import { useLocalFormat } from '@/vdb/hooks/use-local-format.js';
import { cn } from '@/vdb/lib/utils.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { Trash2 } from 'lucide-react';
import { useRef, useState, type KeyboardEvent } from 'react';

import type { VariantPriceList } from '../../../../../common/prices/use-variant-price-lists.js';
import type { PriceCell } from '../../utils/price-editor-cells.js';
import type { Draft, EntryType, ValueError } from '../../utils/price-editor-drafts.js';

/**
 * The value of a cell: a price, a discount, the first quantity tier or the tier below, what buyers
 * get without an entry, or why none applies.
 */
export function PriceCellView({ cell, list }: Readonly<{ cell: PriceCell; list: VariantPriceList }>) {
    const { t } = useLingui();
    const { formatCurrency } = useLocalFormat();
    switch (cell.kind) {
        case 'price':
            return <span className="tabular-nums">{formatCurrency(cell.amount, list.currencyCode)}</span>;
        case 'percentage': {
            const value = cell.percentage;
            return <span className="tabular-nums">{t`${value}% off`}</span>;
        }
        case 'tiered':
        case 'lowerTier': {
            // A tier row without its own entry shows the tier below it, muted, as an inherited price.
            const { entry } = cell;
            const value = entry.percentage;
            const minQuantity = entry.minQuantity;
            return (
                <span className={cn('flex flex-col', cell.kind === 'lowerTier' && 'text-muted-foreground')}>
                    <span className="tabular-nums">
                        {entry.type === 'PERCENTAGE_DISCOUNT'
                            ? t`${value}% off`
                            : formatCurrency(entry.price ?? 0, list.currencyCode)}
                    </span>
                    <span className="text-xs text-muted-foreground tabular-nums">{t`From ${minQuantity}`}</span>
                </span>
            );
        }
        case 'inherited': {
            const listName = cell.from.name;
            return (
                <span className="flex flex-col text-muted-foreground">
                    <span className="tabular-nums">{formatCurrency(cell.amount, list.currencyCode)}</span>
                    <span className="truncate text-xs">{t`from ${listName}`}</span>
                </span>
            );
        }
        case 'listWide': {
            const percentage = Math.abs(cell.percentage);
            return (
                <span className="text-muted-foreground">
                    {cell.percentage < 0
                        ? t`${percentage}% markup list-wide`
                        : t`${percentage}% off list-wide`}
                </span>
            );
        }
        case 'missing':
            return (
                <StatusBadge appearance="icon" tone="warning">
                    <Trans>Missing</Trans>
                </StatusBadge>
            );
        case 'notSet':
            return (
                <span className="text-muted-foreground">
                    <Trans>Not set</Trans>
                </span>
            );
        case 'notListed':
            return (
                <span className="text-muted-foreground">
                    <Trans>Not listed</Trans>
                </span>
            );
        case 'overflow':
            return <span className="text-muted-foreground">—</span>;
        case 'loading':
            return (
                <>
                    <Skeleton className="ms-auto h-4 w-16" />
                    <span className="sr-only">
                        <Trans>Loading</Trans>
                    </span>
                </>
            );
    }
}

/** How an edit ended: the key that committed it, or a blur. */
export type CommitKey = 'Enter' | 'Tab' | 'ShiftTab' | 'blur';

/**
 * The input of a cell being edited. It starts with `initial`, and the addon shows what the value
 * is: the list's currency, or `%` for a discount. Enter and Tab commit, Escape cancels, and
 * leaving the input commits. A blank value changes nothing, so the input shows `initial` again:
 * removing a price is its own action.
 */
export function PriceCellInput({
    initial,
    type,
    list,
    label,
    onCommit,
    onCancel,
    onRemove,
    autoFocus = true,
}: Readonly<{
    initial: string;
    type: EntryType;
    list: VariantPriceList;
    label: string;
    /** Returns true when it moved focus itself, so that Tab does not move it again. */
    onCommit: (text: string, key: CommitKey) => boolean | void;
    onCancel?: () => void;
    /** Shown as a button in the input when the cell has a stored entry to remove. */
    onRemove?: () => void;
    autoFocus?: boolean;
}>) {
    const { t } = useLingui();
    const [value, setValue] = useState(initial);
    // A commit or cancel unmounts the input in the grid, and the blur that follows must not commit again.
    const ended = useRef(false);
    const end = (run: () => void) => {
        if (!ended.current) {
            ended.current = true;
            run();
        }
    };
    const commit = (key: CommitKey, event?: KeyboardEvent<HTMLInputElement>) =>
        end(() => {
            if (!value.trim()) {
                setValue(initial);
            }
            if (onCommit(value, key)) {
                event?.preventDefault();
            }
        });
    const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
        event.stopPropagation();
        if (event.key === 'Enter') {
            event.preventDefault();
            commit('Enter');
        } else if (event.key === 'Tab') {
            commit(event.shiftKey ? 'ShiftTab' : 'Tab', event);
        } else if (event.key === 'Escape' && onCancel) {
            event.preventDefault();
            end(onCancel);
        }
    };
    const percent = value.trim().endsWith('%') || type === 'PERCENTAGE_DISCOUNT';
    return (
        <InputGroup size="sm" className="bg-background">
            <InputGroupInput
                // The grid moves focus into the input as soon as an edit starts.
                autoFocus={autoFocus}
                aria-label={label}
                inputMode="decimal"
                className="text-end tabular-nums"
                value={value}
                onChange={event => setValue(event.target.value)}
                onKeyDown={onKeyDown}
                onFocus={event => {
                    ended.current = false;
                    const length = event.target.value.length;
                    event.target.setSelectionRange(length, length);
                }}
                onBlur={() => commit('blur')}
            />
            <InputGroupAddon align="inline-end">
                <InputGroupText>{percent ? '%' : list.currencyCode}</InputGroupText>
                {onRemove && (
                    <InputGroupButton size="icon-xs" aria-label={t`Remove price`} onClick={onRemove}>
                        <Trash2 />
                    </InputGroupButton>
                )}
            </InputGroupAddon>
        </InputGroup>
    );
}

/**
 * A cell with its draft: a removal says so above what buyers get instead, a value that is not a
 * price shows as typed, and any other cell shows what buyers get once the drafts are saved.
 */
export function DraftCellView({
    cell,
    list,
    draft,
    invalid,
}: Readonly<{ cell: PriceCell; list: VariantPriceList; draft: Draft | undefined; invalid: boolean }>) {
    if (draft?.change.kind === 'remove') {
        return (
            <span className="flex flex-col items-end">
                <span className="text-xs text-muted-foreground">
                    <Trans>Removed</Trans>
                </span>
                <PriceCellView cell={cell} list={list} />
            </span>
        );
    }
    if (draft && invalid && draft.change.kind === 'set') {
        const suffix = draft.change.type === 'PERCENTAGE_DISCOUNT' ? '%' : '';
        return <span className="break-all">{draft.change.value + suffix}</span>;
    }
    return <PriceCellView cell={cell} list={list} />;
}

/** Why a typed value is not a price, in words. */
export function useValueErrorMessage() {
    const { t } = useLingui();
    return (error: ValueError) => {
        switch (error) {
            case 'notANumber':
                return t`Not a price. Type an amount such as 12.50, or a discount such as 10%.`;
            case 'ambiguous':
                return t`Ambiguous: a comma followed by three digits could be a decimal point or a thousands separator. Use a dot for decimals.`;
            case 'decimals':
                return t`Too many decimals`;
            case 'percentRange':
                return t`A discount is above 0% and at most 100%.`;
            case 'fixedOnly':
                return t`This list takes fixed prices only`;
        }
    };
}
