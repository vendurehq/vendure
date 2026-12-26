export const CONTENT_LANGUAGE_HEADER = 'x-vendure-dashboard-content-language';

/**
 * Request headers which send a request in a content language of its own, instead of the saved one.
 * A query with the language in its key uses them, so that its result is always in that language.
 * The API client removes the header before it sends the request.
 */
export function getContentLanguageHeaders(contentLanguage: string): Record<string, string> {
    return { [CONTENT_LANGUAGE_HEADER]: contentLanguage };
}
