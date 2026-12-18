import { useScope } from '@/vdb/hooks/use-scope.js';

/**
 * The scope rules of the Stores list. Outside a global context the list shows the active Store
 * only, and no Store can be created there.
 */
export function useStoreList() {
    const { isGlobal, store } = useScope();
    const storeId = store?.id;
    return {
        canCreate: isGlobal,
        transformVariables: <V extends { options?: { filter?: unknown } }>(variables: V): V => {
            if (isGlobal || !storeId) {
                return variables;
            }
            const filter = variables.options?.filter;
            return {
                ...variables,
                options: {
                    ...variables.options,
                    filter: filter ? { _and: [filter, { id: { eq: storeId } }] } : { id: { eq: storeId } },
                },
            };
        },
    };
}
