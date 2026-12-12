import { api } from '@/vdb/graphql/api.js';
import {
    getSettingsStoreValueDocument,
    setSettingsStoreValueDocument,
} from '@/vdb/graphql/settings-store-operations.js';
import { usePermissions } from '@/vdb/hooks/use-permissions.js';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

export const STORE_COLOR_SETTINGS_KEY = 'vendure.dashboard.storeColors';
export const storeColorValues = ['neutral', 'viz-1', 'viz-2', 'viz-3', 'viz-4', 'viz-5'] as const;
export type StoreColor = (typeof storeColorValues)[number];
export type StoreColorMap = Record<string, StoreColor>;

const queryKey = ['settings-store', STORE_COLOR_SETTINGS_KEY] as const;
const storeColorMutationQueues = new WeakMap<object, Promise<void>>();

function enqueueStoreColorMutation(owner: object, task: () => Promise<unknown>) {
    const queue = storeColorMutationQueues.get(owner) ?? Promise.resolve();
    const next = queue.then(task, task).then(
        () => undefined,
        () => undefined,
    );
    storeColorMutationQueues.set(owner, next);
}

function normalizeStoreColors(value: unknown): StoreColorMap {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return {};
    }
    return Object.fromEntries(
        Object.entries(value).filter((entry): entry is [string, StoreColor] =>
            storeColorValues.includes(entry[1] as StoreColor),
        ),
    );
}

export function useStoreColors() {
    const queryClient = useQueryClient();
    const { hasGlobalPermissions } = usePermissions();
    const query = useQuery({
        queryKey,
        queryFn: () => api.query(getSettingsStoreValueDocument, { key: STORE_COLOR_SETTINGS_KEY }),
    });
    const colors = normalizeStoreColors(query.data?.getSettingsStoreValue);
    const getCachedColors = () =>
        normalizeStoreColors(
            queryClient.getQueryData<{ getSettingsStoreValue?: unknown }>(queryKey)?.getSettingsStoreValue,
        );

    const mutation = useMutation({
        scope: { id: STORE_COLOR_SETTINGS_KEY },
        mutationFn: async ({ storeId, color }: { storeId: string; color: StoreColor }) => {
            const nextColors = { ...getCachedColors(), [storeId]: color };
            const result = await api.mutate(setSettingsStoreValueDocument, {
                input: { key: STORE_COLOR_SETTINGS_KEY, value: nextColors },
            });
            if (result.setSettingsStoreValue.error) {
                throw new Error(result.setSettingsStoreValue.error);
            }
            return result;
        },
        onMutate: async ({ storeId, color }) => {
            await queryClient.cancelQueries({ queryKey });
            const previous = queryClient.getQueryData(queryKey);
            const nextColors = { ...getCachedColors(), [storeId]: color };
            queryClient.setQueryData(queryKey, { getSettingsStoreValue: nextColors });
            return { previous };
        },
        onError: (error, _update, context) => {
            queryClient.setQueryData(queryKey, context?.previous);
            toast.error('Failed to update Store color', {
                description: error instanceof Error ? error.message : 'Unknown error',
            });
        },
        onSettled: () => queryClient.invalidateQueries({ queryKey }),
    });

    const setColor = (storeId: string, color: StoreColor) => {
        enqueueStoreColorMutation(queryClient, () => mutation.mutateAsync({ storeId, color }));
    };

    return {
        colors,
        getColor: (storeId: string): StoreColor => colors[storeId] ?? 'neutral',
        setColor,
        // The colours are a global settings store value, which only a global role assignment may write
        canEdit: !query.isError && hasGlobalPermissions(['UpdateStore']),
        isAvailable: !query.isError,
        isLoading: query.isLoading,
        isSaving: mutation.isPending,
    };
}
