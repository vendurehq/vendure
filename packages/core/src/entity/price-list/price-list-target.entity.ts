import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { Column, Entity, Index, ManyToOne } from 'typeorm';

import { PUBLIC_BUYER_TARGET_TYPE } from '../../config/catalog/buyer-target-strategy';
import { VendureEntity } from '../base/base.entity';
import { EntityId } from '../entity-id.decorator';

import { PriceList } from './price-list.entity';

/**
 * @description
 * The target type of a {@link PriceList} for the public: every buyer, and the catalog prices.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
export const PUBLIC_PRICE_LIST_TARGET = PUBLIC_BUYER_TARGET_TYPE;

/**
 * @description
 * One target of a {@link PriceList}: who the list is for. A target has a type, such as `public`,
 * `customerGroup` or `customer`, and the id of the targeted entity, or an empty string for a type
 * which targets no entity, such as `public`.
 *
 * A list applies to a buyer who matches any of its targets.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
@Entity()
@Index(['priceListId', 'type', 'targetId'], { unique: true })
@Index(['type', 'targetId'])
export class PriceListTarget extends VendureEntity {
    constructor(input?: DeepPartial<PriceListTarget>) {
        super(input);
    }

    // A target removed from `PriceList.targets` is deleted when the list is saved.
    @ManyToOne(type => PriceList, list => list.targets, { onDelete: 'CASCADE', orphanedRowAction: 'delete' })
    priceList: PriceList;

    @EntityId()
    priceListId: ID;

    @Column({ type: 'varchar', length: 64 })
    type: string;

    /**
     * @description
     * The id of the targeted entity, such as a CustomerGroup, or an empty string for a type which
     * targets no entity.
     */
    @Column({ type: 'varchar', length: 64, default: '' })
    targetId: string;
}
