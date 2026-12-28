import { FieldInfo } from '@/vdb/framework/document-introspection/get-document-structure.js';

/** Whether the default cell of the field is a date, which has its time on a second line. */
export function isDateField(fieldInfo: FieldInfo): boolean {
    return fieldInfo.type === 'DateTime' && !fieldInfo.list;
}
