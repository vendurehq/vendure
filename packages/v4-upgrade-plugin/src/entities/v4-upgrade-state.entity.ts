import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

/**
 * @description
 * The progress of preparing a database for v4, as key-value pairs, for example how far the
 * background fill has got. The v4 upgrade reads it and then drops the table.
 *
 * Part of layout 1. Registered by {@link V4UpgradePlugin}.
 *
 * @docsCategory core plugins/V4-UpgradePlugin
 * @docsPage Layouts
 */
@Entity('v4_upgrade_state')
export class V4UpgradeState {
    @PrimaryColumn('varchar')
    key: string;

    @Column('simple-json', { nullable: true })
    value: unknown;

    @UpdateDateColumn()
    updatedAt: Date;
}
