import { useFormatSettings } from '@vendure-io/ui/components/molecules/format-provider';
import type { Locale } from 'date-fns/locale';
import { useEffect, useState } from 'react';

let calendarLocales: Promise<Map<string, Locale>> | undefined;

function loadCalendarLocales() {
    calendarLocales ??= import('react-day-picker/locale')
        .then(({ enUSJalali, faIRJalali, ...locales }) => {
            // These pickers use the Gregorian calendar. The Jalali variants share its locale codes.
            return new Map(Object.values(locales).map(locale => [locale.code.toLowerCase(), locale]));
        })
        .catch(error => {
            calendarLocales = undefined;
            throw error;
        });
    return calendarLocales;
}

const localeAliases: Readonly<Record<string, string>> = {
    fa: 'fa-ir',
    'pt-pt': 'pt',
    zh: 'zh-cn',
    'zh-hans': 'zh-cn',
    'zh-hant': 'zh-tw',
};

export async function resolveDayPickerLocale(locale: string | undefined): Promise<Locale | undefined> {
    if (!locale) {
        return undefined;
    }

    const { baseName, language, script, region } = new Intl.Locale(locale);
    if (baseName === 'en' || baseName === 'en-US') {
        return undefined;
    }

    const locales = await loadCalendarLocales();
    const candidates = [
        baseName,
        region && `${language}-${region}`,
        script && `${language}-${script}`,
        language,
    ];

    for (const candidate of candidates) {
        if (candidate) {
            const key = candidate.toLowerCase();
            const match = locales.get(key) ?? locales.get(localeAliases[key]);
            if (match) {
                return match;
            }
        }
    }
    return undefined;
}

/** Returns the calendar locale for the Dashboard display locale. */
export function useDayPickerLocale() {
    const { locale } = useFormatSettings();
    const [resolved, setResolved] = useState<{ tag: string; value: Locale | undefined }>();

    useEffect(() => {
        if (!locale) {
            return;
        }
        let active = true;
        void resolveDayPickerLocale(locale).then(
            value => {
                if (active) {
                    setResolved({ tag: locale, value });
                }
            },
            () => {
                if (active) {
                    setResolved({ tag: locale, value: undefined });
                }
            },
        );
        return () => {
            active = false;
        };
    }, [locale]);

    return resolved?.tag === locale ? resolved?.value : undefined;
}
