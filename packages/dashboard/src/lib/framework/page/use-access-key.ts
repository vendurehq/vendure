import { useAuth } from '@/vdb/hooks/use-auth.js';

/**
 * A number for the role assignments of the session. They can be too large for a query key. The query
 * cache keeps the same object while they do not change, and loads a new one after a sign-out.
 */
const assignmentIds = new WeakMap<object, number>();
let lastAssignmentId = 0;

function getAssignmentId(scopes: object | undefined): number {
    if (!scopes) {
        return 0;
    }
    const id = assignmentIds.get(scopes) ?? ++lastAssignmentId;
    assignmentIds.set(scopes, id);
    return id;
}

/**
 * Names the administrator and what they may read. It changes with the administrator, with their role
 * assignments, and when the same administrator signs in again after a sign-out.
 */
export function useAccessKey(): string {
    const { user, scopes } = useAuth();
    return `${user?.id ?? ''}:${getAssignmentId(scopes)}`;
}
