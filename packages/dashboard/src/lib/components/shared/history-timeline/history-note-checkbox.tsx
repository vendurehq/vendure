import { Checkbox } from '@/vdb/components/ui/checkbox.js';
import { Field, FieldLabel } from '@/vdb/components/ui/field.js';
import { Trans } from '@lingui/react/macro';

interface HistoryNoteCheckboxProps {
    value: boolean;
    onChange: (value: boolean) => void;
}

export function HistoryNoteCheckbox({ value, onChange }: Readonly<HistoryNoteCheckboxProps>) {
    return (
        <Field orientation="horizontal" className="w-auto">
            <Checkbox
                id="note-private"
                checked={value}
                onCheckedChange={checked => onChange(checked as boolean)}
            />
            <FieldLabel htmlFor="note-private" className="flex-none">
                <Trans>Note is private</Trans>
            </FieldLabel>
            <span className={value ? 'text-muted-foreground text-xs' : 'text-success-text text-xs'}>
                {value ? <Trans>Visible to admins only</Trans> : <Trans>Visible to customer</Trans>}
            </span>
        </Field>
    );
}
