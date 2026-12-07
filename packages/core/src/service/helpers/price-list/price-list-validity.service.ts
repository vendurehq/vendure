import { Injectable, OnModuleInit } from '@nestjs/common';
import { Permission } from '@vendure/common/lib/generated-types';
import { And, LessThanOrEqual, MoreThan } from 'typeorm';

import { RequestContext } from '../../../api/common/request-context';
import { InternalServerError } from '../../../common/error/errors';
import { SettingsStoreScopes } from '../../../config/settings-store/settings-store-types';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { PriceList } from '../../../entity/price-list/price-list.entity';
import { EventBus } from '../../../event-bus/event-bus';
import { PriceListValidityEvent } from '../../../event-bus/events/price-list-validity-event';
import { SettingsStoreService } from '../settings-store/settings-store.service';

import { getValidityChanges } from './price-list-validity';

const NAMESPACE = 'vendure.price-list';
const FIELD = 'validityProcessedAt';
const PROCESSED_AT_KEY = `${NAMESPACE}.${FIELD}`;

/**
 * @description
 * Publishes a {@link PriceListValidityEvent} for the PriceLists whose validity started or ended
 * since the last call. The time of the last call is kept in the settings store, so that changes
 * which happen while no worker is running are reported by the next call.
 *
 * @internal
 */
@Injectable()
export class PriceListValidityService implements OnModuleInit {
    constructor(
        private readonly connection: TransactionalConnection,
        private readonly eventBus: EventBus,
        private readonly settingsStoreService: SettingsStoreService,
    ) {}

    onModuleInit() {
        this.settingsStoreService.register({
            namespace: NAMESPACE,
            fields: [
                {
                    name: FIELD,
                    scope: SettingsStoreScopes.global,
                    readonly: true,
                    requiresPermission: Permission.SuperAdmin,
                },
            ],
        });
    }

    async publishChanges(ctx: RequestContext, now = new Date()) {
        const processedAt = await this.settingsStoreService.get<string>(ctx, PROCESSED_AT_KEY);
        // With no previous run, every boundary in the past is reported, so none is lost between
        // the creation of a list and the first run.
        const since = new Date(processedAt ?? 0);
        // A worker whose clock is behind must not move the time backwards
        if (now <= since) {
            return { started: 0, ended: 0 };
        }
        const inWindow = And(MoreThan(since), LessThanOrEqual(now));
        const lists = await this.connection.getRepository(ctx, PriceList).find({
            where: [
                { enabled: true, validFrom: inWindow },
                { enabled: true, validUntil: inWindow },
            ],
            // With the targets, a search plugin can tell whether the list sets catalog prices
            relations: { markets: true, targets: true },
            order: { id: 'ASC' },
        });
        const { started, ended } = getValidityChanges(lists, since, now);
        if (started.length || ended.length) {
            await this.eventBus.publish(new PriceListValidityEvent(ctx, started, ended));
        }
        // Saved after publishing, so that a failed run is repeated
        const { result, error } = await this.settingsStoreService.set(
            ctx,
            PROCESSED_AT_KEY,
            // The method's type allows only objects, though any JSON value can be stored
            now.toISOString() as any,
        );
        if (!result) {
            throw new InternalServerError(error ?? 'Could not save the time of the validity check');
        }
        return { started: started.length, ended: ended.length };
    }
}
