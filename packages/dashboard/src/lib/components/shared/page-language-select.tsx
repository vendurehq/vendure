import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/vdb/components/ui/select.js';
import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import { useContentLanguages } from '@/vdb/hooks/use-content-languages.js';
import { useIsPageSkeleton } from '@/vdb/hooks/use-is-page-skeleton.js';
import { useLingui } from '@lingui/react/macro';

/** True when the page has more than one content language, so there is one to pick. */
export function useHasPageLanguageChoice() {
    return useContentLanguages().languages.length > 1;
}

/**
 * The language a block's translated fields edit: the page's content language, kept in the URL
 * (see `useContentLanguages`). Every block with translated fields shows one, and they all read
 * and write the same `lang`, so they always agree. The skeleton of a loading page draws its box.
 */
export function PageLanguageSelect() {
    const { t } = useLingui();
    const { languages, contentLanguage, setContentLanguage } = useContentLanguages();
    const isSkeleton = useIsPageSkeleton();
    if (isSkeleton) {
        return <Skeleton className="h-7 w-24" />;
    }
    return (
        <Select
            items={Object.fromEntries(languages.map(({ code, label }) => [code, label]))}
            value={contentLanguage}
            onValueChange={value => {
                if (value != null) {
                    setContentLanguage(value);
                }
            }}
        >
            <SelectTrigger size="sm" aria-label={t`Language`} data-testid="page-language-select">
                <SelectValue />
            </SelectTrigger>
            <SelectContent>
                {languages.map(({ code, label }) => (
                    <SelectItem key={code} value={code}>
                        {label}
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    );
}
