import { Injectable } from '@nestjs/common';
import { UpdateGlobalSettingsInput } from '@vendure/common/lib/generated-types';

import { RequestContext } from '../../api/common/request-context';
import { RequestContextCacheService } from '../../cache/request-context-cache.service';
import { CacheKey } from '../../common/constants';
import { InternalServerError, UserInputError } from '../../common/error/errors';
import { Instrument } from '../../common/instrument-decorator';
import { ConfigService } from '../../config/config.service';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { GlobalSettings } from '../../entity/global-settings/global-settings.entity';
import { Market } from '../../entity/market/market.entity';
import { Store } from '../../entity/store/store.entity';
import { EventBus } from '../../event-bus';
import { GlobalSettingsEvent } from '../../event-bus/events/global-settings-event';
import { CustomFieldRelationService } from '../helpers/custom-field-relation/custom-field-relation.service';
import { patchEntity } from '../helpers/utils/patch-entity';

/**
 * @description
 * Contains methods relating to the {@link GlobalSettings} entity.
 *
 * @docsCategory services
 */
@Injectable()
@Instrument()
export class GlobalSettingsService {
    constructor(
        private connection: TransactionalConnection,
        private configService: ConfigService,
        private customFieldRelationService: CustomFieldRelationService,
        private eventBus: EventBus,
        private requestCache: RequestContextCacheService,
    ) {}

    /**
     * Ensure there is a single global settings row in the database.
     * @internal
     */
    async initGlobalSettings() {
        try {
            const result = await this.connection.rawConnection.getRepository(GlobalSettings).find();
            if (result.length === 0) {
                throw new Error('No global settings');
            }
            if (1 < result.length) {
                // Strange edge case, see https://github.com/vendurehq/vendure/issues/987
                const toDelete = result.slice(1);
                await this.connection.rawConnection.getRepository(GlobalSettings).remove(toDelete);
            }
        } catch (err: any) {
            const settings = new GlobalSettings({
                availableLanguages: [this.configService.defaultLanguageCode],
            });
            await this.connection.rawConnection
                .getRepository(GlobalSettings)
                .save(settings, { reload: false });
        }
    }

    /**
     * @description
     * Returns the GlobalSettings entity.
     */
    async getSettings(ctx: RequestContext): Promise<GlobalSettings> {
        const settings = await this.requestCache.get(ctx, CacheKey.GlobalSettings, () =>
            this.connection
                .getRepository(ctx, GlobalSettings)
                .createQueryBuilder('global_settings')
                .orderBy(this.connection.rawConnection.driver.escape('createdAt'), 'ASC')
                .getOne(),
        );
        if (!settings) {
            throw new InternalServerError('error.global-settings-not-found');
        }
        return settings;
    }

    /**
     * @description
     * Updates the GlobalSettings. The available languages must still include the default language
     * of every Store and Market, or the update fails with a `UserInputError`.
     */
    async updateSettings(ctx: RequestContext, input: UpdateGlobalSettingsInput): Promise<GlobalSettings> {
        await this.assertDefaultLanguagesAvailable(ctx, input.availableLanguages);
        const settings = await this.getSettings(ctx);
        patchEntity(settings, input);
        await this.eventBus.publish(new GlobalSettingsEvent(ctx, settings, input));
        await this.connection.getRepository(ctx, GlobalSettings).save(settings);
        await this.customFieldRelationService.updateRelations(ctx, GlobalSettings, input, settings);
        return settings;
    }

    private async assertDefaultLanguagesAvailable(
        ctx: RequestContext,
        availableLanguages: UpdateGlobalSettingsInput['availableLanguages'],
    ): Promise<void> {
        if (!availableLanguages) {
            return;
        }
        const holders = [
            ...(await this.connection.getRepository(ctx, Store).find({
                select: { code: true, defaultLanguageCode: true },
            })),
            ...(await this.connection.getRepository(ctx, Market).find({
                select: { code: true, defaultLanguageCode: true },
            })),
        ].filter(holder => !availableLanguages.includes(holder.defaultLanguageCode));
        if (holders.length) {
            throw new UserInputError('error.default-language-in-use', {
                language: [...new Set(holders.map(h => h.defaultLanguageCode))].join(', '),
                codes: [...new Set(holders.map(h => h.code))].join(', '),
            });
        }
    }
}
