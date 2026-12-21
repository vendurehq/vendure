import { getPriceListTargetInputExtensions } from '@/vdb/framework/price-list/price-list-target-input-extensions.js';
import { useLingui } from '@lingui/react/macro';
import { useMemo } from 'react';

import { targetTypeOptions } from '../../../../common/prices/price-list-input.js';

/**
 * The target types the targets input offers, with their labels, and the inputs that extensions
 * registered (`priceListTargetInputs`).
 */
export function usePriceListTargetTypes(currentTypes: string[]) {
    const { t } = useLingui();
    const extensions = getPriceListTargetInputExtensions();
    const currentKey = currentTypes.join(',');
    return useMemo(() => {
        const builtInLabels: Record<string, string> = {
            public: t`Everyone`,
            customerGroup: t`Customer group`,
            customer: t`Customer`,
            salesChannel: t`Sales Channel`,
        };
        const extensionsByType = new Map(extensions.map(e => [e.type, e]));
        const types = targetTypeOptions(
            extensions.map(e => e.type),
            currentKey ? currentKey.split(',') : [],
        );
        return {
            types: types.map(type => ({
                type,
                label: builtInLabels[type] ?? extensionsByType.get(type)?.label ?? type,
            })),
            inputFor: (type: string) => extensionsByType.get(type)?.component,
        };
    }, [currentKey, extensions.length, t]);
}
