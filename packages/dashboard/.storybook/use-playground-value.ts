import { useEffect } from 'react';
import { useController, useForm } from 'react-hook-form';
// `storybook/preview-api` does not export these event names. Check this path when you update Storybook.
import { STORY_ARGS_UPDATED, UPDATE_STORY_ARGS } from 'storybook/internal/core-events';
import { addons } from 'storybook/preview-api';

/**
 * Gives an example a form field that starts with the `value` arg and follows Controls and Reset.
 * Edits stay in the field, so one story can hold several independent fields.
 *
 * Storybook stores an edit at once but renders it later, so fast edits can render with an older
 * value. The field therefore keeps its own value, and follows the event that reports the stored args.
 * Storybook reads the stored args when it sends that event, so the event never holds an older edit.
 */
export function useExampleValue(storyId: string, args: { value?: unknown }) {
    const { control } = useForm({ defaultValues: { example: args.value } });
    const { field } = useController({ control, name: 'example' });
    const { onChange: setValue } = field;
    useEffect(() => {
        const channel = addons.getChannel();
        const onArgsUpdated = (updated: { storyId: string; args: { value?: unknown } }) => {
            if (updated.storyId === storyId) {
                // The form would replace `undefined` with the initial value
                setValue(updated.args.value ?? null);
            }
        };
        channel.on(STORY_ARGS_UPDATED, onArgsUpdated);
        return () => channel.off(STORY_ARGS_UPDATED, onArgsUpdated);
    }, [storyId, setValue]);
    return field;
}

/** Like `useExampleValue`, and also sends each edit to the `value` arg in Controls. */
export function usePlaygroundValue(storyId: string, args: { value?: unknown }) {
    const field = useExampleValue(storyId, args);
    return {
        ...field,
        onChange: (value: unknown) => {
            field.onChange(value);
            addons.getChannel().emit(UPDATE_STORY_ARGS, { storyId, updatedArgs: { value } });
        },
    };
}
