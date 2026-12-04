import { Injectable } from '@nestjs/common';
import {
    CreateZoneInput,
    DeletionResponse,
    DeletionResult,
    LanguageCode,
    MutationAddMembersToZoneArgs,
    MutationRemoveMembersFromZoneArgs,
    Permission,
    UpdateZoneInput,
} from '@vendure/common/lib/generated-types';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';
import { FindOptionsRelations, In } from 'typeorm';

import { RequestContext } from '../../api/common/request-context';
import { Instrument } from '../../common/instrument-decorator';
import { createSelfRefreshingCache, SelfRefreshingCache } from '../../common/self-refreshing-cache';
import { ListQueryOptions } from '../../common/types/common-types';
import { assertFound } from '../../common/utils';
import { ConfigService } from '../../config/config.service';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { Channel, TaxRate } from '../../entity';
import { Market } from '../../entity/market/market.entity';
import { Country } from '../../entity/region/country.entity';
import { Zone } from '../../entity/zone/zone.entity';
import { EventBus } from '../../event-bus';
import { ZoneEvent } from '../../event-bus/events/zone-event';
import { ZoneMembersEvent } from '../../event-bus/events/zone-members-event';
import { CustomFieldRelationService } from '../helpers/custom-field-relation/custom-field-relation.service';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import { OwnerAccessChecker } from '../helpers/owner-access-checker/owner-access-checker';
import { TranslatorService } from '../helpers/translator/translator.service';
import { getReadableOwners, isReadableOwned, isVisibleInStore } from '../helpers/utils/owner-scope';
import { patchEntity } from '../helpers/utils/patch-entity';

/**
 * @description
 * Contains methods relating to {@link Zone} entities.
 *
 * @docsCategory services
 */
@Injectable()
@Instrument()
export class ZoneService {
    /**
     * We cache all Zones to avoid hitting the DB many times per request.
     */
    private zones: SelfRefreshingCache<Zone[], [RequestContext]>;
    constructor(
        private connection: TransactionalConnection,
        private configService: ConfigService,
        private eventBus: EventBus,
        private translator: TranslatorService,
        private listQueryBuilder: ListQueryBuilder,
        private customFieldRelationService: CustomFieldRelationService,
        private ownerAccessChecker: OwnerAccessChecker,
    ) {}

    /** @internal */
    async initZones() {
        await this.ensureCacheExists();
    }

    /**
     * Creates a zones cache, that can be used to reduce number of zones queries to database
     *
     * @internal
     */
    async createCache(): Promise<SelfRefreshingCache<Zone[], [RequestContext]>> {
        return await createSelfRefreshingCache({
            name: 'ZoneService.zones',
            ttl: this.configService.entityOptions.zoneCacheTtl,
            refresh: {
                fn: ctx =>
                    this.connection.getRepository(ctx, Zone).find({
                        relations: { members: true },
                    }),
                defaultArgs: [RequestContext.empty()],
            },
        });
    }

    async findAll(ctx: RequestContext, options?: ListQueryOptions<Zone>): Promise<PaginatedList<Zone>> {
        return this.listQueryBuilder
            .build(Zone, options, { relations: ['members'], ctx, owners: getReadableOwners(ctx) })
            .getManyAndCount()
            .then(([items, totalItems]) => {
                const translated = items.map((zone, i) => {
                    const cloneZone = { ...zone };
                    cloneZone.members = zone.members.map(country => this.translator.translate(country, ctx));
                    return cloneZone;
                });
                return {
                    items: translated,
                    totalItems,
                };
            });
    }

    findOne(ctx: RequestContext, zoneId: ID): Promise<Zone | undefined> {
        return this.connection
            .getRepository(ctx, Zone)
            .findOne({
                where: { id: zoneId },
                relations: { members: true },
            })
            .then(zone => {
                if (zone && isReadableOwned(ctx, zone)) {
                    zone.members = zone.members.map(country => this.translator.translate(country, ctx));
                    return zone;
                }
            });
    }

    /**
     * @description
     * Returns the Zones which apply in the Store of the context, with their members: the global
     * Zones and the Store's own. A context without a Store gets the global ones only. This is what
     * tax and shipping calculations use, so it also applies to a global admin.
     */
    async getAllWithMembers(ctx: RequestContext): Promise<Zone[]> {
        const storeId = ctx.store?.id ?? null;
        return this.zones.memoize<[ID | null, LanguageCode], Zone[]>(
            [storeId, ctx.languageCode],
            [ctx],
            zones => {
                const visible = zones.filter(zone => isVisibleInStore(zone, storeId));
                return visible.map((zone, i) => {
                    const cloneZone = { ...zone };
                    cloneZone.members = zone.members.map(country => this.translator.translate(country, ctx));
                    return cloneZone;
                });
            },
        );
    }

    async create(ctx: RequestContext, input: CreateZoneInput): Promise<Zone> {
        const { owner: ownerInput, ...zoneInput } = input;
        const owner = await this.ownerAccessChecker.resolveCreateOwner(ctx, ownerInput, [
            Permission.CreateSettings,
            Permission.CreateZone,
        ]);
        const zone = new Zone({ ...zoneInput, ...owner });
        if (input.memberIds) {
            zone.members = await this.getCountriesFromIds(ctx, input.memberIds);
        }
        const newZone = await this.connection.getRepository(ctx, Zone).save(zone);
        await this.customFieldRelationService.updateRelations(ctx, Zone, input, newZone);
        await this.zones.refresh(ctx);
        await this.eventBus.publish(new ZoneEvent(ctx, newZone, 'created', input));
        return assertFound(this.findOne(ctx, newZone.id));
    }

