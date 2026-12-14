import { isUniqueConstraintViolationError } from '../../../service/helpers/utils/db-errors';

/**
 * Creates an entity which has a unique code. If another import created one with the same code
 * between the lookup and this create, the unique constraint fails, and the other import's entity
 * is returned instead.
 *
 * @internal
 */
export async function createOrFindConcurrent<T>(
    create: () => Promise<T>,
    findExisting: () => Promise<T | undefined>,
): Promise<T> {
    try {
        return await create();
    } catch (e) {
        if (!isUniqueConstraintViolationError(e)) {
            throw e;
        }
        const existing = await findExisting();
        if (!existing) {
            throw e;
        }
        return existing;
    }
}
