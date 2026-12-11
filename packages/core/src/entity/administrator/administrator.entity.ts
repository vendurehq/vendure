import { DeepPartial, ID } from '@vendure/common/lib/shared-types';
import { Column, Entity, JoinColumn, ManyToOne, OneToOne } from 'typeorm';

import { SoftDeletable } from '../../common/types/common-types';
import { HasCustomFields } from '../../config/custom-field/custom-field-types';
import { Asset } from '../asset/asset.entity';
import { VendureEntity } from '../base/base.entity';
import { CustomAdministratorFields } from '../custom-entity-fields';
import { EntityId } from '../entity-id.decorator';
import { User } from '../user/user.entity';

/**
 * @description
 * An administrative user who has access to the Admin UI and Admin API. The
 * specific permissions of the Administrator are determined by the assigned
 * {@link Role}s.
 *
 * @docsCategory entities
 */
@Entity()
export class Administrator extends VendureEntity implements SoftDeletable, HasCustomFields {
    constructor(input?: DeepPartial<Administrator>) {
        super(input);
    }

    @Column({ type: Date, nullable: true })
    deletedAt: Date | null;

    @Column() firstName: string;

    @Column() lastName: string;

    @Column()
    emailAddress: string;

    @OneToOne(type => Asset, { nullable: true, onDelete: 'SET NULL' })
    @JoinColumn()
    avatar: Asset | null;

    @OneToOne(type => User)
    @JoinColumn()
    user: User;

    /**
     * @description
     * When the Administrator was last sent an invite. It is `null` for an Administrator who was
     * created with a password, and is set back to `null` once the invite is accepted.
     *
     * @since 3.9.0
     */
    @Column({ type: Date, nullable: true })
    invitedAt: Date | null;

    /**
     * @description
     * The Administrator who last sent this Administrator an invite. Like `invitedAt`, it is
     * cleared once the invite is accepted.
     *
     * @since 3.9.0
     */
    @ManyToOne(type => Administrator, { nullable: true, onDelete: 'SET NULL' })
    invitedBy: Administrator | null;

    @EntityId({ nullable: true })
    invitedById: ID | null;

    @Column(type => CustomAdministratorFields)
    customFields: CustomAdministratorFields;
}
