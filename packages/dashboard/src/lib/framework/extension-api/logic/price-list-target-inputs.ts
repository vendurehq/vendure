import { DashboardPriceListTargetInputDefinition } from '@/vdb/framework/extension-api/types/index.js';

import { globalRegistry } from '../../registry/global-registry.js';

export function registerPriceListTargetInputExtensions(
    inputs: DashboardPriceListTargetInputDefinition[] = [],
) {
    if (inputs.length === 0) {
        return;
    }
    globalRegistry.set('priceListTargetInputs', inputMap => {
        for (const input of inputs) {
            if (inputMap.has(input.type)) {
                console.warn(
                    `The price list target type "${input.type}" already has an input registered. ` +
                        `The existing input will be replaced.`,
                );
            }
            inputMap.set(input.type, input);
        }
        return inputMap;
    });
}
