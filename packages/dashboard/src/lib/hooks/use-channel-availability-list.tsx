import { Trans, useLingui } from '@lingui/react/macro';

import { BooleanDisplayBadge } from '@/vdb/components/data-display/boolean.js';
import { FacetedFilter } from '@/vdb/components/data-table/data-table.js';
import { ChannelAvailabilityBadge } from '@/vdb/components/shared/channel-availability.js';
import { ColumnDefWithMetaDependencies } from '@/vdb/components/shared/paginated-list-data-table.js';
import { useChannel } from '@/vdb/hooks/use-channel.js';

// Not a field of the list query: the faceted filter is turned into a filter on `enabled` and
// `enabledInChannel` by `transformVariables` below.
const FILTER_ID = 'channelAvailability';

const availabilityFilters: Record<'enabled' | 'hidden' | 'disabled', Record<string, unknown>> = {
    enabled: { _and: [{ enabled: { eq: true } }, { enabledInChannel: { eq: true } }] },
    hidden: { _and: [{ enabled: { eq: true } }, { enabledInChannel: { eq: false } }] },
    disabled: { enabled: { eq: false } },
};

function transformChannelAvailabilityFilter<V>(variables: V): V {
    const options = (variables as { options?: { filter?: { _and?: Array<Record<string, any>> } } }).options;
    const conditions = options?.filter?._and;
    if (!options?.filter || !conditions?.some(c => FILTER_ID in c)) {
        return variables;
    }
    const _and = conditions.map(condition => {
        const selected = condition[FILTER_ID]?.in as string[] | undefined;
        if (!selected) {
            return condition;
        }
        return {
            _or: selected
                .filter((a): a is keyof typeof availabilityFilters => a in availabilityFilters)
                .map(a => availabilityFilters[a]),
        };
    });
    return { ...variables, options: { ...options, filter: { ...options.filter, _and } } };
}

const STATUS_COLUMN_WIDTH = '9rem';

/**
 * @description
 * Returns what a Product or ProductVariant `ListPage` needs to show whether each row is available
 * in the active Channel. With more than one Channel:
 *
 * - `statusColumn` (for `customizeColumns.enabled`) turns the Enabled column into a Status column
 *   showing a {@link ChannelAvailabilityBadge}: Enabled, Hidden (in this Channel) or Disabled.
 * - `facetedFilter` (for `facetedFilters[filterId]`) is a matching Status filter. It needs a
 *   hidden column registered under `filterId` (`additionalColumns[filterId] = filterColumn`) and
 *   `transformVariables`, which turns it into a filter on `enabled` and `enabledInChannel`.
 *
 * With a single Channel, `statusColumn` only sets the column's width and `facetedFilter` is
 * `undefined`, so the list keeps its Enabled column.
 *
 * @example
 * ```tsx
 * const channelAvailability = useChannelAvailabilityList();
 * <ListPage
 *     customizeColumns={{
 *         enabled: channelAvailability.statusColumn,
 *         enabledInChannel: channelAvailability.enabledInChannelColumn,
 *     }}
 *     additionalColumns={{ [channelAvailability.filterId]: channelAvailability.filterColumn }}
 *     facetedFilters={{ [channelAvailability.filterId]: channelAvailability.facetedFilter }}
 *     transformVariables={channelAvailability.transformVariables}
 *     ...
 * />
 * ```
 *
 * @docsCategory hooks
 * @since 4.0.0
 */
export function useChannelAvailabilityList(): {
    statusColumn: ColumnDefWithMetaDependencies<any>;
    enabledInChannelColumn: ColumnDefWithMetaDependencies<any>;
    filterId: typeof FILTER_ID;
    filterColumn: ColumnDefWithMetaDependencies<any>;
    facetedFilter: FacetedFilter | undefined;
    transformVariables: typeof transformChannelAvailabilityFilter;
} {
    const { t } = useLingui();
    const { channels } = useChannel();
    const multiChannel = channels.length > 1;
    // The width holds the column still while the list loads (the widest badge fits).
    const statusColumn: ColumnDefWithMetaDependencies<any> = multiChannel
        ? {
              header: () => <Trans>Status</Trans>,
              meta: {
                  dependencies: ['enabledInChannel'],
                  width: STATUS_COLUMN_WIDTH,
                  contentInset: 'status-badge',
              },
              // The Status filter covers `enabled`, so a second filter of the same name is left out.
              enableColumnFilter: false,
              cell: ({ row }) => (
                  <ChannelAvailabilityBadge
                      enabled={row.original.enabled}
                      enabledInChannel={row.original.enabledInChannel}
                  />
              ),
          }
        : { meta: { width: STATUS_COLUMN_WIDTH, contentInset: 'status-badge' } };
    // Hidden by default: the Status column already covers it. Table settings saved before the field
    // existed show it, so it can be hidden. It follows the Status rule: "Yes" is the normal state and
    // shows only on row hover, "No" always shows.
    const enabledInChannelColumn: ColumnDefWithMetaDependencies<any> = {
        header: () => <Trans>In channel</Trans>,
        cell: ({ row }) => (
            <BooleanDisplayBadge
                value={row.original.enabledInChannel}
                labelTrue={t`Yes`}
                labelFalse={t`No`}
            />
        ),
        enableColumnFilter: false,
    };
    const filterColumn: ColumnDefWithMetaDependencies<any> = {
        header: '',
        cell: () => null,
        enableSorting: false,
        enableHiding: false,
        enableColumnFilter: false,
    };
    const facetedFilter = multiChannel
        ? {
              title: t`Status`,
              options: [
                  { label: t`Enabled`, value: 'enabled' },
                  { label: t`Hidden in this channel`, value: 'hidden' },
                  { label: t`Disabled`, value: 'disabled' },
              ],
          }
        : undefined;
    return {
        statusColumn,
        enabledInChannelColumn,
        filterId: FILTER_ID,
        filterColumn,
        facetedFilter,
        transformVariables: transformChannelAvailabilityFilter,
    };
}
