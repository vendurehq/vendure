import { RelationSelector } from '@/vdb/components/data-input/relation-selector.js';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/vdb/components/ui/select.js';
import { Skeleton } from '@/vdb/components/ui/skeleton.js';
import { graphql } from '@/vdb/graphql/graphql.js';
import { useAvailableCountries } from '@/vdb/hooks/use-available-countries.js';
import { Trans, useLingui } from '@lingui/react/macro';

const countryOptionsDocument = graphql(`
    query CountryOptions($options: CountryListOptions) {
        countries(options: $options) {
            items {
                id
                name
            }
            totalItems
        }
    }
`);

const NO_COUNTRY = '__none__';

interface CountrySelectBaseProps {
    /** The accessible name of the select. Defaults to "Country". */
    'aria-label'?: string;
    disabled?: boolean;
}

/**
 * The props of a select that picks one country and cannot be cleared, as in an address form.
 */
export interface SingleCountrySelectProps extends CountrySelectBaseProps {
    multiple?: false;
    clearable?: false;
    /** Whether the value is the id or the code of the country. Defaults to `'code'`. */
    valueKey?: 'id' | 'code';
    value: string | undefined;
    onChange: (value: string) => void;
}

/**
 * The props of a select that picks one country and can be cleared.
 */
export interface ClearableCountrySelectProps extends CountrySelectBaseProps {
    multiple?: false;
    clearable: true;
    valueKey?: 'id' | 'code';
    value: string | null | undefined;
    onChange: (value: string | null) => void;
}

/**
 * The props of a searchable select that picks several countries by id.
 */
export interface MultipleCountrySelectProps extends CountrySelectBaseProps {
    multiple: true;
    value: string[] | undefined;
    onChange: (value: string[]) => void;
}

export type CountrySelectProps =
    | SingleCountrySelectProps
    | ClearableCountrySelectProps
    | MultipleCountrySelectProps;

/**
 * @description
 * Selects one or more of the enabled countries.
 *
 * - By default it selects one country and reports its code. `valueKey="id"` reports its id.
 * - `clearable` adds a "None" entry that reports `null`.
 * - `multiple` is a searchable select of several countries, reported by id. It searches every
 *   country, enabled or not, as the multi-select of a Market always did.
 *

 * A single select never gets an `undefined` value: Base UI decides on
 * its first render whether a Select is controlled, by testing `value !== undefined`, and a form
 * renders once before react-hook-form has applied the saved value. Passing `undefined` on that
 * render would leave the Select uncontrolled for good, so the saved country would never appear.
 * {@link CountrySelector} is the different widget that adds countries to a zone.
 */
export function CountrySelect(props: Readonly<CountrySelectProps>) {
    if (props.multiple) {
        return <MultipleCountrySelect {...props} />;
    }
    return <SingleCountrySelect {...props} />;
}

function MultipleCountrySelect({
    value,
    onChange,
    disabled,
    'aria-label': ariaLabel,
}: Readonly<MultipleCountrySelectProps>) {
    const { t } = useLingui();
    return (
        <RelationSelector<{ id: string; name: string }>
            config={{
                listQuery: countryOptionsDocument,
                idKey: 'id',
                labelKey: 'name',
                multiple: true,
                placeholder: t`Search countries...`,
                buildSearchFilter: term => ({ name: { contains: term } }),
            }}
            selectorLabel={ariaLabel ?? <Trans>Select countries</Trans>}
            value={value ?? []}
            disabled={disabled}
            onChange={newValue => onChange(Array.isArray(newValue) ? newValue : [])}
        />
    );
}

function SingleCountrySelect(props: Readonly<SingleCountrySelectProps | ClearableCountrySelectProps>) {
    const { value, valueKey = 'code', clearable, disabled, 'aria-label': ariaLabel } = props;
    const { t } = useLingui();
    const { data, isPending } = useAvailableCountries();

    if (isPending) {
        return <Skeleton className="h-9 w-full" />;
    }

    const countries = data?.countries.items ?? [];
    const options = countries.map(country => ({
        key: country[valueKey],
        name: `${country.name} (${country.code})`,
    }));
    // A clearable select keeps a saved code of a country that is not enabled selectable, so that
    // saving the form does not drop it. Any other select shows nothing selected for such a value.
    if (clearable && valueKey === 'code' && value && !options.some(option => option.key === value)) {
        options.push({ key: value, name: value });
    }
    const noneLabel = t`None`;
    // Base UI prints the raw value of a Select when no item has it, so an unknown value is not passed
    const known = !!value && options.some(option => option.key === value);
    const selected = known ? value : clearable ? NO_COUNTRY : '';

    return (
        <Select
            items={{
                ...(clearable ? { [NO_COUNTRY]: noneLabel } : {}),
                ...Object.fromEntries(options.map(option => [option.key, option.name])),
            }}
            value={selected}
            disabled={disabled}
            onValueChange={newValue => {
                // The Select has no clear affordance of its own, so an empty value only arrives if
                // Base UI emits one during teardown. Ignoring it keeps the saved country in the
                // form rather than blanking the field.
                if (!newValue) {
                    return;
                }
                if (props.clearable) {
                    props.onChange(newValue === NO_COUNTRY ? null : (newValue as string));
                } else {
                    props.onChange(newValue as string);
                }
            }}
        >
            <SelectTrigger aria-label={ariaLabel ?? t`Country`}>
                <SelectValue placeholder={<Trans>Select a country</Trans>} />
            </SelectTrigger>
            <SelectContent>
                {clearable ? <SelectItem value={NO_COUNTRY}>{noneLabel}</SelectItem> : null}
                {options.map(option => (
                    <SelectItem key={option.key} value={option.key}>
                        {option.name}
                    </SelectItem>
                ))}
            </SelectContent>
        </Select>
    );
}
