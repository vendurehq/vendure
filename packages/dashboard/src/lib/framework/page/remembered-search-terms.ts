/** The limit of the memory that the Dashboard uses for this. */
export const MAX_REMEMBERED_TERMS = 50;

export interface RememberedTerm {
    term: string;
    /** The Store, Seller and Market of the search. */
    scopeKey: string;
}

/**
 * The search terms of one session, by the key of the list's history entry. The oldest one is first,
 * and leaves when there are too many. Users search for personal data, so the terms are only in
 * memory, and the end of the session forgets them.
 */
const terms = new Map<string, RememberedTerm>();
let termsAccessKey: string | undefined;

/** The terms, without those of another administrator, an earlier session or other role assignments. */
export function getRememberedTerms(accessKey: string) {
    if (termsAccessKey !== accessKey) {
        terms.clear();
        termsAccessKey = accessKey;
    }
    return terms;
}

export function forgetRememberedTerms() {
    terms.clear();
}
