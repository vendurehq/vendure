import { StoreColorSwatch } from '@/vdb/components/shared/store-identity.js';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/vdb/components/ui/select.js';
import { StoreColor, storeColorValues, useStoreColors } from '@/vdb/hooks/use-store-colors.js';
import { Trans } from '@lingui/react/macro';
import type { ReactNode } from 'react';

const colorLabels: Record<StoreColor, ReactNode> = {
    neutral: <Trans>Neutral</Trans>,
    'viz-1': <Trans>Color 1</Trans>,
    'viz-2': <Trans>Color 2</Trans>,
    'viz-3': <Trans>Color 3</Trans>,
    'viz-4': <Trans>Color 4</Trans>,
    'viz-5': <Trans>Color 5</Trans>,
};

function StoreColorLabel({ color }: { color: StoreColor }) {
    return (
        <span className="flex min-w-0 items-center gap-2">
            <StoreColorSwatch color={color} />
            <span className="truncate">{colorLabels[color]}</span>
        </span>
    );
}

export function StoreColorPicker({ storeId }: { storeId: string }) {
    const { getColor, setColor, canEdit, isAvailable, isSaving } = useStoreColors();

    if (!isAvailable || !canEdit) {
        return null;
    }

    const selectedColor = getColor(storeId);

    return (
        <Select
            value={selectedColor}
            onValueChange={value => value && setColor(storeId, value as StoreColor)}
            disabled={isSaving}
        >
            <SelectTrigger className="w-full">
                <SelectValue>{(value: StoreColor) => <StoreColorLabel color={value} />}</SelectValue>
            </SelectTrigger>
            <SelectContent>
                {storeColorValues.map(color => (
                    <SelectItem key={color} value={color}>
                        <StoreColorLabel color={color} />
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    );
}
