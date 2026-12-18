import { omnichannelMarketsScenario } from './01-omnichannel-markets';
import { multiBrandPoolsScenario } from './02-multi-brand-pools';
import { marketplaceScenario } from './03-marketplace';
import { b2bPricingVisibilityScenario } from './04-b2b-pricing-visibility';
import { readinessAndScaleScenario } from './05-readiness-and-scale';
import { DevScenario } from './types';

export const DEV_SCENARIOS: DevScenario[] = [
    omnichannelMarketsScenario,
    multiBrandPoolsScenario,
    marketplaceScenario,
    b2bPricingVisibilityScenario,
    readinessAndScaleScenario,
];

export function getScenarioById(id: string): DevScenario | undefined {
    return DEV_SCENARIOS.find(s => s.id === id);
}
