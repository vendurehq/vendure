import * as React from 'react';

// Split from `keyboard-shortcuts.tsx` for the same reason as `command-palette-context.ts`.
export const KeyboardShortcutsContext = React.createContext<(() => void) | null>(null);
