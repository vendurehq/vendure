import { LanguageCode } from '@vendure/common/lib/generated-types';
import { IsNull } from 'typeorm';

import { idsAreEqual } from '../../../common/utils';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { CustomerGroup } from '../../../entity/customer-group/customer-group.entity';
import { PromotionCondition } from '../promotion-condition';

let connection: TransactionalConnection;

export const customerGroup = new PromotionCondition({
    code: 'customer_group',
    description: [{ languageCode: LanguageCode.en, value: 'Customer is a member of the specified group' }],
    args: {
        customerGroupId: {
            type: 'ID',
            ui: { component: 'customer-group-form-input' },
            label: [{ languageCode: LanguageCode.en, value: 'Customer group' }],
        },
    },
    init(injector) {
        connection = injector.get(TransactionalConnection);
    },
    async check(ctx, order, args) {
        const customerId = order.customer?.id ?? order.customerId;
        if (customerId == null) {
            return false;
        }
        const groups = await connection.getRepository(ctx, CustomerGroup).find({
            where: {
                customers: {
                    id: customerId,
                    deletedAt: IsNull(),
                },
            },
            select: { id: true },
        });

        return groups.some(g => idsAreEqual(g.id, args.customerGroupId));
    },
});
