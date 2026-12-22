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
@VendurePlugin({ entities: [NewPluginReview] })
class NewPlugin {}

export const config = { ...workingConfig, plugins: [NewPlugin] };
