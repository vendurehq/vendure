import { DeepPartial, VendureEntity, VendurePlugin } from '@vendure/core';
import { Column, Entity } from 'typeorm';

import { config as workingConfig } from './vendure-config';

@Entity()
class NewPluginReview extends VendureEntity {
    constructor(input?: DeepPartial<NewPluginReview>) {
        super(input);
    }

    @Column()
    text: string;
}

/** Has an entity, and no migration created its table, so seed-command.e2e-spec.ts can seed without it. */
@VendurePlugin({
    entities: [NewPluginReview],
    configuration: pluginConfig => {
        // The array is the one of the project's config, so this must run once for each start.
        pluginConfig.customFields.Zone?.push({ name: 'reviewed', type: 'boolean', nullable: true });
        return pluginConfig;
    },
})
class NewPlugin {}

export const config = {
    ...workingConfig,
    customFields: { Zone: [{ name: 'note', type: 'string' as const, nullable: true }] },
    // With SEED_SYNCHRONIZE, Vendure creates the table when it starts.
    dbConnectionOptions: {
        ...workingConfig.dbConnectionOptions,
        synchronize: process.env.SEED_SYNCHRONIZE === 'true',
    },
    plugins: [NewPlugin],
};
