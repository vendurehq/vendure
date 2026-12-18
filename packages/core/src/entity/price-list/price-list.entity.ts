import { CurrencyCode } from '@vendure/common/lib/generated-types';
import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { BeforeInsert, BeforeUpdate, Column, Entity, Index, JoinTable, ManyToMany, OneToMany } from 'typeorm';

import { Owned } from '../../common/types/common-types';
import { HasCustomFields } from '../../config/custom-field/custom-field-types';
import { VendureEntity } from '../base/base.entity';
import { CustomPriceListFields } from '../custom-entity-fields';
import { Market } from '../market/market.entity';
import { OwnerColumns } from '../owner/owner-columns.decorator';
import { ScopeKeyColumn } from '../owner/scope-key-column.decorator';
import { Seller } from '../seller/seller.entity';
import { Store } from '../store/store.entity';
import { NullableDecimalTransformer } from '../value-transformers';

import { PriceListEntry } from './price-list-entry.entity';
import { PriceListTarget } from './price-list-target.entity';

/**
 * @description
 * A list of prices for {@link ProductVariant}s in one currency. A PriceList is owned globally, by a
 * {@link Store} or by a {@link Seller} (see {@link OwnerColumns}). It applies in the Markets of its
 * currency within its owner's reach, or only in the Markets it names.
 *
 * Each Store has a base list for each currency it sells in (`isBase`). It holds the Store's own
 * prices, and is created with the Store. Other lists, such as a sale or a contract price for a
 * customer group, apply on top of the base price, by their `priority`, validity, status and targets.
 * A Seller marks one public list per currency as its base list when it creates it. It prices the
 * Seller's offers in every Store where the Seller sells.
 *
 * The prices themselves are the list's {@link PriceListEntry} rows. A list may also set a
 * `percentageAdjustment`, which applies to every variant without an entry.
 *
 * These rules hold for every list, and the PriceListService enforces them:
 *
 * - A base list is public, always enabled, has no validity dates, no named Markets, priority 0, no
 *   `percentageAdjustment` and no `PERCENTAGE_DISCOUNT` entries. It sets `pricesIncludeTax`.
 *   There is at most one base list per owner and currency.
 * - A global list is public, never a base list, has no `percentageAdjustment` and no
 *   `PERCENTAGE_DISCOUNT` entries. It sets `pricesIncludeTax`.
 *
 * @docsCategory entities
 * @since 4.0.0
 */
@OwnerColumns()
@Entity()
@Index(['ownerScopeKey', 'code'], { unique: true })
@Index(['ownerScopeKey', 'baseCurrencyCode'], { unique: true })
@Index(['currencyCode', 'enabled'])
export class PriceList extends VendureEntity implements Owned, HasCustomFields {
    constructor(input?: DeepPartial<PriceList>) {
        super(input);
    }

    ownerStoreId: ID | null;
    ownerStore?: Store | null;
    ownerSellerId: ID | null;
    ownerSeller?: Seller | null;

    /**
     * @description
     * The owner as one key, so that `code` and the base flag are unique per owner, also for global
     * lists. See {@link ScopeKeyColumn}.
     */
    @ScopeKeyColumn(['ownerStoreId', 'ownerSellerId'])
    readonly ownerScopeKey: string;

    @Column()
    name: string;

    /**
     * @description
     * Unique per owner.
     */
    @Column()
    code: string;

    @Column('varchar')
    currencyCode: CurrencyCode;

    /**
     * @description
     * The Markets the list applies in. When empty, it applies in every Market of its currency
     * within its owner's reach: a Store's Markets for a Store list, and every Store's for a global
     * list.
     */
    @ManyToMany(type => Market)
    @JoinTable()
    markets: Market[];

    /**
     * @description
     * Whether the amounts include tax. `null` means the Market's setting applies. Base lists and
     * global lists set it, because they span Markets.
     */
    @Column({ type: 'boolean', nullable: true })
    pricesIncludeTax: boolean | null;

    /**
     * @description
     * Among the lists which price a variant, the one with the highest priority wins, even when its
     * price is above the base price. Lists with equal priority compete on price. A base list has
     * priority 0.
     *
     * @default 0
     */
    @Column({ default: 0 })
    priority: number;

    /**
     * @description
     * The list applies from this time on. `null` means it has no start.
     */
    @Column({ type: Date, nullable: true })
    validFrom: Date | null;

    /**
     * @description
     * The list applies until this time, exclusive. `null` means it has no end.
     */
    @Column({ type: Date, nullable: true })
    validUntil: Date | null;

    /**
     * @description
     * A disabled list does not apply. A base list is always enabled.
     *
     * @default true
     */
    @Column({ default: true })
    enabled: boolean;

    /**
     * @description
     * True for the base list of its owner and currency. It is set by Vendure when it creates a
     * Store's base list, or by a Seller when it creates its own, and can't be changed.
     */
    @Column({ default: false })
    isBase: boolean;

    /**
     * @description
     * The currency of a base list, and `null` for any other list. It exists for the unique index
     * which allows one base list per owner and currency: a unique index treats NULLs as distinct,
     * so other lists don't collide. It is set from `isBase` and `currencyCode` whenever the entity
     * is saved. Code which writes a PriceList with raw SQL must set it too.
     */
    @Column({ type: 'varchar', nullable: true })
    baseCurrencyCode: CurrencyCode | null;

    /**
     * @description
     * A percentage applied to the base price of every variant without an entry in the list.
     * A positive number is a discount: `20` is 20% off, and `-10` is 10% above the base price.
     * The result is rounded half up to an integer amount.
     */
    @Column({
        type: 'decimal',
        precision: 8,
        scale: 4,
        nullable: true,
        transformer: new NullableDecimalTransformer(),
    })
    percentageAdjustment: number | null;

    /**
     * @description
     * Who the list is for. A list for the public sets catalog prices. A list with any other target
     * applies only to the buyer prices of the buyers it targets.
     */
    @OneToMany(type => PriceListTarget, target => target.priceList, { cascade: true })
    targets: PriceListTarget[];

    @OneToMany(type => PriceListEntry, entry => entry.priceList)
    entries: PriceListEntry[];

    @Column(type => CustomPriceListFields)
    customFields: CustomPriceListFields;

    @BeforeInsert()
    @BeforeUpdate()
    protected setBaseCurrencyCode() {
        if (this.isBase !== undefined && this.currencyCode !== undefined) {
            this.baseCurrencyCode = this.isBase ? this.currencyCode : null;
        }
    }
}
