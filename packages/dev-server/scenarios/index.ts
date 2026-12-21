import { ScenarioPack } from '@vendure/core';

import { omnichannelMarketsScenario, omnichannelMarketsScenarioConfig } from './01-omnichannel-markets';
import { multiBrandPoolsScenario, multiBrandPoolsScenarioConfig } from './02-multi-brand-pools';
import { marketplaceScenario, marketplaceScenarioConfig } from './03-marketplace';
import {
    b2bPricingVisibilityScenario,
    b2bPricingVisibilityScenarioConfig,
} from './04-b2b-pricing-visibility';
import { readinessAndScaleScenario } from './05-readiness-and-scale';
import { ScenarioConfigCustomizer } from './types';

export const DEV_SCENARIO_PACKS: ScenarioPack[] = [
    omnichannelMarketsScenario,
    multiBrandPoolsScenario,
    marketplaceScenario,
    b2bPricingVisibilityScenario,
    readinessAndScaleScenario,
];

/** The config a scenario pack needs, by pack name. A pack that is not listed needs none. */
const SCENARIO_CONFIG: Record<string, ScenarioConfigCustomizer> = {
    [omnichannelMarketsScenario.name]: omnichannelMarketsScenarioConfig,
    [multiBrandPoolsScenario.name]: multiBrandPoolsScenarioConfig,
    [marketplaceScenario.name]: marketplaceScenarioConfig,
    [b2bPricingVisibilityScenario.name]: b2bPricingVisibilityScenarioConfig,
};

export function getScenarioPack(name: string): ScenarioPack | undefined {
    return DEV_SCENARIO_PACKS.find(pack => pack.name === name);
}

export function getScenarioConfigCustomizer(name: string): ScenarioConfigCustomizer | undefined {
    return SCENARIO_CONFIG[name];
}
