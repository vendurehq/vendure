import { useScope } from '@/vdb/hooks/use-scope.js';
import { getScopeKey } from '@/vdb/utils/scope.js';
import { type AnyRoute, type AnyRouter, useNavigate, useRouter } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';

import { useAccessKey } from './use-access-key.js';

const DEBOUNCE_MS = 500;
/** The limit of the memory that the Dashboard uses for this. */
export const MAX_REMEMBERED_TERMS = 50;

interface RememberedTerm {
    term: string;
    /** The Store, Seller and Market of the search. */
    scopeKey: string;
}

/**
 * The search terms of one session, by the key of the list's history entry. The oldest one is first,
 * and leaves when there are too many.
 */
const terms = new Map<string, RememberedTerm>();
let termsAccessKey: string | undefined;

/** The terms, without those of another administrator, an earlier session or other role assignments. */
function getTerms(accessKey: string) {
    if (termsAccessKey !== accessKey) {
        terms.clear();
        termsAccessKey = accessKey;
    }
    return terms;
}

/**
 * Restores the search term of a list on Back, as `useUrlSearchTerm` does, but from memory: for a term
 * that must not be in a URL or in the browser history, such as the email address of a customer. It
 * ignores the `search` param, and a reload of the document forgets the terms.
 */
export function useRememberedSearchTerm(route: AnyRoute, enabled: boolean) {
    const router: AnyRouter = useRouter();
    const navigate = useNavigate<AnyRouter>({ from: route.fullPath });
    const search = route.useSearch();
    const accessKey = useAccessKey();
    const scopeKey = getScopeKey(useScope().scope);

    const [initialTerm] = useState(() => {
        const entry = enabled
            ? getTerms(accessKey).get(router.latestLocation.state.__TSR_key ?? '')
            : undefined;
        return entry?.scopeKey === scopeKey ? entry.term : '';
    });
    const [searchTerm, setSearchTerm] = useState(initialTerm);
    const [applied, setApplied] = useState({ search, term: initialTerm });
    // The term of the history entry that the router opens. Without a scope it is the user's input.
    const next = useRef<{ term: string; scopeKey?: string }>({ term: initialTerm });
    const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

    const applyNext = () => {
        const entry = next.current;
        const term = entry.scopeKey === undefined || entry.scopeKey === scopeKey ? entry.term : '';
        setApplied({ search, term });
        if (entry.scopeKey !== undefined) {
            setSearchTerm(term);
        }
    };
    // In the render that has the page and filters of the new entry, so no request mixes two entries
    if (enabled && applied.search !== search) {
        applyNext();
    }
    // Not in the render, which React can discard and repeat
    useEffect(() => {
        next.current = { term: applied.term };
    }, [applied]);

    useEffect(() => {
        if (!enabled) {
            return;
        }
        const unsubscribe = [
            router.subscribe('onBeforeNavigate', ({ fromLocation, toLocation, pathChanged }) => {
                const remembered = getTerms(accessKey);
                const fromKey = fromLocation?.state.__TSR_key;
                if (fromKey) {
                    remembered.delete(fromKey);
                    remembered.set(fromKey, { term: applied.term, scopeKey });
                    if (remembered.size > MAX_REMEMBERED_TERMS) {
                        remembered.delete(remembered.keys().next().value as string);
                    }
                }
                // A new entry of the list, such as its next page, keeps the term
                const entry = pathChanged ? undefined : remembered.get(toLocation.state.__TSR_key ?? '');
                if (entry) {
                    clearTimeout(timer.current);
                    next.current = entry;
                }
            }),
            // Two entries can have the same search params
            router.subscribe('onResolved', () => {
                if (next.current.scopeKey !== undefined || next.current.term !== applied.term) {
                    applyNext();
                }
            }),
        ];
        return () => unsubscribe.forEach(stop => stop());
    });
    useEffect(() => () => clearTimeout(timer.current), []);

    const onSearchInputChange = (term: string) => {
        setSearchTerm(term);
        clearTimeout(timer.current);
        const { pathname } = router.latestLocation;
        timer.current = setTimeout(() => {
            // The user opened another page meanwhile, and a navigation here would cancel that
            if (term === next.current.term || router.latestLocation.pathname !== pathname) {
                return;
            }
            next.current = { term };
            const { page } = router.latestLocation.search as { page?: number | string };
            if (!page || Number(page) === 1) {
                setApplied(prev => ({ ...prev, term }));
                return;
            }
            // From a later page, Back returns to that page without the term
            void navigate({ search: (prev: Record<string, unknown>) => ({ ...prev, page: 1 }) as never });
        }, DEBOUNCE_MS);
    };

    return { searchTerm, debouncedSearchTerm: applied.term, onSearchInputChange };
}
