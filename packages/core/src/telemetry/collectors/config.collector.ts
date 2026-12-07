import { Injectable } from '@nestjs/common';

import { ConfigService } from '../../config/config.service';
import { defaultConfig } from '../../config/default-config';
import { defaultFulfillmentProcess } from '../../config/fulfillment/default-fulfillment-process';
import { defaultOrderProcess } from '../../config/order/default-order-process';
import { defaultPaymentProcess } from '../../config/payment/default-payment-process';
import { defaultRefundProcess } from '../../config/refund/default-refund-process';
import { classifyPaymentHandlerCodes } from '../helpers/psp-normalizer.helper';
import { getStrategyName } from '../helpers/strategy-name.helper';
import { TelemetryConfig } from '../telemetry.types';

/**
 * VendureConfig fields whose live strategy classes are compared against
 * `defaultConfig` to detect customization. Most are scalar strategies;
 * activeOrderStrategy also supports an ordered array, and entries containing
 * a dot resolve nested option objects (e.g. `customerImpersonation.impersonationStrategy`).
 */
const CUSTOMIZABLE_STRATEGY_PATHS: Record<string, string[]> = {
    apiOptions: ['marketResolutionStrategy'],
    authOptions: [
        'sessionCacheStrategy',
        'passwordHashingStrategy',
        'passwordValidationStrategy',
        'verificationTokenStrategy',
        'adminApiKeyStrategy',
        'shopApiKeyStrategy',
        'entityAccessControlStrategy',
        'customerStoreLinkStrategy',
        'customerImpersonation.impersonationStrategy',
    ],
    assetOptions: ['assetNamingStrategy', 'assetStorageStrategy', 'assetPreviewStrategy'],
    catalogOptions: [
        'productVariantPriceCalculationStrategy',
        'productVariantBuyerPriceStrategy',
        'offerSelectionStrategy',
        'stockDisplayStrategy',
        'stockLocationStrategy',
    ],
    orderOptions: [
        'orderItemPriceCalculationStrategy',
        'orderPricingStrategy',
        'stockAllocationStrategy',
        'stockReservationStrategy',
        'mergeStrategy',
        'checkoutMergeStrategy',
        'orderCodeStrategy',
        'orderByCodeAccessStrategy',
        'changedPriceHandlingStrategy',
        'orderLineDiscountDistributionStrategy',
        'orderPlacedStrategy',
        'activeOrderStrategy',
        'orderSellerStrategy',
        'guestCheckoutStrategy',
        'orderRecalculationStrategy',
        'promotionFreezeStrategy',
    ],
    shippingOptions: ['shippingLineAssignmentStrategy'],
    taxOptions: ['taxZoneStrategy', 'taxLineCalculationStrategy'],
    entityOptions: ['entityIdStrategy', 'moneyStrategy', 'slugStrategy'],
    importExportOptions: ['assetImportStrategy'],
    jobQueueOptions: ['jobQueueStrategy', 'jobBufferStorageStrategy'],
    schedulerOptions: ['schedulerStrategy'],
    systemOptions: ['cacheStrategy', 'instrumentationStrategy', 'encryptionStrategy', 'secretAccessStrategy'],
};

/**
 * Collects configuration information for telemetry.
 * Only collects strategy class names, allowlisted codes, and non-sensitive configuration values.
 */
@Injectable()
export class ConfigCollector {
    constructor(private readonly configService: ConfigService) {}

