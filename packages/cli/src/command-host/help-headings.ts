import pc from 'picocolors';

/**
 * The help heading commands from `packageName` are listed under.
 *
 * The package name is used unchanged rather than a prettier display name, so
 * the heading names the exact thing to install, enable or remove.
 */
export function pluginCommandsHeading(packageName: string): string {
    return `Commands from ${packageName}:`;
}

/**
 * Splits a heading built above back into its parts. Kept beside the builder
 * because it has to match what it produces: Commander's `styleTitle` hands
 * back the finished string and nothing else.
 */
const PLUGIN_HEADING = /^(Commands from )(.+)(:)$/;

/**
 * Styles one help section heading. Every heading is bold, and a plugin
 * heading's package name is cyan as well.
 *
 * Colour is decoration only: the heading names the package in words, so a
 * monochrome terminal loses nothing. Commander strips the escape codes when it
 * detects no colour support. A pipe or a file counts as no support unless
 * FORCE_COLOR is set. NO_COLOR counts as no support whatever the output is.
 */
export function styleHelpTitle(title: string, colors: HeadingColors = pc): string {
    const match = PLUGIN_HEADING.exec(title);
    if (!match) {
        return colors.bold(title);
    }
    const [, label, packageName, colon] = match;
    // Nested, not concatenated: styling the parts separately closes the bold
    // run before the cyan one opens, leaving the package name at normal weight.
    return colors.bold(label + colors.cyan(packageName) + colon);
}

/**
 * Defaults to picocolors, which emits nothing unless it detects colour
 * support, so a test passes `createColors(true)` to see the escape codes.
 */
export type HeadingColors = Pick<typeof pc, 'bold' | 'cyan'>;
