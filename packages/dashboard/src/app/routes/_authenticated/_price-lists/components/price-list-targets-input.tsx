import { Button } from '@/vdb/components/ui/button.js';
import { NativeSelect, NativeSelectOption } from '@/vdb/components/ui/native-select.js';
import { Trans, useLingui } from '@lingui/react/macro';
import { PlusIcon, Trash } from 'lucide-react';

import { usePriceListTargetTypes } from '../hooks/use-price-list-targets.js';
import { PriceListTargetValue } from '../utils/price-list-input.js';
import { PriceListTargetIdInput } from './price-list-target-id-input.js';

export interface PriceListTargetsInputProps {
    value: PriceListTargetValue[] | undefined | null;
    onChange: (value: PriceListTargetValue[]) => void;
}

/**
 * Edits who a price list is for: one row per target, with a type select and the input of the
 * type. A buyer who matches any target gets the list.
 *
 * Placeholder UI: the types come from `usePriceListTargetTypes`, so a redesign only replaces
 * this file and `price-list-target-id-input.tsx`.
 */
export function PriceListTargetsInput({ value, onChange }: Readonly<PriceListTargetsInputProps>) {
    const { t } = useLingui();
    const targets = value ?? [];
    const { types, inputFor } = usePriceListTargetTypes(targets.map(target => target.type));
    const update = (index: number, target: PriceListTargetValue) =>
        onChange(targets.map((existing, i) => (i === index ? target : existing)));

    return (
        <div className="flex flex-col gap-2" data-testid="price-list-targets">
            {targets.map((target, index) => (
                <div key={index} className="flex items-center gap-2" data-testid="price-list-target-row">
                    <NativeSelect
                        aria-label={t`Target type`}
                        value={target.type}
                        onChange={event => update(index, { type: event.target.value, targetId: null })}
                    >
                        {types.map(option => (
                            <NativeSelectOption key={option.type} value={option.type}>
                                {option.label}
                            </NativeSelectOption>
                        ))}
                    </NativeSelect>
                    <PriceListTargetIdInput
                        type={target.type}
                        value={target.targetId ?? undefined}
                        onChange={targetId => update(index, { type: target.type, targetId })}
                        extensionInput={inputFor(target.type)}
                    />
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label={t`Remove target`}
                        onClick={() => onChange(targets.filter((_, i) => i !== index))}
                    >
                        <Trash className="size-4" />
                    </Button>
                </div>
            ))}
            <div>
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => onChange([...targets, { type: 'customerGroup', targetId: null }])}
                >
                    <PlusIcon className="size-4" />
                    <Trans>Add target</Trans>
                </Button>
            </div>
        </div>
    );
}
