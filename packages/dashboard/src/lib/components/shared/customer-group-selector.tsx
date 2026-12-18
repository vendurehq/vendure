import { Button } from '@/vdb/components/ui/button.js';
import {
    Combobox,
    ComboboxContent,
    ComboboxEmpty,
    ComboboxInput,
    ComboboxItem,
    ComboboxList,
} from '@/vdb/components/ui/combobox.js';
import { graphql } from '@/vdb/graphql/graphql.js';
import { useLocalScope } from '@/vdb/hooks/use-local-scope.js';
import { useScopedApi } from '@/vdb/hooks/use-scoped-api.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { ComboboxPrimitive } from '@vendure-io/ui/lib/base-ui';
import { Plus } from 'lucide-react';
import { useId, useRef, useState } from 'react';

const customerGroupsDocument = graphql(`
    query GetCustomerGroups($options: CustomerGroupListOptions) {
        customerGroups(options: $options) {
            items {
                id
                name
            }
        }
    }
`);

type CustomerGroup = { id: string; name: string };

export interface CustomerGroupSelectorProps {
    onSelect: (value: { id: string; name: string }) => void;
    readOnly?: boolean;
}

export function CustomerGroupSelector(props: CustomerGroupSelectorProps) {
    const { t } = useLingui();
    const [open, setOpen] = useState(false);
    const anchor = useRef<HTMLButtonElement>(null);
    const labelId = useId();

    // Customer groups are in a customer pool: on a page in its own Store, list those of its pool
    const scopedApi = useScopedApi();
    const scopeKey = useLocalScope()?.queryKey;
    const { data: groups, isLoading } = useQuery({
        // Not `['customerGroups', id]`, the key of one group in `CustomerGroupInput`
        queryKey: ['customerGroups', 'list', scopeKey],
        queryFn: () =>
            scopedApi.query(customerGroupsDocument, {
                options: {
                    sort: { name: 'ASC' },
                },
            }),
    });

    return (
        <Combobox
            items={groups?.customerGroups.items ?? []}
            value={null}
            onValueChange={(group: CustomerGroup | null) => {
                if (group) {
                    props.onSelect(group);
                    setOpen(false);
                }
            }}
            open={open}
            onOpenChange={setOpen}
            itemToStringLabel={(group: CustomerGroup) => group.name}
            isItemEqualToValue={(a: CustomerGroup, b: CustomerGroup) => a.id === b.id}
            isLoading={isLoading}
            disabled={props.readOnly}
        >
            <ComboboxPrimitive.Trigger
                ref={anchor}
                aria-labelledby={labelId}
                render={<Button variant="outline" size="sm" type="button" />}
            >
                <Plus />
                <span id={labelId}>
                    <Trans>Add customer groups</Trans>
                </span>
            </ComboboxPrimitive.Trigger>
            <ComboboxContent anchor={anchor} className="w-80">
                <ComboboxInput
                    aria-label={t`Search customer groups`}
                    placeholder={t`Search customer groups`}
                    showTrigger={false}
                />
                <ComboboxEmpty>
                    <Trans>No results</Trans>
                </ComboboxEmpty>
                <ComboboxList>
                    {(group: CustomerGroup) => (
                        <ComboboxItem key={group.id} value={group}>
                            {group.name}
                        </ComboboxItem>
                    )}
                </ComboboxList>
            </ComboboxContent>
        </Combobox>
    );
}
