/**
 * @description
 * The most values to bind into one `IN (...)` list. Larger lists are split with `chunk()` so a
 * single statement stays under the parameter limit of every supported driver.
 */
export const IN_LIST_CHUNK_SIZE = 500;
