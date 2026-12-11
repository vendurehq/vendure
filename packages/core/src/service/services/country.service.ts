import { Injectable } from '@nestjs/common';
import {
    CreateCountryInput,
    DeletionResponse,
    DeletionResult,
    UpdateCountryInput,
} from '@vendure/common/lib/generated-types';
import { ID, PaginatedList } from '@vendure/common/lib/shared-types';
import { unique } from '@vendure/common/lib/unique';

import { RequestContext } from '../../api/common/request-context';
import { RelationPaths } from '../../api/decorators/relations.decorator';
import { UserInputError } from '../../common/error/errors';
import { Instrument } from '../../common/instrument-decorator';
import { ListQueryOptions } from '../../common/types/common-types';
import { Translated } from '../../common/types/locale-types';
import { assertFound } from '../../common/utils';
import { findOptionsArrayToObject } from '../../connection/find-options-array-to-object';
import { TransactionalConnection } from '../../connection/transactional-connection';
import { Address } from '../../entity';
import { Channel } from '../../entity/channel/channel.entity';
import { Market } from '../../entity/market/market.entity';
import { Country } from '../../entity/region/country.entity';
import { RegionTranslation } from '../../entity/region/region-translation.entity';
import { SellerTaxOrigin } from '../../entity/seller/seller-tax-origin.entity';
import { Seller } from '../../entity/seller/seller.entity';
import { TaxRate } from '../../entity/tax-rate/tax-rate.entity';
import { EventBus } from '../../event-bus';
import { ChannelEvent } from '../../event-bus/events/channel-event';
import { CountryEvent } from '../../event-bus/events/country-event';
import { ListQueryBuilder } from '../helpers/list-query-builder/list-query-builder';
import { writeStoreMirror } from '../helpers/store-mirror/store-mirror';
import { TranslatableSaver } from '../helpers/translatable-saver/translatable-saver';
import { TranslatorService } from '../helpers/translator/translator.service';

import { TaxRateService } from './tax-rate.service';

/**
 * @description
 * Contains methods relating to {@link Country} entities.
 *
 * @docsCategory services
 */
@Injectable()
@Instrument()
export class CountryService {
    constructor(
        private connection: TransactionalConnection,
        private listQueryBuilder: ListQueryBuilder,
        private translatableSaver: TranslatableSaver,
        private eventBus: EventBus,
        private translator: TranslatorService,
        private taxRateService: TaxRateService,
    ) {}

    findAll(
        ctx: RequestContext,
        options?: ListQueryOptions<Country>,
        relations: RelationPaths<Country> = [],
    ): Promise<PaginatedList<Translated<Country>>> {
        return this.listQueryBuilder
            .build(Country, options, { ctx, relations })
            .getManyAndCount()
            .then(([countries, totalItems]) => {
                const items = countries.map(country => this.translator.translate(country, ctx));
                return {
                    items,
                    totalItems,
                };
            });
    }

    findOne(
        ctx: RequestContext,
        countryId: ID,
        relations: RelationPaths<Country> = [],
    ): Promise<Translated<Country> | undefined> {
        return this.connection
            .getRepository(ctx, Country)
            .findOne({
                where: { id: countryId },
                relations: findOptionsArrayToObject<Country>(relations ?? []),
            })
            .then(country => (country && this.translator.translate(country, ctx)) ?? undefined);
    }

    /**
     * @description
     * Returns an array of enabled Countries, intended for use in a public-facing (ie. Shop) API.
     */
    findAllAvailable(ctx: RequestContext): Promise<Array<Translated<Country>>> {
        return this.connection
            .getRepository(ctx, Country)
            .find({ where: { enabled: true } })
            .then(items => items.map(country => this.translator.translate(country, ctx)));
    }

    /**
     * @description
     * Returns a Country based on its ISO country code.
     */
    async findOneByCode(ctx: RequestContext, countryCode: string): Promise<Translated<Country>> {
        const country = await this.connection.getRepository(ctx, Country).findOne({
            where: {
                code: countryCode,
            },
        });
        if (!country) {
            throw new UserInputError('error.country-code-not-valid', { countryCode });
        }
        return this.translator.translate(country, ctx);
    }

    async create(ctx: RequestContext, input: CreateCountryInput): Promise<Translated<Country>> {
        const country = await this.translatableSaver.create({
            ctx,
            input,
            entityType: Country,
            translationType: RegionTranslation,
        });
        await this.eventBus.publish(new CountryEvent(ctx, country, 'created', input));
        return assertFound(this.findOne(ctx, country.id));
    }

