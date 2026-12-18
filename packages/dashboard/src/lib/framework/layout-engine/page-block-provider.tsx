import { PageBlockProps } from '@/vdb/framework/layout-engine/page-layout.js';
import { createContext, useContext, useLayoutEffect } from 'react';

export type PageBlockContextValue = Pick<PageBlockProps, 'blockId' | 'column' | 'title' | 'description'> & {
    /**
     * @description
     * Tells the block that it holds a translated field, so it shows the language select. Returns
     * the function which undoes it. A {@link PageBlock} provides it.
     *
     * @since 4.0.0
     */
    registerTranslatedField?: () => () => void;
};

export const PageBlockContext = createContext<PageBlockContextValue | undefined>(undefined);

/**
 * Shows the language select on the PageBlock around the caller, while the caller is mounted and
 * `enabled` is true. Outside a PageBlock it does nothing.
 */
export function useTranslatedFieldInPageBlock(enabled = true) {
    const registerTranslatedField = useContext(PageBlockContext)?.registerTranslatedField;
    // Before paint, so the select is there on the first frame
    useLayoutEffect(
        () => (enabled ? registerTranslatedField?.() : undefined),
        [enabled, registerTranslatedField],
    );
}
