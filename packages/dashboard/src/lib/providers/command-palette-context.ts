import * as React from 'react';

// This is split into a separate file from `command-palette.tsx` because having them in the same
// file causes module identity issues with dynamic imports in dashboard extensions.
// See: https://github.com/vitejs/vite/issues/3301
export const CommandPaletteContext = React.createContext<(() => void) | null>(null);
