import type { CreateExtension } from '../create-extension.js';

/**
 * The implementation that is compiled into create, or `undefined` for none. To build create with
 * one, replace this file, and `prepare-extension.cjs` if files must be copied in first.
 */
export const extension: CreateExtension | undefined = undefined;
