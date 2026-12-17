import { api } from '@/vdb/graphql/api.js';
import { graphql } from '@/vdb/graphql/graphql.js';
import { useSortedLanguages } from '@/vdb/hooks/use-sorted-languages.js';
import { useLingui } from '@lingui/react/macro';
import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';

import { MultiSelect } from './multi-select.js';

const availableGlobalLanguages = graphql(`
    query AvailableGlobalLanguages {
        globalSettings {
            availableLanguages
        }
    }
`);

export interface LanguageSelectorProps<T extends boolean> {
    value: T extends true ? string[] : string;
    onChange: (value: T extends true ? string[] : string) => void;
    multiple?: T;
    availableLanguageCodes?: string[];
    /**
     * The id of the control, so that a `<Label htmlFor>` names it.
     */
    id?: string;
    /**
     * Locks the field: it shows its value, but cannot be focused or changed.
     */
    disabled?: boolean;
}

export function LanguageSelector<T extends boolean>(props: LanguageSelectorProps<T>) {
    const { data } = useQuery({
        queryKey: ['availableGlobalLanguages'],
        queryFn: () => api.query(availableGlobalLanguages),
    });
    const { value, onChange, multiple, availableLanguageCodes, id, disabled } = props;
    const { t } = useLingui();

    const sortedLanguages = useSortedLanguages(
        availableLanguageCodes ?? data?.globalSettings.availableLanguages ?? undefined,
    );

    const items = useMemo(
        () =>
            sortedLanguages.map(language => ({
                value: language.code,
                label: language.label,
            })),
        [sortedLanguages],
    );

    return (
        <MultiSelect
            id={id}
            disabled={disabled}
            value={value}
            onChange={onChange}
            multiple={multiple}
            items={items}
            placeholder={t`Select a language`}
        />
    );
}
