import type { SampleData } from '../providers.js';

type SampleCountry = {
    id: string;
    createdAt: string;
    updatedAt: string;
    name: string;
    code: string;
    enabled: boolean;
};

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

type Operators = Record<string, any>;
type CountryFilter = Record<string, any>;
interface CountryListOptions {
    take?: number;
    skip?: number;
    sort?: Record<string, 'ASC' | 'DESC'>;
    filter?: CountryFilter;
}

// The filter operators which the list filters offer for the fields of a Country
const operators: Record<string, (value: any, operand: any) => boolean> = {
    eq: (value, operand) => value === operand,
    notEq: (value, operand) => value !== operand,
    contains: (value, operand) => value.toLowerCase().includes(operand.toLowerCase()),
    notContains: (value, operand) => !value.toLowerCase().includes(operand.toLowerCase()),
    in: (value, operand) => operand.includes(value),
    notIn: (value, operand) => !operand.includes(value),
    regex: (value, operand) => new RegExp(operand, 'i').test(value),
    before: (value, operand) => value < operand,
    after: (value, operand) => value > operand,
    between: (value, operand) => value >= operand.start && value <= operand.end,
    isNull: (value, operand) => (value === null) === operand,
};

function matchesFilter(country: SampleCountry, filter: CountryFilter): boolean {
    return Object.entries(filter).every(([key, condition]) => {
        if (key === '_and') {
            return condition.every((nested: CountryFilter) => matchesFilter(country, nested));
        }
        if (key === '_or') {
            return condition.some((nested: CountryFilter) => matchesFilter(country, nested));
        }
        return Object.entries((condition ?? {}) as Operators).every(([operator, operand]) =>
            operators[operator](country[key as keyof SampleCountry], operand),
        );
    });
}

function compareCountries(a: SampleCountry, b: SampleCountry, sort: CountryListOptions['sort'] = {}) {
    for (const [field, direction] of Object.entries(sort)) {
        const order = String(a[field as keyof SampleCountry]).localeCompare(
            String(b[field as keyof SampleCountry]),
            'en',
            { numeric: true },
        );
        if (order !== 0) {
            return direction === 'DESC' ? -order : order;
        }
    }
    return 0;
}

/**
 * Answers the `countries` list query from a fixed set of countries, with the filters, sorting and
 * paging the list asks for. Any other query has no sample data.
 */
export const countriesSampleData: SampleData = (document, variables) => {
    const queriesCountries = document.definitions.some(
        definition =>
            definition.kind === 'OperationDefinition' &&
            definition.operation === 'query' &&
            definition.selectionSet.selections.every(
                selection => selection.kind === 'Field' && selection.name.value === 'countries',
            ),
    );
    if (!queriesCountries) {
        return undefined;
    }
    const { take, skip = 0, sort, filter = {} }: CountryListOptions = variables?.options ?? {};
    const matches = countries
        .filter(country => matchesFilter(country, filter))
        .sort((a, b) => compareCountries(a, b, sort));
    return {
        countries: {
            items: matches.slice(skip, take === undefined ? undefined : skip + take),
            totalItems: matches.length,
        },
    };
};
