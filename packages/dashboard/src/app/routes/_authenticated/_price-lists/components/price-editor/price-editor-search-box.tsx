import { InputGroup, InputGroupAddon, InputGroupInput } from '@/vdb/components/ui/input-group.js';
import { useLingui } from '@lingui/react/macro';
import { Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { MAX_SEARCH_LENGTH, parseSearchTerm } from '../../../../../common/prices/price-editor-search.js';

/** How long the search waits after the last key before it reads. */
const SEARCH_DELAY_MS = 300;

/**
 * Searches the rows by variant name or SKU. The term goes to the URL a moment after the last key,
 * or at once on Enter. A term set from elsewhere, such as a saved selection, replaces the text.
 */
export function PriceEditorSearchBox({
    value,
    onChange,
}: Readonly<{ value: string | undefined; onChange: (term: string | undefined) => void }>) {
    const { t } = useLingui();
    const [text, setText] = useState(value ?? '');
    const [seen, setSeen] = useState(value);
    // The last term this box sent, or that came from elsewhere.
    const [sent, setSent] = useState(value);
    const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
    const shown = useRef(text);
    useEffect(() => {
        shown.current = text;
    }, [text]);
    if (seen !== value) {
        setSeen(value);
        // When the URL catches up with a term this box sent, the text typed since stays.
        if (value !== sent) {
            setSent(value);
            setText(value ?? '');
        }
    }
    useEffect(() => () => clearTimeout(timer.current), []);

    const commit = (next: string, delay: number) => {
        clearTimeout(timer.current);
        timer.current = setTimeout(() => {
            const term = parseSearchTerm(next);
            // A term set from elsewhere in the meantime replaced the text: it is no longer shown.
            if (next === shown.current && term !== sent) {
                setSent(term);
                onChange(term);
            }
        }, delay);
    };

    return (
        <InputGroup className="w-full md:w-72">
            <InputGroupAddon>
                <Search />
            </InputGroupAddon>
            <InputGroupInput
                type="search"
                value={text}
                maxLength={MAX_SEARCH_LENGTH}
                placeholder={t`Search by name or SKU`}
                aria-label={t`Search by name or SKU`}
                onChange={event => {
                    setText(event.target.value);
                    commit(event.target.value, SEARCH_DELAY_MS);
                }}
                onKeyDown={event => {
                    if (event.key === 'Enter') {
                        commit(text, 0);
                    }
                }}
            />
        </InputGroup>
    );
}
