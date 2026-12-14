import { useEffect } from 'react';
import { useController, useForm } from 'react-hook-form';
import { STORY_ARGS_UPDATED, UPDATE_STORY_ARGS } from 'storybook/internal/core-events';
import { addons } from 'storybook/preview-api';

/**
 * Gives a playground a form field that stays in sync with the `value` arg in Controls.
 *
 * Storybook stores an edit at once but renders it later, so fast edits can render with an older
 * value. The field therefore keeps its own value, and follows the event that reports the stored args.
 */
export function usePlaygroundValue(storyId: string, args: { value?: unknown }) {
    const { control } = useForm({ defaultValues: { playground: args.value } });
    const { field } = useController({ control, name: 'playground' });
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

    return {
        ...field,
        onChange: (value: unknown) => {
            setValue(value);
            addons.getChannel().emit(UPDATE_STORY_ARGS, { storyId, updatedArgs: { value } });
        },
    };
}
