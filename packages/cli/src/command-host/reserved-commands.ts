/**
 * Commands the CLI host owns. `plugins` is how a user disables a plugin that misbehaves and `help`
 * is how they find it, so no plugin may declare or extend either. Commander adds `help` itself, so
 * the manifest merge would not otherwise see a collision.
 */
export const RESERVED_COMMAND_REASONS: Readonly<Record<string, string>> = {
    plugins: 'it is how a plugin is disabled',
    help: 'it is how a user finds their way out of a broken plugin',
};

export const RESERVED_COMMANDS = Object.keys(RESERVED_COMMAND_REASONS);
