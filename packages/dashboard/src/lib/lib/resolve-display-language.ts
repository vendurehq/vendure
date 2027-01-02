/**
 * @description
 * Options for {@link resolveDisplayLanguage}.
 */
export interface ResolveDisplayLanguageOptions {
    /**
     * @description
     * The browser's preferred languages in order, e.g. `navigator.languages`.
     */
    preferredLanguages?: readonly (string | null | undefined)[] | null;
    /**
     * @description
     * A single preferred language, e.g. `navigator.language`, used when
     * `preferredLanguages` is empty or contains no usable tag.
     */
    fallbackLanguage?: string | null;
    /**
     * @description
     * The Dashboard languages configured for this instance, as LanguageCodes
     * (e.g. `en`, `zh_Hant`, `pt_BR`).
     */
    availableLanguages: readonly string[];
    /**
     * @description
     * The configured default Dashboard language, used when no preferred
     * language matches an available language.
     */
    defaultLanguage: string;
}

function normalizeTag(tag: string): string {
    return tag.trim().replace(/_/g, '-').toLowerCase();
}

/**
 * @description
 * Resolves the initial Dashboard display language before sign-in: the first
 * preferred browser language which matches a configured Dashboard language,
 * or the configured default when none match.
 *
 * Matching is tried per preferred language, in order:
 * 1. an exact match (`pt-BR` -> `pt_BR`),
 * 2. a language + script match, including the script implied by a region-only
 *    Chinese tag (`zh-Hant-TW` and `zh-TW` -> `zh_Hant`, `zh-CN` -> `zh_Hans`),
 * 3. a base-language match (`he-IL` -> `he`),
 * 4. any configured variant of the base language, preferring the configured
 *    default when it is such a variant.
 *
 * A saved Dashboard language is handled by the caller and takes precedence
 * over this browser detection; authenticated server settings take precedence
 * over both once they load.
 */
export function resolveDisplayLanguage(options: ResolveDisplayLanguageOptions): string {
    const { preferredLanguages, fallbackLanguage, availableLanguages, defaultLanguage } = options;
    const availableByNormalizedTag = new Map(
        availableLanguages.map(language => [normalizeTag(language), language]),
    );

    const preferred = (preferredLanguages ?? []).filter(
        (tag): tag is string => typeof tag === 'string' && tag.trim().length > 0,
    );
    const candidates = preferred.length > 0 ? preferred : fallbackLanguage ? [fallbackLanguage] : [];

    for (const candidate of candidates) {
        const match = matchPreferredLanguage(candidate, availableByNormalizedTag, defaultLanguage);
        if (match) {
            return match;
        }
    }

    return (
        availableByNormalizedTag.get(normalizeTag(defaultLanguage)) ??
        availableByNormalizedTag.get('en') ??
        availableLanguages[0] ??
        defaultLanguage
    );
}

function matchPreferredLanguage(
    candidate: string,
    availableByNormalizedTag: Map<string, string>,
    defaultLanguage: string,
): string | undefined {
    const normalized = normalizeTag(candidate);
    const exact = availableByNormalizedTag.get(normalized);
    if (exact) {
        return exact;
    }

    const [baseLanguage, secondSubtag] = normalized.split('-');
    if (!baseLanguage) {
        return undefined;
    }

    // Language + script, e.g. zh-Hant-TW -> zh_Hant. Region-only Chinese tags
    // (zh-TW, zh-CN) carry no script subtag, so fall back to the script CLDR
    // implies for the tag via Intl.Locale maximization.
    const script = secondSubtag?.length === 4 ? secondSubtag : impliedScript(candidate, baseLanguage);
    if (script) {
        const scriptMatch = availableByNormalizedTag.get(`${baseLanguage}-${script}`);
        if (scriptMatch) {
            return scriptMatch;
        }
    }

    const baseMatch = availableByNormalizedTag.get(baseLanguage);
    if (baseMatch) {
        return baseMatch;
    }

    // No exact, script or base match: accept a configured variant of the base
    // language (e.g. pt -> pt_BR), preferring the configured default.
    const variants = [...availableByNormalizedTag.entries()]
        .filter(([tag]) => tag.startsWith(`${baseLanguage}-`))
        .map(([, language]) => language);
    if (variants.length > 0) {
        return variants.includes(defaultLanguage) ? defaultLanguage : variants[0];
    }

    return undefined;
}

function impliedScript(candidate: string, baseLanguage: string): string | undefined {
    // Only Chinese distinguishes its configured Dashboard languages by script;
    // maximizing other tags could imply a script the user did not ask for.
    if (baseLanguage !== 'zh') {
        return undefined;
    }
    try {
        return new Intl.Locale(candidate).maximize().script?.toLowerCase();
    } catch {
        return undefined;
    }
}
