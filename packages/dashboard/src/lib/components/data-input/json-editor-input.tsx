import { JsonViewer } from '@/vdb/components/data-display/json-viewer.js';
import { Button } from '@/vdb/components/ui/button.js';
import { Textarea } from '@/vdb/components/ui/textarea.js';
import { DashboardFormComponentProps } from '@/vdb/framework/form-engine/form-engine-types.js';
import { isFieldDisabled } from '@/vdb/framework/form-engine/utils.js';
import { Trans } from '@lingui/react/macro';
import { useMemo, useState } from 'react';

function parseJson(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return undefined;
    }
}

function isLossless(text: string, parsed: unknown): boolean {
    const compact = text.replace(/("(?:\\.|[^"\\])*")|\s+/g, (_, string?: string) =>
        string ? JSON.stringify(JSON.parse(string)) : '',
    );
    return compact === JSON.stringify(parsed);
}

function getIndent(text: string): string | undefined {
    return /^\s*[[{]\r?\n([ \t]+)/.exec(text)?.[1];
}

export function JsonEditorInput(props: Readonly<DashboardFormComponentProps>) {
    const readOnly = isFieldDisabled(props.disabled, props.fieldDef);
    const [isTyping, setIsTyping] = useState(false);
    const text: string = props.value ?? '';
    const parsed = useMemo(() => parseJson(text), [text]);
    const canUseEditor = useMemo(
        () => typeof parsed === 'object' && parsed !== null && isLossless(text, parsed),
        [text, parsed],
    );

    if (!isTyping && canUseEditor) {
        return (
            <div>
                <JsonViewer
                    data={parsed as object}
                    viewOnly={readOnly}
                    onUpdate={({ newData }) => {
                        props.onChange(JSON.stringify(newData, null, getIndent(text)));
                        props.onBlur();
                    }}
                />
                {!readOnly && (
                    <Button
                        ref={props.ref}
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => setIsTyping(true)}
                    >
                        <Trans>Edit JSON value</Trans>
                    </Button>
                )}
            </div>
        );
    }

    return (
        <Textarea
            ref={props.ref}
            autoFocus={isTyping}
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
