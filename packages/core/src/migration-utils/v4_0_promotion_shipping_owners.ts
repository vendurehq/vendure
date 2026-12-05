import { ID } from '@vendure/common/lib/shared-types';
import { QueryRunner } from 'typeorm';

import { PromotionTranslation } from '../entity/promotion/promotion-translation.entity';
import { Promotion } from '../entity/promotion/promotion.entity';
import { ShippingMethodTranslation } from '../entity/shipping-method/shipping-method-translation.entity';
import { ShippingMethod } from '../entity/shipping-method/shipping-method.entity';

import { MigrationSql } from './migration-sql';
import { migrateOwnedRows, OwnedRowCopy } from './owned-row-copies';

/**
 * @description
 * A copy of a Promotion or ShippingMethod which {@link migratePromotionAndShippingOwners} made
 * for a Store. The `code` is the coupon code of a Promotion, empty if it has none.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface PromotionOrShippingMethodCopy {
    code: string;
    originalId: ID;
    copyId: ID;
    storeId: ID;
}

/**
 * @description
 * The result of {@link migratePromotionAndShippingOwners}. `migrated` counts the v3 rows which
 * were given an owner.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface PromotionAndShippingOwnersMigrationResult {
    promotions: { migrated: number; copies: PromotionOrShippingMethodCopy[] };
    shippingMethods: { migrated: number; copies: PromotionOrShippingMethodCopy[] };
}

/**
 * @description
 * Gives each v3 Promotion and ShippingMethod an owner Store. Run it after
 * `migrateChannelsToStores()` and `migrateOrdersToStores()`.
 *
 * A row keeps one owner: the default Channel's Store if the default Channel had it, and
 * otherwise the oldest of its Channels. A row in no Channel gets the default Store, and stays
 * unassigned. Every other Store whose Channel had it gets a copy, with
 * the same code or coupon code, operations, translations and custom fields, and the Channel's
 * Store-scoped values. Each copy is assigned to its own Store's Channel only, so that no Store
 * applies the same discount twice. Active orders of a Store move to its copy of their
 * ShippingMethod.
 *
 * Placed orders keep referring to the original, so the usage limits of a copied Promotion are
 * counted from zero in its Store. Many-to-many custom field relations, and relations of custom
 * entities to the original, are not copied.
 *
 * Rows which already have an owner are left alone, so it is safe to run again.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export async function migratePromotionAndShippingOwners(
    queryRunner: QueryRunner,
): Promise<PromotionAndShippingOwnersMigrationResult> {
    const translationColumns = ['createdAt', 'updatedAt', 'languageCode', 'name', 'description'];
    // TODO(v4-channels P6-4): copies per Store rather than a global owner is provisional.
    const promotions = await migrateOwnedRows(queryRunner, {
        label: 'promotion',
        entity: Promotion,
        translationEntity: PromotionTranslation,
        table: 'promotion',
        translationTable: 'promotion_translation',
        assignmentTable: 'promotion_channels_channel',
        assignmentKey: 'promotionId',
        columns: [
            'createdAt',
            'updatedAt',
            'deletedAt',
            'startsAt',
            'endsAt',
            'couponCode',
            'perCustomerUsageLimit',
            'usageLimit',
            'enabled',
            'conditions',
            'actions',
            'priorityScore',
        ],
        translationColumns,
        codeColumn: 'couponCode',
        copiesInDefaultChannel: false,
    });
    const shippingMethods = await migrateOwnedRows(queryRunner, {
        label: 'shipping method',
        entity: ShippingMethod,
        translationEntity: ShippingMethodTranslation,
        table: 'shipping_method',
        translationTable: 'shipping_method_translation',
        assignmentTable: 'shipping_method_channels_channel',
        assignmentKey: 'shippingMethodId',
        columns: [
            'createdAt',
            'updatedAt',
            'deletedAt',
            'code',
            'checker',
            'calculator',
            'fulfillmentHandlerCode',
            'availableToSellers',
        ],
        translationColumns,
        codeColumn: 'code',
        copiesInDefaultChannel: false,
        afterCopy: moveActiveOrderShippingLines,
    });
    return { promotions, shippingMethods };
}

/** The carts of the copy's Store choose its ShippingMethod, not the original. */
function moveActiveOrderShippingLines(sql: MigrationSql, { originalId, copyId, storeId }: OwnedRowCopy) {
    const { esc, tbl } = sql;
    return sql.run(
        `UPDATE ${tbl('shipping_line')} SET ${esc('shippingMethodId')} = :copyId
         WHERE ${esc('shippingMethodId')} = :originalId AND ${esc('orderId')} IN (
             SELECT ${esc('id')} FROM ${tbl('order')}
             WHERE ${esc('active')} = :active AND ${esc('storeId')} = :storeId
         )`,
        { copyId, originalId, storeId, active: true },
    );
}
