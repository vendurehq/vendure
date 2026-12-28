/** Replaces the text from `start` to `end`. An insertion has the same start and end. */
export interface TextEdit {
    start: number;
    end: number;
    text: string;
}

export function applyEdits(text: string, edits: TextEdit[]): string {
    let out = text;
    for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
        out = out.slice(0, edit.start) + edit.text + out.slice(edit.end);
    }
    return out;
}

/** Maps a position in the original text to the text after the edits. */
export function shiftPosition(position: number, edits: TextEdit[]): number {
    let shifted = position;
    for (const edit of edits) {
        // An insertion at the position, such as a class decorator, goes after it: the flag stays above it
        const isInsertionAt = edit.start === edit.end && edit.end === position;
        if (edit.end <= position && !isInsertionAt) {
            shifted += edit.text.length - (edit.end - edit.start);
        }
    }
    return shifted;
}
