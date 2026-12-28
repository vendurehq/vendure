import { NavMenuItem } from '@/vdb/framework/nav-menu/nav-menu-extensions.js';
import { useHotkey, useHotkeys, type HotkeyChord } from '@tanstack/react-hotkeys';
import * as React from 'react';

import { isEditableTarget } from './navigation-shortcuts.js';
import { hasPageKeyboard, isInLayer } from './shortcut-layers.js';

interface NavigationChordOptions {
    /** The pages by letter. */
    shortcuts: ReadonlyMap<string, NavMenuItem>;
    onStart: () => void;
    /** Runs when the user releases `G`, picks a page or cancels. */
    onEnd: () => void;
    onSelect: (item: NavMenuItem) => void;
}

/**
 * Opens a page when the user holds `G` and presses its letter. It is not a sequence: a letter
 * after `G` is released does nothing, so normal typing outside a field cannot open a page.
 * Returns whether `G` is held.
 */
export function useNavigationChord({ shortcuts, onStart, onEnd, onSelect }: NavigationChordOptions) {
    const [isHeld, setIsHeld] = React.useState(false);
    // The physical key that started the chord. On a layout without a G, its keyup names another letter.
    // A ref, so that a letter right after G finds it before the next render.
    const heldCodeRef = React.useRef<string | null>(null);

    const end = React.useCallback(() => {
        if (heldCodeRef.current === null) {
            return;
        }
        heldCodeRef.current = null;
        setIsHeld(false);
        onEnd();
    }, [onEnd]);

    useHotkey(
        'G',
        event => {
            // G can still be down after the chord ended.
            if (event.repeat || heldCodeRef.current !== null) {
                return;
            }
            heldCodeRef.current = event.code;
            setIsHeld(true);
            onStart();
        },
        { enabled: () => shortcuts.size > 0 && hasPageKeyboard(), ignoreDefaultPrevented: true },
    );

    useHotkeys(
        [...shortcuts].map(([letter, item]) => ({
            hotkey: letter.toUpperCase() as HotkeyChord,
            callback: () => {
                end();
                onSelect(item);
            },
        })),
        { enabled: () => heldCodeRef.current !== null && hasPageKeyboard(), ignoreDefaultPrevented: true },
    );

    React.useLayoutEffect(() => {
        if (!isHeld) {
            return;
        }
        if (shortcuts.size === 0) {
            end();
            return;
        }
        const onKeyUp = (event: KeyboardEvent) => {
            if (event.code === heldCodeRef.current) {
                end();
            }
        };
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                end();
            } else if (event.metaKey || event.ctrlKey || event.altKey) {
                // Another shortcut. macOS also sends no keyup for G while ⌘ is down.
                end();
            }
        };
        const onFocusIn = (event: FocusEvent) => {
            if (isEditableTarget(event.target) || isInLayer(event.target)) {
                end();
            }
        };
        window.addEventListener('keyup', onKeyUp);
        window.addEventListener('keydown', onKeyDown);
        window.addEventListener('blur', end);
        document.addEventListener('visibilitychange', end);
        document.addEventListener('focusin', onFocusIn);
        return () => {
            window.removeEventListener('keyup', onKeyUp);
            window.removeEventListener('keydown', onKeyDown);
            window.removeEventListener('blur', end);
            document.removeEventListener('visibilitychange', end);
            document.removeEventListener('focusin', onFocusIn);
        };
    }, [isHeld, end, shortcuts]);

    return isHeld;
}
