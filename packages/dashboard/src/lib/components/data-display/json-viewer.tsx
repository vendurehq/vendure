import { useResolvedTheme } from '@/vdb/hooks/use-theme.js';
import { plural } from '@lingui/core/macro';
import { useLingui } from '@lingui/react/macro';
import { JsonEditor, type JsonEditorProps, githubDarkTheme, githubLightTheme } from 'json-edit-react';
import { useMemo } from 'react';

const FONT_OVERRIDE = { fontFamily: 'var(--font-mono)', backgroundColor: 'transparent' };

export function JsonViewer(props: Readonly<JsonEditorProps>) {
    const { t } = useLingui();
    const resolvedTheme = useResolvedTheme();
    const itemCount = ({ size }: { size: number | null }) =>
        t({ context: 'json', message: `${plural(size ?? 0, { one: '# item', other: '# items' })}` });
    const theme = useMemo(() => {
        const baseTheme = resolvedTheme === 'dark' ? githubDarkTheme : githubLightTheme;
        // json-edit-react's container style can be a string (shorthand for backgroundColor)
        // or an object — normalize to object before merging
        const baseContainer =
            typeof baseTheme.styles.container === 'string'
                ? { backgroundColor: baseTheme.styles.container }
                : baseTheme.styles.container;
        return {
            ...baseTheme,
            styles: {
                ...baseTheme.styles,
                container: { ...baseContainer, ...FONT_OVERRIDE },
            },
        };
    }, [resolvedTheme]);
    return (
        <div dir="ltr">
            <JsonEditor
                customText={{ ITEM_SINGLE: itemCount, ITEMS_MULTIPLE: itemCount }}
                translations={{
                    KEY_NEW: t`Enter new key`,
                    KEY_SELECT: t`Select key`,
                    NO_KEY_OPTIONS: t`No key options`,
                    ERROR_KEY_EXISTS: t`Key already exists`,
                    ERROR_INVALID_JSON: t`Invalid JSON`,
                    ERROR_UPDATE: t`Update unsuccessful`,
                    ERROR_DELETE: t`Delete unsuccessful`,
                    ERROR_ADD: t`Adding node unsuccessful`,
                    DEFAULT_STRING: t`New data!`,
                    SHOW_LESS: t`(Show less)`,
                    EMPTY_STRING: t`<empty string>`,
                    TOOLTIP_COPY: t`Copy to clipboard`,
                    TOOLTIP_EDIT: t`Edit`,
                    TOOLTIP_DELETE: t`Delete`,
                    TOOLTIP_ADD: t`Add`,
                }}
                {...props}
                theme={theme}
            />
        </div>
    );
}
