import { DashboardFormComponentProps } from '@/vdb/framework/form-engine/form-engine-types.js';
import { isFieldDisabled } from '@/vdb/framework/form-engine/utils.js';
import { AriaAttributes, useMemo } from 'react';

import { RichTextEditor } from '../shared/rich-text-editor/rich-text-editor.js';

/**
 * @description
 * A component for displaying a rich text editor. Internally uses ProseMirror (rich text editor) under the hood.
 *
 * @docsCategory form-components
 * @docsPage RichTextInput
 */
export function RichTextInput({
    id,
    value,
    onChange,
    fieldDef,
    disabled,
    placeholder,
    'aria-labelledby': ariaLabelledBy,
    'aria-describedby': ariaDescribedBy,
    'aria-invalid': ariaInvalid,
}: Readonly<
    DashboardFormComponentProps & { id?: string; placeholder?: string } & Pick<
            AriaAttributes,
            'aria-labelledby' | 'aria-describedby' | 'aria-invalid'
        >
>) {
    const readOnly = isFieldDisabled(disabled, fieldDef);
    // Left undefined, the editor takes the state of the enclosing Field
    const invalid = ariaInvalid == null ? undefined : !!ariaInvalid && ariaInvalid !== 'false';
    const strippedPlaceholder = useMemo(
        () =>
            placeholder
                ? new DOMParser().parseFromString(placeholder, 'text/html').body.textContent?.trim() ||
                  undefined
                : undefined,
        [placeholder],
    );

    return (
        <RichTextEditor
            id={id}
            value={value}
            onChange={onChange}
            disabled={readOnly}
            invalid={invalid}
            placeholder={strippedPlaceholder}
            aria-labelledby={ariaLabelledBy}
            aria-describedby={ariaDescribedBy}
        />
    );
}

RichTextInput.metadata = {
    isFullWidth: true,
};
