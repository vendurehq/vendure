import { SimpleGraphQLClient } from '@vendure/testing';

import { graphql, VariablesOf } from '../graphql/graphql-admin';

export const savePriceListEntryChangesDocument = graphql(`
    mutation E2eSavePriceListEntryChanges($input: PriceListEntryChangesInput!) {
        savePriceListEntryChanges(input: $input) {
            saved
            entries {
                id
                priceListId
                productVariantId
                type
                price
                percentage
                minQuantity
                updatedAt
            }
            failures {
                kind
                index
                code
                message
            }
        }
    }
`);

type ChangesInput = VariablesOf<typeof savePriceListEntryChangesDocument>['input'];
export type PriceListEntryInput = NonNullable<ChangesInput['upserts']>[number]['entry'];

/**
 * Saves the changes and throws with the failure messages if any change fails, so that a fixture
 * cannot carry on with entries which were not written.
 */
async function saveOrThrow(adminClient: SimpleGraphQLClient, input: ChangesInput) {
    const { savePriceListEntryChanges: result } = await adminClient.query(savePriceListEntryChangesDocument, {
        input,
    });
    if (!result.saved) {
        throw new Error(result.failures.map(failure => failure.message).join('; '));
    }
    return result.entries;
}

/**
 * Creates or replaces entries of a list without stating the entries they replace, as an import
 * does. Returns the saved entries in the order of the input.
 */
export function upsertPriceListEntries(
    adminClient: SimpleGraphQLClient,
    priceListId: string,
    entries: PriceListEntryInput[],
) {
    return saveOrThrow(adminClient, { upserts: entries.map(entry => ({ priceListId, entry })) });
}

/** Removes entries of a list by their variant and minimum quantity. */
export async function removePriceListEntries(
    adminClient: SimpleGraphQLClient,
    priceListId: string,
    cells: Array<{ productVariantId: string; minQuantity?: number }>,
): Promise<void> {
    await saveOrThrow(adminClient, { removals: cells.map(cell => ({ priceListId, ...cell })) });
}
