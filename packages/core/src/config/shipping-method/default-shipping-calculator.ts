import { LanguageCode } from '@vendure/common/lib/generated-types';

import { RequestContext } from '../../api/common/request-context';
import type { RequestContextCacheService } from '../../cache/request-context-cache.service';
import type { TransactionalConnection } from '../../connection/transactional-connection';
import type { Order } from '../../entity/order/order.entity';
import type { TaxCategory } from '../../entity/tax-category/tax-category.entity';
import type { OrderTaxTargetResolver } from '../../service/helpers/order-pricing/order-tax-target-resolver';
import type { TaxRateService } from '../../service/services/tax-rate.service';
import type { TaxOrigin } from '../tax/tax-zone-strategy';

import { ShippingCalculator } from './shipping-calculator';

export enum TaxSetting {
    include = 'include',
    exclude = 'exclude',
    auto = 'auto',
}

let connection: TransactionalConnection;
let requestContextCache: RequestContextCacheService;
let taxCategoryEntity: typeof TaxCategory;
let taxTargetResolver: OrderTaxTargetResolver;
let taxRateService: TaxRateService;

export const defaultShippingCalculator = new ShippingCalculator({
    code: 'default-shipping-calculator',
    description: [{ languageCode: LanguageCode.en, value: 'Default Flat-Rate Shipping Calculator' }],
    args: {
        rate: {
            type: 'int',
            defaultValue: 0,
            ui: { component: 'currency-form-input' },
            label: [{ languageCode: LanguageCode.en, value: 'Shipping price' }],
        },
        includesTax: {
            type: 'string',
            defaultValue: TaxSetting.auto,
            ui: {
                component: 'select-form-input',
                options: [
                    {
                        label: [{ languageCode: LanguageCode.en, value: 'Includes tax' }],
                        value: TaxSetting.include,
                    },
                    {
                        label: [{ languageCode: LanguageCode.en, value: 'Excludes tax' }],
                        value: TaxSetting.exclude,
                    },
                    {
                        label: [{ languageCode: LanguageCode.en, value: 'Auto (based on Channel)' }],
                        value: TaxSetting.auto,
                    },
                ],
            },
            label: [{ languageCode: LanguageCode.en, value: 'Price includes tax' }],
        },
        taxRate: {
            type: 'float',
            defaultValue: 0,
            ui: { component: 'number-form-input', suffix: '%', min: 0 },
            label: [{ languageCode: LanguageCode.en, value: 'Tax rate' }],
        },
        taxByDestination: {
            type: 'boolean',
            defaultValue: false,
            label: [{ languageCode: LanguageCode.en, value: 'Tax by destination' }],
            description: [
                {
                    languageCode: LanguageCode.en,
                    value:
                        'Uses the rate of the default tax category for the destination of the order. ' +
                        'The tax rate above applies only when that category has no rate for the destination',
                },
            ],
        },
    },
    async init(injector) {
        // Dynamic imports avoid a circular import: these modules import the default config
        const [connectionModule, cacheModule, taxCategoryModule, resolverModule, taxRateModule] =
            await Promise.all([
                import('../../connection/transactional-connection.js'),
                import('../../cache/request-context-cache.service.js'),
                import('../../entity/tax-category/tax-category.entity.js'),
                import('../../service/helpers/order-pricing/order-tax-target-resolver.js'),
                import('../../service/services/tax-rate.service.js'),
            ]);
        connection = injector.get(connectionModule.TransactionalConnection);
        requestContextCache = injector.get(cacheModule.RequestContextCacheService);
        taxCategoryEntity = taxCategoryModule.TaxCategory;
        taxTargetResolver = injector.get(resolverModule.OrderTaxTargetResolver);
        taxRateService = injector.get(taxRateModule.TaxRateService);
    },
    calculate: (ctx, order, args, method, origin) => {
        const result = {
            price: args.rate,
            taxRate: args.taxRate,
            priceIncludesTax: getPriceIncludesTax(ctx, args.includesTax as any),
        };
        if (!args.taxByDestination) {
            return result;
        }
        return findDestinationTaxRate(ctx, order, origin).then(taxRate => ({
            ...result,
            taxRate: taxRate ?? args.taxRate,
        }));
    },
});

/**
 * The rate of the default tax category in the tax zone and country of the Order, the ones its lines are
 * taxed in, or `undefined` when there is no default category or no rate.
 */
async function findDestinationTaxRate(
    ctx: RequestContext,
    order: Order,
    origin?: TaxOrigin,
): Promise<number | undefined> {
    const taxCategory = await requestContextCache.get(ctx, 'DefaultShippingCalculator.taxCategory', () =>
        connection.getRepository(ctx, taxCategoryEntity).findOne({ where: { isDefault: true } }),
    );
    const target = taxCategory && (await taxTargetResolver.findTaxTarget(ctx, order, origin));
    const taxRate = target && (await taxRateService.findApplicableTaxRate(ctx, target, taxCategory));
    return taxRate?.value;
}

function getPriceIncludesTax(ctx: RequestContext, setting: TaxSetting): boolean {
    switch (setting) {
        case TaxSetting.auto:
            return ctx.requireMarket().pricesIncludeTax;
        case TaxSetting.exclude:
            return false;
        case TaxSetting.include:
            return true;
    }
}
