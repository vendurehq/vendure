import { OwnerKind } from '@vendure/common/lib/generated-types';
import { SimpleGraphQLClient } from '@vendure/testing';

import { graphql } from '../graphql/graphql-admin';

const storeShippingMethodsDocument = graphql(`
    query StoreShippingMethodsToCopy {
        shippingMethods {
            items {
                id
                code
                fulfillmentHandlerCode
                owner {
                    kind
                    storeId
                }
                checker {
                    code
                    args {
                        name
                        value
                    }
                }
                calculator {
                    code
                    args {
                        name
                        value
                    }
                }
                translations {
                    languageCode
                    name
                    description
                }
            }
        }
    }
`);

const createStoreShippingMethodDocument = graphql(`
    mutation CreateStoreShippingMethodCopy($input: CreateShippingMethodInput!) {
        createShippingMethod(input: $input) {
            id
        }
    }
`);

/**
 * Gives the Store its own copy of each ShippingMethod of another Store, by default those the
 * client's current context reads. A ShippingMethod is used only in the Store which owns it, so a
 * test which shops in a second Store needs its own methods there. The client needs a global
 * context, or permissions in both Stores. Returns the ids of the copies, in the order of the
 * originals.
 */
export async function copyShippingMethodsToStore(
    adminClient: SimpleGraphQLClient,
    storeId: string,
    fromStoreId?: string | null,
): Promise<string[]> {
    const { shippingMethods } = await adminClient.query(storeShippingMethodsDocument);
    const ids: string[] = [];
    for (const method of shippingMethods.items) {
        const ownerStoreId = method.owner?.kind === OwnerKind.STORE ? method.owner.storeId : undefined;
        if (
            ownerStoreId == null ||
            ownerStoreId === storeId ||
            (fromStoreId != null && ownerStoreId !== fromStoreId)
        ) {
            continue;
        }
        const { createShippingMethod } = await adminClient.query(createStoreShippingMethodDocument, {
            input: {
                code: `${method.code}-${String(storeId)}`,
                fulfillmentHandler: method.fulfillmentHandlerCode,
                checker: { code: method.checker.code, arguments: method.checker.args },
                calculator: { code: method.calculator.code, arguments: method.calculator.args },
                translations: method.translations.map(t => ({
                    languageCode: t.languageCode,
                    name: t.name,
                    description: t.description,
                })),
                owner: { kind: OwnerKind.STORE, storeId },
            },
        });
        ids.push(createShippingMethod.id);
    }
    return ids;
}
