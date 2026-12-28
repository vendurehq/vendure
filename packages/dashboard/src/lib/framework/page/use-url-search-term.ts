import { type AnyRoute, type AnyRouter, useNavigate, useRouter } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';

const DEBOUNCE_MS = 500;

/**
 * Keeps the search term of a list in the `search` param of its URL, so that Back restores it.
 * `searchTerm` is the text of the search input, `debouncedSearchTerm` the term of the URL.
 * Not enabled, it ignores the URL and returns false.
 */
export function useUrlSearchTerm(route: AnyRoute, enabled: boolean) {
    const router: AnyRouter = useRouter();
    const navigate = useNavigate<AnyRouter>({ from: route.fullPath });
    const { search, page } = route.useSearch();
    // The router parses `?search=123` to a number
    const urlTerm = !enabled || search === undefined ? '' : String(search);
    const [searchTerm, setSearchTerm] = useState(urlTerm);
    const writtenTerm = useRef(urlTerm);
    const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

    // Back or a link changed the URL. A term that comes from the input must not overwrite newer input.
    useEffect(() => {
        if (urlTerm !== writtenTerm.current) {
            clearTimeout(timer.current);
            writtenTerm.current = urlTerm;
            setSearchTerm(urlTerm);
        }
    }, [urlTerm]);
    useEffect(() => () => clearTimeout(timer.current), []);

    const onSearchInputChange = (term: string) => {
        setSearchTerm(term);
        clearTimeout(timer.current);
        const { pathname } = router.latestLocation;
        timer.current = setTimeout(() => {
            // The user opened another page meanwhile, and a navigation here would cancel that
            if (term === writtenTerm.current || router.latestLocation.pathname !== pathname) {
                return;
            }
            writtenTerm.current = term;
            void navigate({
                // From a later page, Back returns to that page without the term
                replace: !page || Number(page) === 1,
                search: (prev: Record<string, unknown>) =>
                    ({ ...prev, search: term || undefined, page: 1 }) as never,
            });
        }, DEBOUNCE_MS);
    };

    return enabled && { searchTerm, debouncedSearchTerm: urlTerm, onSearchInputChange };
}
