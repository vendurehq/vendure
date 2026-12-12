import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { Column, Entity, JoinTable, ManyToMany, OneToMany } from 'typeorm';

import type { RequestContext } from '../../api/common/request-context';
import { ChannelAware, Owned } from '../../common/types/common-types';
import { HasCustomFields } from '../../config/custom-field/custom-field-types';
import { VendureEntity } from '../base/base.entity';
import {
    ChannelCustomFieldsOptions,
    readChannelCustomFields,
} from '../channel-assignment/channel-custom-fields';
import { Channel } from '../channel/channel.entity';
import { CustomStockLocationFields } from '../custom-entity-fields';
import { OwnerColumns } from '../owner/owner-columns.decorator';
import { Seller } from '../seller/seller.entity';
import { StockMovement } from '../stock-movement/stock-movement.entity';
import { Store } from '../store/store.entity';

/**
 * @description
 * A StockLocation represents a physical location where stock is held. For example, a warehouse or a shop.
 *
 * When the stock of a {@link ProductVariant} is adjusted, the adjustment is applied to a specific StockLocation,
 * and the stockOnHand of that ProductVariant is updated accordingly. When there are multiple StockLocations
 * configured, the {@link StockLocationStrategy} is used to determine which StockLocation should be used for
 * a given operation.
 *
 * @docsCategory entities
 */
@Entity()
@OwnerColumns()
export class StockLocation extends VendureEntity implements HasCustomFields, ChannelAware, Owned {
    constructor(input: DeepPartial<StockLocation>) {
        super(input);
    }

    ownerStoreId: ID | null;

    ownerStore?: Store | null;

    ownerSellerId: ID | null;

    ownerSeller?: Seller | null;

    @Column()
    name: string;

    @Column()
    description: string;

    @Column(type => CustomStockLocationFields)
    customFields: CustomStockLocationFields;

    /**
     * @description
     * Returns the values of the StockLocation's Store-scoped custom fields in a Channel, or `undefined` if
     * it is not assigned to that Channel. A StockLocation loaded with a RequestContext already has the
     * values of its Channel on `customFields`: see {@link ChannelAssignmentService.getChannelCustomFields}
     * for when to use this method, and its options.
     *
     * @since 4.0.0
     */
    getChannelCustomFields(
        ctx: RequestContext,
        options?: ChannelCustomFieldsOptions<CustomStockLocationFields>,
    ): Promise<Partial<CustomStockLocationFields> | undefined> {
        return readChannelCustomFields(ctx, StockLocation, this, options);
    }

    @ManyToMany(type => Channel, channel => channel.stockLocations)
    // The junction table is owned by the Store assignment entity, which manages its schema. Its rows
    // point at Stores, and each Store has the id of the Channel it mirrors.
    @JoinTable({
        name: 'stock_location_store',
        joinColumn: { name: 'stockLocationId' },
        inverseJoinColumn: { name: 'storeId' },
        synchronize: false,
    })
    channels: Channel[];

    @OneToMany(type => StockMovement, movement => movement.stockLocation)
    stockMovements: StockMovement[];
}
