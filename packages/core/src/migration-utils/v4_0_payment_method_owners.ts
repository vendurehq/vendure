import { ID } from '@vendure/common/lib/shared-types';
import { QueryRunner } from 'typeorm';

import { PaymentMethodTranslation } from '../entity/payment-method/payment-method-translation.entity';
import { PaymentMethod } from '../entity/payment-method/payment-method.entity';

import { migrateOwnedRows } from './owned-row-copies';

/**
 * @description
 * A copy of a PaymentMethod which {@link migratePaymentMethodOwners} made for a Store.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface PaymentMethodCopy {
    code: string;
    originalId: ID;
    copyId: ID;
    storeId: ID;
}

/**
 * @description
 * The result of {@link migratePaymentMethodOwners}.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export interface PaymentMethodOwnersMigrationResult {
    /** The number of v3 PaymentMethods which were given an owner. */
    migrated: number;
    copies: PaymentMethodCopy[];
}

/**
 * @description
 * Gives each v3 PaymentMethod an owner Store. Run it after `migrateChannelsToStores()`.
 *
 * A method keeps one owner: the default Channel's Store if the default Channel had it, and
 * otherwise the oldest of its Channels. Every other Store whose Channel had it gets a copy, with
 * the same code, handler, checker, translations and custom fields, and the Channel's Store-scoped
 * values. Storefronts keep sending the same code, and get their own Store's method. Many-to-many
 * custom field relations, and relations of custom entities to the original, are not copied.
 *
 * Methods which already have an owner are left alone, so it is safe to run again.
 *
 * @docsCategory migration
 * @since 4.0.0
 */
export async function migratePaymentMethodOwners(
    queryRunner: QueryRunner,
): Promise<PaymentMethodOwnersMigrationResult> {
    return migrateOwnedRows(queryRunner, {
        label: 'payment method',
        entity: PaymentMethod,
        translationEntity: PaymentMethodTranslation,
        table: 'payment_method',
        translationTable: 'payment_method_translation',
        assignmentTable: 'payment_method_channels_channel',
        assignmentKey: 'paymentMethodId',
        columns: ['createdAt', 'updatedAt', 'code', 'enabled', 'checker', 'handler'],
        translationColumns: ['createdAt', 'updatedAt', 'languageCode', 'name', 'description'],
        codeColumn: 'code',
        copiesInDefaultChannel: true,
    });
}