    collect(): TelemetryConfig {
        const customFieldsPerEntity = this.getCustomFieldsPerEntity();
        const customFieldsCount = Object.values(customFieldsPerEntity).reduce((sum, c) => sum + c, 0);
        const { knownPsps, customCount } = this.getPaymentHandlerSummary();
        return {
            assetStorageType: this.getAssetStorageType(),
            jobQueueType: this.getJobQueueType(),
            entityIdStrategy: this.getEntityIdStrategy(),
            defaultLanguage: this.getDefaultLanguage(),
            customFieldsCount,
            authenticationMethods: this.getAuthenticationMethods(),
            moneyStrategy: this.getMoneyStrategy(),
            cacheStrategy: this.getCacheStrategy(),
            taxLineCalculationStrategy: this.getTaxLineCalculationStrategy(),
            orderSellerStrategy: this.getOrderSellerStrategy(),
            stockReservationStrategy: this.getStockReservationStrategy(),
            paymentHandlerCodes: knownPsps,
            customPaymentHandlerCount: customCount,
            shippingCalculatorCodes: this.getShippingCalculatorCodes(),
            fulfillmentHandlerCodes: this.getFulfillmentHandlerCodes(),
            promotionConditionCount: this.getPromotionConditionCount(),
            promotionActionCount: this.getPromotionActionCount(),
            scheduledTaskCount: this.getScheduledTaskCount(),
            paymentEligibilityCheckerCount: this.getPaymentEligibilityCheckerCount(),
            refundDestinationCount: this.getRefundDestinationCount(),
            customFieldsPerEntity,
            hasCustomOrderProcess: this.hasCustomOrderProcess(),
            hasCustomPaymentProcess: this.hasCustomPaymentProcess(),
            hasCustomFulfillmentProcess: this.hasCustomFulfillmentProcess(),
            hasCustomRefundProcess: this.hasCustomRefundProcess(),
            apiIntrospectionEnabled: this.getApiIntrospectionEnabled(),
            trustProxyEnabled: this.getTrustProxyEnabled(),
            corsWildcardOrigin: this.getCorsWildcardOrigin(),
            tokenMethods: this.getTokenMethods(),
            requireVerification: this.getRequireVerification(),
            authDisabled: this.getAuthDisabled(),
            defaultSuperadminCredentials: this.getDefaultSuperadminCredentials(),
            cookieSecure: this.getCookieSecure(),
            cookieSameSite: this.getCookieSameSite(),
            settingsStoreFieldCount: this.getSettingsStoreFieldCount(),
            customizedStrategies: this.getCustomizedStrategies(),
        };
    }

    private getApiIntrospectionEnabled(): boolean | undefined {
        try {
            // introspection defaults to true when not explicitly disabled
            return this.configService.apiOptions.introspection !== false;
        } catch {
            return undefined;
        }
    }

    private getTrustProxyEnabled(): boolean | undefined {
        try {
            return !!this.configService.apiOptions.trustProxy;
        } catch {
            return undefined;
        }
    }

    private getCorsWildcardOrigin(): boolean | undefined {
        try {
            const cors = this.configService.apiOptions.cors;
            if (!cors) {
                return false;
            }
            if (cors === true) {
                return true;
            }
            const origin = (cors as { origin?: unknown }).origin;
            return origin === true || origin === '*';
        } catch {
            return undefined;
        }
    }

    private getTokenMethods(): string[] | undefined {
        try {
            const tokenMethod = this.configService.authOptions.tokenMethod ?? 'cookie';
            const methods = Array.isArray(tokenMethod) ? tokenMethod : [tokenMethod];
            return methods.slice(0, 5).map(method => String(method).slice(0, 16));
        } catch {
            return undefined;
        }
    }

    private getRequireVerification(): boolean | undefined {
        try {
            // requireVerification defaults to true
            return this.configService.authOptions.requireVerification !== false;
        } catch {
            return undefined;
        }
    }

    private getAuthDisabled(): boolean | undefined {
        try {
            return !!this.configService.authOptions.disableAuth;
        } catch {
            return undefined;
        }
    }

    private getDefaultSuperadminCredentials(): boolean | undefined {
        try {
            // Compares against the well-known defaults only; the actual values
            // are never read into the payload.
            const credentials = this.configService.authOptions.superadminCredentials;
            return credentials?.identifier === 'superadmin' && credentials?.password === 'superadmin';
        } catch {
            return undefined;
        }
    }

    private getCookieSecure(): boolean | undefined {
        try {
            return this.configService.authOptions.cookieOptions?.secure === true;
        } catch {
            return undefined;
        }
    }

    private getCookieSameSite(): string | undefined {
        try {
            const sameSite = this.configService.authOptions.cookieOptions?.sameSite;
            return sameSite === undefined ? undefined : String(sameSite).slice(0, 16);
        } catch {
            return undefined;
        }
    }

