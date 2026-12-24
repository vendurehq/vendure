import { JsonViewer } from '@/vdb/components/data-display/json-viewer.js';
import { Textarea } from '@/vdb/components/ui/textarea.js';
import { DashboardFormComponentProps } from '@/vdb/framework/form-engine/form-engine-types.js';
import { isFieldDisabled } from '@/vdb/framework/form-engine/utils.js';
import { useMemo, useState } from 'react';

function parseJson(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}

export function JsonEditorInput(props: Readonly<DashboardFormComponentProps>) {
    const readOnly = isFieldDisabled(props.disabled, props.fieldDef);
    const [isTyping, setIsTyping] = useState(false);
    const text: string = props.value ?? '';
    const parsed = useMemo(() => parseJson(text), [text]);

    if (!isTyping && typeof parsed === 'object' && parsed !== null) {
        return (
            <JsonViewer
                data={parsed}
                viewOnly={readOnly}
                onUpdate={({ newData }) => {
                    props.onChange(JSON.stringify(newData));
                    props.onBlur();
                }}
            />
        );
    }

    return (
        <Textarea
            ref={props.ref}
            onFocus={() => setIsTyping(true)}
            onBlur={() => {
                setIsTyping(false);
                props.onBlur();
            }}
            value={text}
            onChange={e => props.onChange(e.target.value)}
            disabled={readOnly}
            aria-invalid={text !== '' && parsed === undefined}
        />
    );
}

JsonEditorInput.metadata = {
    isFullWidth: true,
};
