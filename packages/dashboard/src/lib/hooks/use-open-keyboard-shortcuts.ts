import { KeyboardShortcutsContext } from '@/vdb/providers/keyboard-shortcuts-context.js';
import * as React from 'react';

/** Returns a function that opens the shortcut help, or `null` outside the app layout. */
export function useOpenKeyboardShortcuts() {
    return React.useContext(KeyboardShortcutsContext);
}