    /**
     * @description
     * Updates a Country. When its code changes, every Channel and Market that uses the old code
     * as its `taxCountryCode`, and every Seller and SellerTaxOrigin that uses it as its
     * `countryCode`, is updated to the new one.
     */
    async update(ctx: RequestContext, input: UpdateCountryInput): Promise<Translated<Country>> {
        const previousCode = input.code
            ? (await this.connection.getEntityOrThrow(ctx, Country, input.id)).code
            : undefined;
        const country = await this.translatableSaver.update({
            ctx,
            input,
            entityType: Country,
            translationType: RegionTranslation,
        });
        if (previousCode && previousCode !== country.code) {
            await this.updateChannelTaxCountryCodes(ctx, previousCode, country.code);
            await this.updateSellerCountryCodes(ctx, previousCode, country.code);
            // Country rates are cached by code, so they are found by the new code from now on
            await this.taxRateService.refreshActiveTaxRates(ctx);
        }
        await this.eventBus.publish(new CountryEvent(ctx, country, 'updated', input));
        return assertFound(this.findOne(ctx, country.id));
    }

    /**
     * The `taxCountryCode` of a Market (and of a Channel, which its default Market mirrors) has no
     * foreign key, so it follows a code change here. The Country stays the same, and so do its
     * rates, so no MarketTaxSettingsEvent is published. Each Channel gets a ChannelEvent, which
     * clears the cached Channels, Stores and Markets.
     */
    private async updateChannelTaxCountryCodes(ctx: RequestContext, previousCode: string, code: string) {
        const repository = this.connection.getRepository(ctx, Channel);
        await repository.manager
            .getRepository(Market)
            .update({ taxCountryCode: previousCode }, { taxCountryCode: code });
        const channels = await repository.find({ where: { taxCountryCode: previousCode } });
        for (const channel of channels) {
            channel.taxCountryCode = code;
            await repository.update(channel.id, { taxCountryCode: code });
            await writeStoreMirror(repository.manager, [channel.id]);
            await this.eventBus.publish(
                new ChannelEvent(ctx, channel, 'updated', { id: channel.id, taxCountryCode: code }),
            );
        }
    }

    /**
     * The tax origins of Sellers have no foreign key either. The CountryEvent clears the Sellers
     * and Markets which the ChannelService caches.
     */
    private async updateSellerCountryCodes(ctx: RequestContext, previousCode: string, code: string) {
        await this.connection
            .getRepository(ctx, Seller)
            .update({ countryCode: previousCode }, { countryCode: code });
        await this.connection
            .getRepository(ctx, SellerTaxOrigin)
            .update({ countryCode: previousCode }, { countryCode: code });
    }

    async delete(ctx: RequestContext, id: ID): Promise<DeletionResponse> {
        const country = await this.connection.getEntityOrThrow(ctx, Country, id);
        const addressesUsingCountry = await this.connection
            .getRepository(ctx, Address)
            .createQueryBuilder('address')
            .where('address.country = :id', { id })
            .getCount();

        if (0 < addressesUsingCountry) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('message.country-used-in-addresses', { count: addressesUsingCountry }),
            };
        }
        const taxRatesUsingCountry = await this.connection
            .getRepository(ctx, TaxRate)
            .createQueryBuilder('taxRate')
            .where('taxRate.region = :id', { id })
            .orderBy('taxRate.id')
            .getMany();
        if (0 < taxRatesUsingCountry.length) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('message.country-used-in-tax-rates', {
                    taxRateNames: taxRatesUsingCountry.map(t => t.name).join(', '),
                }),
            };
        }
        const channelsUsingCountry = await this.connection
            .getRepository(ctx, Channel)
            .find({ where: { taxCountryCode: country.code }, order: { id: 'ASC' } });
        if (0 < channelsUsingCountry.length) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('message.country-used-as-channel-tax-country', {
                    channelCodes: channelsUsingCountry.map(c => c.code).join(', '),
                }),
            };
        }
        // Deleting the Country would empty a Market's country list, which then allows every
        // country, so a Market which lists it, or is taxed in it, keeps it.
        const marketsUsingCountry = await this.connection
            .getRepository(ctx, Market)
            .createQueryBuilder('market')
            .leftJoin('market.countries', 'country')
            .where('country.id = :id', { id })
            .orWhere('market.taxCountryCode = :code', { code: country.code })
            .orderBy('market.id')
            .getMany();
        if (0 < marketsUsingCountry.length) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('message.country-used-in-markets', {
                    marketCodes: unique(marketsUsingCountry.map(m => m.code)).join(', '),
                }),
            };
        }
        const sellersUsingCountry = await this.connection
            .getRepository(ctx, Seller)
            .createQueryBuilder('seller')
            .leftJoin('seller.taxOrigins', 'taxOrigin')
            .where('seller.countryCode = :code', { code: country.code })
            .orWhere('taxOrigin.countryCode = :code', { code: country.code })
            .orderBy('seller.id')
            .getMany();
        if (0 < sellersUsingCountry.length) {
            return {
                result: DeletionResult.NOT_DELETED,
                message: ctx.translate('message.country-used-by-sellers', {
                    sellerNames: sellersUsingCountry.map(seller => seller.name).join(', '),
                }),
            };
        }
        const deletedCountry = new Country(country);
        await this.connection.getRepository(ctx, Country).remove(country);
        await this.eventBus.publish(new CountryEvent(ctx, deletedCountry, 'deleted', id));
        return {
            result: DeletionResult.DELETED,
            message: '',
        };
    }
}
