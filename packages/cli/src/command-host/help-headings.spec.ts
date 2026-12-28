import { createColors } from 'picocolors';
import { describe, expect, it } from 'vitest';

import { pluginCommandsHeading, styleHelpTitle } from './help-headings.js';

describe('styleHelpTitle()', () => {
    const BOLD_ON = '\u001b[1m';
    const BOLD_OFF = '\u001b[22m';
    const CYAN_ON = '\u001b[36m';
    // picocolors emits nothing when stdout is not a terminal, which it is not
    // under vitest, so colour has to be forced on to see the escape codes.
    const colors = createColors(true);
    const style = (title: string) => styleHelpTitle(title, colors);

    it("bolds the CLI's own headings", () => {
        expect(style('Commands:')).toBe(`${BOLD_ON}Commands:${BOLD_OFF}`);
        expect(style('Options:')).toBe(`${BOLD_ON}Options:${BOLD_OFF}`);
    });

    // styleHelpTitle parses the string pluginCommandsHeading builds, so a
    // change to either has to keep the other working.
    it('tints the package name inside the heading pluginCommandsHeading builds', () => {
        const styled = style(pluginCommandsHeading('@vendure/cloud'));

        expect(styled).toContain(`${CYAN_ON}@vendure/cloud`);
        // The label and the colon are outside the cyan run, so only the
        // package name is coloured.
        expect(styled).not.toContain(`${CYAN_ON}Commands from`);
    });

    it('keeps one weight across the whole plugin heading', () => {
        const styled = style(pluginCommandsHeading('@vendure/cloud'));

        expect(styled.startsWith(BOLD_ON)).toBe(true);
        expect(styled.endsWith(BOLD_OFF)).toBe(true);
        // One bold span, not one per fragment: a `bold off` in the middle
        // leaves the rest of the heading at normal weight.
        expect(styled.split(BOLD_OFF)).toHaveLength(2);
        expect(styled.split(BOLD_ON)).toHaveLength(2);
    });

    it('leaves a heading it does not recognise merely bold', () => {
        expect(style('Global Options:')).toBe(`${BOLD_ON}Global Options:${BOLD_OFF}`);
        expect(style('Arguments:')).toBe(`${BOLD_ON}Arguments:${BOLD_OFF}`);
    });
});
