import { ScenarioPack } from '@vendure/core';

import { omnichannelMarketsScenario, omnichannelMarketsScenarioConfig } from './01-omnichannel-markets';
import { multiBrandPoolsScenario, multiBrandPoolsScenarioConfig } from './02-multi-brand-pools';
import { marketplaceScenario, marketplaceScenarioConfig } from './03-marketplace';
import {
    b2bPricingVisibilityScenario,
    b2bPricingVisibilityScenarioConfig,
} from './04-b2b-pricing-visibility';
import { readinessAndScaleScenario } from './05-readiness-and-scale';
import { ScenarioConfigCustomizer, ScenarioReport } from './types';

export const DEV_SCENARIO_PACKS: Array<ScenarioPack<ScenarioReport>> = [
    omnichannelMarketsScenario,
    multiBrandPoolsScenario,
    marketplaceScenario,
    b2bPricingVisibilityScenario,
    readinessAndScaleScenario,
];

/** One line for each scenario pack, for `populate:scenario --list`. */
export const SCENARIO_DESCRIPTIONS: Record<string, string> = {
    [omnichannelMarketsScenario.name]: 'Single Store: Multi-Market & Multi-SalesChannel',
    [multiBrandPoolsScenario.name]: 'Multi-Brand Stores, CustomerPools & Scoped RBAC',
    [marketplaceScenario.name]: 'Multi-Vendor Marketplace: Sellers, Listings & Split Orders',
    [b2bPricingVisibilityScenario.name]: 'B2B Wholesale: Contract PriceLists, Buyer Visibility & Kits',
    [readinessAndScaleScenario.name]: 'Store Readiness Gaps & High-Cardinality Scale',
};

/** The config a scenario pack needs, by pack name. A pack that is not listed needs none. */
const SCENARIO_CONFIG: Record<string, ScenarioConfigCustomizer> = {
    [omnichannelMarketsScenario.name]: omnichannelMarketsScenarioConfig,
    [multiBrandPoolsScenario.name]: multiBrandPoolsScenarioConfig,
    [marketplaceScenario.name]: marketplaceScenarioConfig,
    [b2bPricingVisibilityScenario.name]: b2bPricingVisibilityScenarioConfig,
};

export function getScenarioPack(name: string): ScenarioPack<ScenarioReport> | undefined {
    return DEV_SCENARIO_PACKS.find(pack => pack.name === name);
}

export function getScenarioConfigCustomizer(name: string): ScenarioConfigCustomizer | undefined {
    return SCENARIO_CONFIG[name];
}
