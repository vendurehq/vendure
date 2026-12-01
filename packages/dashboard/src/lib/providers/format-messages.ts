import { ph } from '@lingui/core/macro';
import { useLingui } from '@lingui/react/macro';
import type { FormatMessages } from '@vendure-io/ui/components/molecules/format-provider';
import { useMemo } from 'react';

/**
 * @description
 * The `@vendure-io/ui` default texts in the dashboard's display language, for
 * `FormatProvider`'s `messages`. Only the components the dashboard renders are
 * listed; every other text stays the library's English default. A label prop
 * passed to a component still wins over these.
 *
 * The library fills placeholders such as `{label}` itself, so a text with a
 * placeholder passes the library's token (for example `'{column}'`) as the
 * Lingui value. The translated text then reaches the library with the token
 * still in it.
 */
export function useFormatMessages(): FormatMessages {
    const { t } = useLingui();
    return useMemo(
        () => ({
            breadcrumb: {
                loading: t`Loading…`,
                retry: t`Try again`,
                empty: t`No results found`,
                more: t`More`,
                // Lower case, like the library's default: tests and extensions find the landmark by it.
                nav: t`breadcrumb`,
            },
            combobox: {
                loading: t`Loading…`,
                open: t`Open options`,
                clear: t`Clear`,
                remove: t`Remove`,
                clearAll: t`Clear all`,
                more: t`${ph({ count: '{count}' })} more`,
            },
            comboboxFreeText: {
                loading: t`Loading…`,
            },
            confirmDialog: {
                loading: t`Loading…`,
                confirm: t`Confirm`,
                cancel: t`Cancel`,
            },
            copyButton: {
                copy: t`Copy`,
                copied: t`Copied`,
            },
            loadingState: {
                loading: t`Loading…`,
            },
            multiSelect: {
                loading: t`Loading…`,
                placeholder: t`Select items`,
                empty: t`No results found`,
                remove: t`Remove ${ph({ name: '{label}' })}`,
                armed: t`${ph({ label: '{label}' })} marked. Press Backspace again to remove it.`,
            },
            passwordInput: {
                showPassword: t`Show password`,
                hidePassword: t`Hide password`,
            },
            money: {
                loading: t`Loading amount`,
            },
            dateTime: {
                loading: t`Loading date`,
            },
            relativeTime: {
                loading: t`Loading time`,
            },
            dateTimePicker: {
                clear: t`Clear date and time`,
                time: t`Time`,
                placeholder: t`Pick a date and time`,
            },
            dateRangePicker: {
                clear: t`Clear date range`,
                placeholder: t`Select date range`,
            },
            dataTable: {
                filterValue: t`Value`,
                empty: t`No results`,
                selectAllRows: t`Select all rows`,
                selectAllOnPage: t`Select all on this page`,
                clearPageSelection: t`Clear selection on this page`,
                selectRow: t`Select row ${ph({ row: '{row}' })}`,
                rowActions: t`Open row actions`,
                columnsTrigger: t`Columns`,
                columnsHeading: t`Toggle columns`,
                clearFilters: t`Clear filters`,
                removeFilter: t`Remove ${ph({ label: '{column}' })} filter`,
                sortLabel: t`Sort by ${ph({ display: '{column}' })}`,
                filtersCollapsed: t`${ph({ count: '{count}' })} filters`,
            },
            tablePagination: {
                nav: t`Pagination`,
                previous: t`Go to previous page`,
                next: t`Go to next page`,
                pageSize: t`Items per page`,
                range: t`${ph({ start: '{start}' })}–${ph({ end: '{end}' })} of ${ph({ total: '{total}' })}`,
                rangeEmpty: t`0 of 0`,
            },
            errorState: {
                title: t`Something went wrong`,
                retry: t`Try again`,
            },
            idChip: {
                copy: t`Copy`,
                copied: t`Copied`,
            },
            pagination: {
                nav: t`pagination`,
                previous: t`Go to previous page`,
                previousText: t`Previous`,
                next: t`Go to next page`,
                nextText: t`Next`,
                more: t`More pages`,
            },
            spinner: {
                loading: t`Loading…`,
            },
            dialog: {
                close: t`Close`,
            },
            sheet: {
                close: t`Close`,
            },
            sidebar: {
                mobileTitle: t`Sidebar`,
                mobileDescription: t`Displays the mobile sidebar.`,
                toggle: t`Toggle sidebar`,
            },
        }),
        [t],
    );
}