    async update(ctx: RequestContext, input: UpdateZoneInput): Promise<Zone> {
        const zone = await this.getEditableOrThrow(ctx, input.id, [
            Permission.UpdateSettings,
            Permission.UpdateZone,
        ]);
        const updatedZone = patchEntity(zone, input);
        await this.connection.getRepository(ctx, Zone).save(updatedZone, { reload: false });
        await this.customFieldRelationService.updateRelations(ctx, Zone, input, updatedZone);
        await this.zones.refresh(ctx);
        await this.eventBus.publish(new ZoneEvent(ctx, zone, 'updated', input));
        return assertFound(this.findOne(ctx, zone.id));
    }

    async delete(ctx: RequestContext, id: ID): Promise<DeletionResponse> {
        const zone = await this.getEditableOrThrow(ctx, id, [
            Permission.DeleteSettings,
            Permission.DeleteZone,
        ]);
        const deletedZone = new Zone(zone);
        const channelsUsingZone = await this.connection
            .getRepository(ctx, Channel)
            .createQueryBuilder('channel')
            .where('channel.defaultTaxZone = :id', { id })
            .orWhere('channel.defaultShippingZone = :id', { id })
            .getMany();

        if (0 < channelsUsingZone.length) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('message.zone-used-in-channels', {
                    channelCodes: channelsUsingZone.map(t => t.code).join(', '),
                }),
            };
        }

        // Further Markets of a Store have zones of their own
        const marketsUsingZone = await this.connection
            .getRepository(ctx, Market)
            .createQueryBuilder('market')
            .where('market.defaultTaxZoneId = :id', { id })
            .orWhere('market.defaultShippingZoneId = :id', { id })
            .getMany();

        if (0 < marketsUsingZone.length) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('message.zone-used-in-markets', {
                    marketCodes: marketsUsingZone.map(m => m.code).join(', '),
                }),
            };
        }

        const taxRatesUsingZone = await this.connection
            .getRepository(ctx, TaxRate)
            .createQueryBuilder('taxRate')
            .where('taxRate.zone = :id', { id })
            .getMany();

        if (0 < taxRatesUsingZone.length) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('message.zone-used-in-tax-rates', {
                    taxRateNames: taxRatesUsingZone.map(t => t.name).join(', '),
                }),
            };
        } else {
            await this.connection.getRepository(ctx, Zone).remove(zone);
            await this.zones.refresh(ctx);
            await this.eventBus.publish(new ZoneEvent(ctx, deletedZone, 'deleted', id));
            return {
                result: DeletionResult.DELETED,
                message: '',
            };
        }
    }

    async addMembersToZone(
        ctx: RequestContext,
        { memberIds, zoneId }: MutationAddMembersToZoneArgs,
    ): Promise<Zone> {
        const countries = await this.getCountriesFromIds(ctx, memberIds);
        const zone = await this.getEditableOrThrow(
            ctx,
            zoneId,
            [Permission.UpdateSettings, Permission.UpdateZone],
            { members: true },
        );
        const members = unique(zone.members.concat(countries), 'id');
        zone.members = members;
        await this.connection.getRepository(ctx, Zone).save(zone, { reload: false });
        await this.zones.refresh(ctx);
        await this.eventBus.publish(new ZoneMembersEvent(ctx, zone, 'assigned', memberIds));
        return assertFound(this.findOne(ctx, zone.id));
    }

    async removeMembersFromZone(
        ctx: RequestContext,
        { memberIds, zoneId }: MutationRemoveMembersFromZoneArgs,
    ): Promise<Zone> {
        const zone = await this.getEditableOrThrow(
            ctx,
            zoneId,
            [Permission.UpdateSettings, Permission.UpdateZone],
            { members: true },
        );
        zone.members = zone.members.filter(country => !memberIds.includes(country.id));
        await this.connection.getRepository(ctx, Zone).save(zone, { reload: false });
        await this.zones.refresh(ctx);
        await this.eventBus.publish(new ZoneMembersEvent(ctx, zone, 'removed', memberIds));
        return assertFound(this.findOne(ctx, zone.id));
    }

    /**
     * A Zone which the context can read and may edit: its own, or any for a global admin.
     */
    private async getEditableOrThrow(
        ctx: RequestContext,
        id: ID,
        permissions: Permission[],
        relations?: FindOptionsRelations<Zone>,
    ): Promise<Zone> {
        const zone = await this.connection.getEntityOrThrow(ctx, Zone, id, { relations });
        return this.ownerAccessChecker.getEditableOrThrow(ctx, zone, permissions);
    }

    private getCountriesFromIds(ctx: RequestContext, ids: ID[]): Promise<Country[]> {
        return this.connection.getRepository(ctx, Country).find({ where: { id: In(ids) } });
    }

    /**
     * Ensures zones cache exists. If not, this method creates one.
     */
    private async ensureCacheExists() {
        if (this.zones) {
            return;
        }

        this.zones = await this.createCache();
    }
}
