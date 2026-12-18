import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/vdb/components/ui/select.js';
import { useContentLanguages } from '@/vdb/hooks/use-content-languages.js';
import { cn } from '@/vdb/lib/utils.js';

interface ContentLanguageSelectorProps {
    /** Not read: the select always shows the page's content language. */
    value?: string;
    onChange?: (value: string) => void;
    className?: string;
}

/**
 * Picks the page's content language, the translation which the page's translated fields edit.
 * It changes the `lang` of the URL, not the user's default content language.
 *
 * @deprecated Since 4.0.0. A PageBlock which holds translated fields shows a language select
 * of its own. To read or change the page's language in code, use `useContentLanguages`.
 */
export function ContentLanguageSelector({ onChange, className }: ContentLanguageSelectorProps) {
    const { languages, contentLanguage, setContentLanguage } = useContentLanguages();

    return (
        <Select
            items={Object.fromEntries(languages.map(({ code, label }) => [code, label]))}
            value={contentLanguage}
            onValueChange={next => {
                if (next != null) {
                    onChange?.(next);
                    setContentLanguage(next);
                }
            }}
        >
            <SelectTrigger className={cn('w-[200px]', className)}>
                <SelectValue placeholder="Select language" />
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
