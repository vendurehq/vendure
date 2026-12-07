import { DashboardPriceListTargetInputDefinition } from '@/vdb/framework/extension-api/types/index.js';

import { globalRegistry } from '../registry/global-registry.js';

globalRegistry.register('priceListTargetInputs', new Map<string, DashboardPriceListTargetInputDefinition>());

/**
 * @description
 * The inputs which extensions registered for price list target types, through
 * `priceListTargetInputs` in `defineDashboardExtension`.
 *
 * @docsCategory extensions-api
 * @docsPage PriceListTargetInputs
 * @since 4.0.0
 */
export function getPriceListTargetInputExtensions(): DashboardPriceListTargetInputDefinition[] {
    return Array.from(globalRegistry.get('priceListTargetInputs').values());
}
