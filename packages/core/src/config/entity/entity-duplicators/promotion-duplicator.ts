import {
    CreatePromotionInput,
    LanguageCode,
    Permission,
    PromotionTranslationInput,
} from '@vendure/common/lib/generated-types';

import { isGraphQlErrorResult } from '../../../common/error/error-result';
import { DuplicateCouponCodeError } from '../../../common/error/generated-graphql-admin-errors';
import { Injector } from '../../../common/injector';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Promotion } from '../../../entity/promotion/promotion.entity';
import { ChannelAssignmentService } from '../../../service/helpers/channel-assignment/channel-assignment.service';
import { getStoreIdOfRead } from '../../../service/helpers/utils/owner-scope';
import { PromotionService } from '../../../service/services/promotion.service';
import { EntityDuplicator } from '../entity-duplicator';

let channelAssignmentService: ChannelAssignmentService;
let connection: TransactionalConnection;
let promotionService: PromotionService;
/** How many suffixed coupon codes a copy tries before it gives up */
const MAX_COUPON_CODE_ATTEMPTS = 20;

/**
 * @description
 * Duplicates a Promotion
 */
export const promotionDuplicator = new EntityDuplicator({
    code: 'promotion-duplicator',
    description: [
        {
            languageCode: LanguageCode.en,
            value: 'Default duplicator for Promotions',
        },
    ],
    requiresPermission: [Permission.CreatePromotion],
    forEntities: ['Promotion'],
    args: {},
    init(injector: Injector) {
        connection = injector.get(TransactionalConnection);
        channelAssignmentService = injector.get(ChannelAssignmentService);
        promotionService = injector.get(PromotionService);
    },
    async duplicate({ ctx, id }) {
        const promotion = await connection.getEntityOrThrow(ctx, Promotion, id, {
            // TODO(v4-channels P11-2): compares a Store id with Channel rows; valid only while Store id = Channel id.
            channelId: getStoreIdOfRead(ctx),
        });
        const translations: PromotionTranslationInput[] = promotion.translations.map(translation => {
            return {
                name: translation.name + ' (copy)',
                description: translation.description,
                languageCode: translation.languageCode,
                customFields: translation.customFields,
            };
        });
        const promotionInput: CreatePromotionInput = {
            couponCode: promotion.couponCode,
            startsAt: promotion.startsAt,
            endsAt: promotion.endsAt,
            perCustomerUsageLimit: promotion.perCustomerUsageLimit,
            usageLimit: promotion.usageLimit,
            conditions: promotion.conditions.map(condition => ({
                code: condition.code,
                arguments: condition.args,
            })),
            actions: promotion.actions.map(action => ({
                code: action.code,
                arguments: action.args,
            })),
            enabled: false,
            translations,
            customFields: await channelAssignmentService.getCustomFieldsToCopy(ctx, Promotion, promotion),
        };

        // A coupon code is unique in a Store, so the copy takes the first free one of
        // "<code>-COPY", "<code>-COPY-2" and so on
        for (let attempt = 1; ; attempt++) {
            const couponCode = promotion.couponCode
                ? `${promotion.couponCode}-COPY${attempt === 1 ? '' : `-${attempt}`}`
                : promotion.couponCode;
            const duplicatedPromotion = await promotionService.createPromotion(ctx, {
                ...promotionInput,
                couponCode,
            });
            if (
                duplicatedPromotion instanceof DuplicateCouponCodeError &&
                attempt < MAX_COUPON_CODE_ATTEMPTS
            ) {
                continue;
            }
            if (isGraphQlErrorResult(duplicatedPromotion)) {
                throw new Error(duplicatedPromotion.message);
            }
            return duplicatedPromotion;
        }
    },
});