    private getSettingsStoreFieldCount(): number | undefined {
        try {
            const fields = this.configService.settingsStoreFields;
            return Object.values(fields).reduce(
                (sum, namespaceFields) => sum + (Array.isArray(namespaceFields) ? namespaceFields.length : 0),
                0,
            );
        } catch {
            return undefined;
        }
    }

    /**
     * Compares the live strategy classes of each field against the default config
     * and returns the dotted paths that differ. Emits paths only, never class
     * names, so custom project vocabulary cannot leak.
     */
    private getCustomizedStrategies(): string[] | undefined {
        try {
            const result: string[] = [];
            for (const [optionsKey, fields] of Object.entries(CUSTOMIZABLE_STRATEGY_PATHS)) {
                const liveOptions = (this.configService as any)[optionsKey];
                const defaultOptions = (defaultConfig as any)[optionsKey];
                for (const field of fields) {
                    try {
                        const liveStrategy = this.resolveNestedValue(liveOptions, field);
                        const defaultStrategy = this.resolveNestedValue(defaultOptions, field);
                        if (liveStrategy == null || defaultStrategy == null) {
                            continue;
                        }
                        const liveNames = this.getStrategyNames(liveStrategy);
                        const defaultNames = this.getStrategyNames(defaultStrategy);
                        if (liveNames == null || defaultNames == null) {
                            continue;
                        }
                        if (
                            liveNames.length !== defaultNames.length ||
                            liveNames.some((name, index) => name !== defaultNames[index])
                        ) {
                            result.push(`${optionsKey}.${field}`);
                        }
                    } catch {
                        // Skip this field on any per-field failure
                    }
                }
            }
            return result.slice(0, 64).map(path => path.slice(0, 64));
        } catch {
            return undefined;
        }
    }

    private resolveNestedValue(obj: any, dottedField: string): any {
        if (obj == null) {
            return undefined;
        }
        const segments = dottedField.split('.');
        let current = obj;
        for (const segment of segments) {
            if (current == null) {
                return undefined;
            }
            current = current[segment];
        }
        return current;
    }

    private getStrategyNames(strategy: object | object[]): string[] | undefined {
        const strategies = Array.isArray(strategy) ? strategy : [strategy];
        const names = strategies.map(item => getStrategyName(item));
        return names.some(name => name === 'unknown') ? undefined : names;
    }

    private getDefaultLanguage(): string | undefined {
        try {
            return this.configService.defaultLanguageCode;
        } catch {
            return undefined;
        }
    }

    private getAssetStorageType(): string {
        try {
            return getStrategyName(this.configService.assetOptions.assetStorageStrategy);
        } catch {
            return 'unknown';
        }
    }

    private getJobQueueType(): string {
        try {
            return getStrategyName(this.configService.jobQueueOptions.jobQueueStrategy);
        } catch {
            return 'unknown';
        }
    }

    private getEntityIdStrategy(): string {
        try {
            const strategy = this.configService.entityOptions.entityIdStrategy;
            return strategy ? getStrategyName(strategy) : 'unknown';
        } catch {
            return 'unknown';
        }
    }

    private getAuthenticationMethods(): string[] {
        try {
            const methods = new Set<string>();

            const adminStrategies = this.configService.authOptions.adminAuthenticationStrategy;
            const shopStrategies = this.configService.authOptions.shopAuthenticationStrategy;

            for (const strategy of adminStrategies) {
                methods.add(getStrategyName(strategy));
            }

            for (const strategy of shopStrategies) {
                methods.add(getStrategyName(strategy));
            }

            return Array.from(methods).sort((a, b) => a.localeCompare(b));
        } catch {
            return [];
        }
    }

    private getMoneyStrategy(): string {
        try {
            const strategy = this.configService.entityOptions.moneyStrategy;
            return strategy ? getStrategyName(strategy) : 'unknown';
        } catch {
            return 'unknown';
        }
    }

    private getCacheStrategy(): string {
        try {
            return getStrategyName(this.configService.systemOptions.cacheStrategy);
        } catch {
            return 'unknown';
        }
    }

    private getTaxLineCalculationStrategy(): string {
        try {
            return getStrategyName(this.configService.taxOptions.taxLineCalculationStrategy);
        } catch {
            return 'unknown';
        }
    }

