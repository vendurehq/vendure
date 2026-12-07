import { CustomerGroupSelector } from '@/vdb/components/shared/customer-group-selector.js';
import { CustomerSelector } from '@/vdb/components/shared/customer-selector.js';
import { Input } from '@/vdb/components/ui/input.js';
import { NativeSelect, NativeSelectOption } from '@/vdb/components/ui/native-select.js';
import { PriceListTargetInputProps } from '@/vdb/framework/extension-api/types/index.js';
import { Trans, useLingui } from '@lingui/react/macro';
import React from 'react';

import { usePriceListSalesChannels, usePriceListTargetLabel } from '../hooks/use-price-list-target-label.js';

export interface PriceListTargetIdInputProps extends PriceListTargetInputProps {
    type: string;
    /** The input an extension registered for the type, if any. */
    extensionInput?: React.ComponentType<PriceListTargetInputProps>;
}

/**
 * The input for the `targetId` of one target: a selector for the built-in types, the input an
 * extension registered, or a text input. Public targets have none.
 *
 * Placeholder UI: a redesign replaces this file.
 */
export function PriceListTargetIdInput({
    type,
    value,
    onChange,
    extensionInput: ExtensionInput,
}: Readonly<PriceListTargetIdInputProps>) {
    const { t } = useLingui();
    const label = usePriceListTargetLabel(type, value);
    const salesChannels = usePriceListSalesChannels(type === 'salesChannel');

    if (type === 'public') {
        return null;
    }
    if (ExtensionInput) {
        return <ExtensionInput value={value} onChange={onChange} />;
    }
    const picked = value ? (
        <span className="text-sm" data-testid="price-list-target-picked">
            {label ?? value}
        </span>
    ) : (
        <span className="text-sm text-muted-foreground">
            <Trans>None picked</Trans>
        </span>
    );
    switch (type) {
        case 'customerGroup':
            return (
                <div className="flex items-center gap-2">
                    <CustomerGroupSelector onSelect={group => onChange(group.id)} />
                    {picked}
                </div>
            );
        case 'customer':
            return (
                <div className="flex items-center gap-2">
                    <CustomerSelector
                        onSelect={customer => onChange(customer.id)}
                        label={t`Pick a customer`}
                    />
                    {picked}
                </div>
            );
        case 'salesChannel':
            return (
                <NativeSelect
                    aria-label={t`Sales channel`}
                    value={value ?? ''}
                    onChange={event => onChange(event.target.value || undefined)}
                >
                    <NativeSelectOption value="">{t`Pick a sales channel`}</NativeSelectOption>
                    {salesChannels.map(channel => (
                        <NativeSelectOption key={channel.id} value={channel.id}>
                            {channel.code}
                        </NativeSelectOption>
                    ))}
                </NativeSelect>
            );
        default:
            return (
                <Input
                    aria-label={t`Target id`}
                    value={value ?? ''}
                    onChange={event => onChange(event.target.value || undefined)}
                />
            );
    }
}
