import type {
    BooleanOperators,
    Country,
    CountryFilterParameter,
    CountryListOptions,
    DateOperators,
    DateRange,
    IdOperators,
    StringOperators,
} from '@vendure/common/lib/generated-types';

type SampleCountry = Pick<Country, 'id' | 'createdAt' | 'updatedAt' | 'name' | 'code' | 'enabled'>;

const countryRows: Array<[code: string, name: string, enabled?: boolean]> = [
    ['AR', 'Argentina'],
    ['AU', 'Australia'],
    ['AT', 'Austria'],
    ['BE', 'Belgium'],
    ['BR', 'Brazil'],
    ['CA', 'Canada'],
    ['CL', 'Chile', false],
    ['DK', 'Denmark'],
    ['EG', 'Egypt', false],
    ['FI', 'Finland'],
    ['FR', 'France'],
    ['DE', 'Germany'],
    ['GR', 'Greece'],
    ['IS', 'Iceland', false],
    ['IN', 'India'],
    ['IE', 'Ireland'],
    ['IT', 'Italy'],
    ['JP', 'Japan'],
    ['KE', 'Kenya', false],
    ['MX', 'Mexico'],
    ['NL', 'Netherlands'],
    ['NZ', 'New Zealand'],
    ['NO', 'Norway'],
    ['PT', 'Portugal'],
    ['ZA', 'South Africa', false],
    ['ES', 'Spain'],
    ['SE', 'Sweden'],
    ['CH', 'Switzerland'],
];

const countries = countryRows.map(([code, name, enabled = true], index): SampleCountry => {
    const day = String(index + 1).padStart(2, '0');
    return {
        id: String(index + 1),
        createdAt: `2026-01-${day}T09:00:00.000Z`,
        updatedAt: `2026-02-${day}T09:00:00.000Z`,
        name,
        code,
        enabled,
    };
});

type Operator = keyof (StringOperators & BooleanOperators & DateOperators & IdOperators);

const operators: Record<Operator, (value: string | boolean, operand: unknown) => boolean> = {
    eq: (value, operand) => value === operand,
    notEq: (value, operand) => value !== operand,
    contains: (value, operand) => includesText(value, operand),
    notContains: (value, operand) => !includesText(value, operand),
    in: (value, operand) => (operand as unknown[]).includes(value),
    notIn: (value, operand) => !(operand as unknown[]).includes(value),
    regex: (value, operand) => new RegExp(String(operand), 'i').test(String(value)),
    before: (value, operand) => value < String(operand),
    after: (value, operand) => value > String(operand),
    between: (value, operand) => value >= (operand as DateRange).start && value <= (operand as DateRange).end,
    // No sample country has an empty field
    isNull: (_value, operand) => operand !== true,
};

function includesText(value: string | boolean, text: unknown) {
    return String(value).toLowerCase().includes(String(text).trim().toLowerCase());
}

function matchesFilter(country: SampleCountry, filter: CountryFilterParameter): boolean {
    const { _and, _or, ...fields } = filter;
    return (
        (_and ?? []).every(nested => matchesFilter(country, nested)) &&
        (!_or || _or.some(nested => matchesFilter(country, nested))) &&
        Object.entries(fields).every(([field, conditions]) =>
            Object.entries(conditions ?? {}).every(([operator, operand]) => {
                if (!(field in country) || !(operator in operators)) {
                    throw new Error(`The sample countries have no filter "${field}.${operator}"`);
                }
                return operators[operator as Operator](country[field as keyof SampleCountry], operand);
            }),
        )
    );
}

function compareCountries(a: SampleCountry, b: SampleCountry, sort: CountryListOptions['sort']) {
    for (const [field, direction] of Object.entries(sort ?? {})) {
        const [x, y] = [a, b].map(country => String(country[field as keyof SampleCountry]));
        const order = x.localeCompare(y, 'en', { numeric: true });
        if (order !== 0) {
            return direction === 'DESC' ? -order : order;
        }
    }
    return 0;
}

/**
 * Answers a `countries` list query from a fixed set of countries, with the filters, sorting and paging
 * the list asks for. A filter it can't apply is an error, as it is on a server.
 */
export function countriesSampleData({ options }: { options?: CountryListOptions | null }) {
    const matches = countries
        .filter(country => matchesFilter(country, options?.filter ?? {}))
        .sort((a, b) => compareCountries(a, b, options?.sort));
    const skip = options?.skip ?? 0;
    return {
        countries: {
            items: matches.slice(skip, options?.take == null ? undefined : skip + options.take),
            totalItems: matches.length,
        },
    };
}