    private getOrderSellerStrategy(): string {
        try {
            const strategy = this.configService.orderOptions.orderSellerStrategy;
            return strategy ? getStrategyName(strategy) : 'unknown';
        } catch {
            return 'unknown';
        }
    }

    private getStockReservationStrategy(): string | undefined {
        try {
            const strategy = this.configService.orderOptions.stockReservationStrategy;
            return strategy ? getStrategyName(strategy) : undefined;
        } catch {
            return undefined;
        }
    }

    private getPaymentHandlerSummary(): { knownPsps: string[]; customCount: number } {
        try {
            const handlers = this.configService.paymentOptions.paymentMethodHandlers;
            if (!Array.isArray(handlers)) {
                return { knownPsps: [], customCount: 0 };
            }
            const codes = handlers.map(h => h?.code);
            return classifyPaymentHandlerCodes(codes);
        } catch {
            return { knownPsps: [], customCount: 0 };
        }
    }

    private getPaymentEligibilityCheckerCount(): number {
        try {
            const checkers = this.configService.paymentOptions.paymentMethodEligibilityCheckers;
            return Array.isArray(checkers) ? checkers.length : 0;
        } catch {
            return 0;
        }
    }

    private getRefundDestinationCount(): number {
        try {
            const destinations = this.configService.paymentOptions.refundDestinations;
            return Array.isArray(destinations) ? destinations.length : 0;
        } catch {
            return 0;
        }
    }

    private getShippingCalculatorCodes(): string[] {
        try {
            return this.configService.shippingOptions.shippingCalculators.map(c => c.code);
        } catch {
            return [];
        }
    }

    private getFulfillmentHandlerCodes(): string[] {
        try {
            return this.configService.shippingOptions.fulfillmentHandlers.map(h => h.code);
        } catch {
            return [];
        }
    }

    private getPromotionConditionCount(): number {
        try {
            const conditions = this.configService.promotionOptions.promotionConditions;
            return Array.isArray(conditions) ? conditions.length : 0;
        } catch {
            return 0;
        }
    }

    private getPromotionActionCount(): number {
        try {
            const actions = this.configService.promotionOptions.promotionActions;
            return Array.isArray(actions) ? actions.length : 0;
        } catch {
            return 0;
        }
    }

    private getScheduledTaskCount(): number {
        try {
            const tasks = this.configService.schedulerOptions.tasks;
            return Array.isArray(tasks) ? tasks.length : 0;
        } catch {
            return 0;
        }
    }

    private getCustomFieldsPerEntity(): Record<string, number> {
        try {
            const customFields = this.configService.customFields;
            const result: Record<string, number> = {};

            for (const entityName of Object.keys(customFields)) {
                const fields = customFields[entityName as keyof typeof customFields];
                if (Array.isArray(fields) && fields.length > 0) {
                    result[entityName] = fields.length;
                }
            }

            return result;
        } catch {
            return {};
        }
    }

    private hasCustomOrderProcess(): boolean {
        try {
            const processes = this.configService.orderOptions.process;
            if (!Array.isArray(processes) || processes.length === 0) {
                return false;
            }
            return processes.some(p => p !== defaultOrderProcess);
        } catch {
            return false;
        }
    }

    private hasCustomPaymentProcess(): boolean {
        try {
            const processes = this.configService.paymentOptions.process;
            if (!Array.isArray(processes) || processes.length === 0) {
                return false;
            }
            return processes.some(p => p !== defaultPaymentProcess);
        } catch {
            return false;
        }
    }

    private hasCustomFulfillmentProcess(): boolean {
        try {
            const processes = this.configService.shippingOptions.process;
            if (!Array.isArray(processes) || processes.length === 0) {
                return false;
            }
            return processes.some(p => p !== defaultFulfillmentProcess);
        } catch {
            return false;
        }
    }

    private hasCustomRefundProcess(): boolean {
        try {
            const processes = this.configService.paymentOptions.refundProcess;
            if (!Array.isArray(processes) || processes.length === 0) {
                return false;
            }
            return processes.some(p => p !== defaultRefundProcess);
        } catch {
            return false;
        }
    }
}
