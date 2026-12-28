const DIALOG = '[role="dialog"], [role="alertdialog"], dialog[open]';

/**
 * Popups with the dialog role that leave the page usable, and dialogs that are closed or about to be
 * gone. The dialogs of `@vendure-io/ui` set no `aria-modal`, so the popover is known by its slot.
 */
const NOT_MODAL = '[data-slot="popover-content"], [aria-modal="false"], [data-closed], [hidden]';

/** Whether a modal dialog, a sheet or the command palette is open. It has the keys then, not the page. */
export function isModalOpen() {
    return [...document.querySelectorAll(DIALOG)].some(dialog => !dialog.matches(NOT_MODAL));
}

/** Whether the element is in a layer above the page, such as a dialog, a popover or a menu. */
export function isInLayer(element: EventTarget | null) {
    return (
        element instanceof Element &&
        element.closest(`${DIALOG}, [role="menu"], [role="listbox"], [data-slot="popover-content"]`) !== null
    );
}

/** Whether the keys go to the page. A shortcut of one character works only then. */
export function hasPageKeyboard() {
    return !isInLayer(document.activeElement) && !isModalOpen();
}
