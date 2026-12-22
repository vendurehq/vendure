import { LanguageCode } from '@vendure/common/lib/generated-types';

import { RequestContext } from '../../../api/common/request-context';
import { UserInputError } from '../../../common/error/errors';
import { TransactionalConnection } from '../../../connection/transactional-connection';
import { Country } from '../../../entity/region/country.entity';
import type { GlobalSettingsService } from '../../services/global-settings.service';

/**
 * Throws a UserInputError unless every language is one of the languages which the GlobalSettings
 * make available.
 *
 * @internal
 */
export async function assertLanguagesAvailable(
    ctx: RequestContext,
    globalSettingsService: GlobalSettingsService,
    languageCodes: LanguageCode[],
): Promise<void> {
    const { availableLanguages } = await globalSettingsService.getSettings(ctx);
    const unavailable = languageCodes.find(code => !availableLanguages.includes(code));
    if (unavailable) {
        throw new UserInputError('error.market-language-not-available', { languageCode: unavailable });
    }
}

/**
 * A country code is stored with no foreign key, so it is checked to be the code of a Country.
 * `null` or an empty string clears it, and `undefined` leaves it unchanged. `errorKey` is the
 * message of the UserInputError for a code which is no Country's.
 *
 * @internal
 */
export async function checkedCountryCode(
    ctx: RequestContext,
    connection: TransactionalConnection,
    countryCode: string | null | undefined,
    errorKey: string,
): Promise<string | null | undefined> {
    if (countryCode === undefined) {
        return undefined;
    }
    if (!countryCode) {
        return null;
    }
    const country = await connection.getRepository(ctx, Country).findOne({ where: { code: countryCode } });
    if (!country) {
        throw new UserInputError(errorKey, { countryCode });
    }
    return countryCode;
}
