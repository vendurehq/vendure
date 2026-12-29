import { getUserFacingErrorMessage } from './api-error.js';

/** The server answered that it did not save the views. The message is the reason it gave. */
export class SavedViewError extends Error {}

/** Why saved views could not be changed. Undefined for an error the user cannot act on. */
export function getSavedViewErrorMessage(error: unknown) {
    return error instanceof SavedViewError ? error.message : getUserFacingErrorMessage(error);
}
