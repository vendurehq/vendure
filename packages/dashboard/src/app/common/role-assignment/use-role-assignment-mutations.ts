import { api } from '@/vdb/graphql/api.js';
import { useLingui } from '@lingui/react/macro';
import { useMutation } from '@tanstack/react-query';
import { toast } from 'sonner';

import {
    assignRolesToUserDocument,
    removeRolesFromUserDocument,
} from '../../routes/_authenticated/_administrators/administrators.graphql.js';

import { RoleAssignmentValue } from './role-assignment-scopes.js';

/**
 * Assigns and removes the Roles of an existing User, one mutation per change, then calls
 * `onChange` to refetch the User's assignments.
 */
export function useRoleAssignmentMutations(userId: string | undefined, onChange: () => void) {
    const { t } = useLingui();
    const assign = useMutation({
        mutationFn: api.mutate(assignRolesToUserDocument),
        onSuccess: () => {
            toast.success(t`Role assigned`);
            onChange();
        },
        onError: err => {
            toast.error(t`Failed to assign role`, {
                description: err instanceof Error ? err.message : undefined,
            });
        },
    });
    const remove = useMutation({
        mutationFn: api.mutate(removeRolesFromUserDocument),
        onSuccess: () => {
            toast.success(t`Role removed`);
            onChange();
        },
        onError: err => {
            toast.error(t`Failed to remove role`, {
                description: err instanceof Error ? err.message : undefined,
            });
        },
    });
    return {
        assign: (assignments: RoleAssignmentValue[]) =>
            userId && assign.mutateAsync({ input: { userId, assignments } }),
        remove: (assignments: RoleAssignmentValue[]) =>
            userId && remove.mutate({ input: { userId, assignments } }),
        isPending: assign.isPending || remove.isPending,
    };
}
