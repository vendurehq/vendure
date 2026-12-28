# Variant table baseline

This baseline measures the table of the "Manage variants" page (`/products/<id>/variants`). The page draws each variant of a product at once, with one select for each option group. The variant table of the product page is not part of it: the server sends that table in pages of 50 rows at most.

The results for rendering and for editing are separate. The numbers depend on the machine. Compare only runs from the same machine.

## Run it

`variant-table-baseline.spec.ts` runs only on request. It is a measurement, not a gate: a failed sample is written to the output and the run goes on. Run it alone. Ten samples take about 45 minutes.

```bash
cd packages/dashboard
CI=true VARIANT_TABLE_SAMPLES=10 VARIANT_TABLE_OUTPUT=/path/outside/the/repository \
    VARIANT_TABLE_REVISION="$(git rev-parse HEAD)" \
    bunx playwright test --config e2e/playwright.config.ts variant-table-baseline \
    --project=layout-stability --workers=1 --retries=0 --reporter=list
```

The output folder then contains `summary.md` (the measured rendering, and p50 / p95 of each number), `samples.json` and `environment.json`. Do not commit them.

## Protocol

- **Fixture.** Products with 100, 500 and 1000 variants: 10 colours, 10 sizes, and 1, 5 or 10 lengths. The names differ in length. One more colour has no variant, so an edit can use it.
- **Conditions.** Each fixture runs on the full CPU. The fixtures with 100 and 500 variants also run with the CPU four times slower (Chrome DevTools throttling). One sample of each condition runs in turn, each in a new browser context.
- **Open** (`openMs`). From the click on "Manage variants" to the frame that has the first row. The page was open before, so its data is in the cache.
- **Scroll** (`scrollFrame…`, `blankFrames`, `widthChanges`). A script scrolls the page 400 px in each frame. `blankFrames` counts frames with no row at a checked place in the table. `widthChanges` counts the changes of the width of the first column.
- **Keyboard** (`tabP50Ms`, `focusErrors`). 30 Tab presses from the middle of the table. Then the page scrolls to the top, and one more Tab must continue from the focused row.
- **Edit** (`editShownMs`, `editSavedMs`). From the click on an option to the frame with the new option and its spinner, and to the frame with the check mark.

## Trial of 2026-12-27

The trial compared three ways to draw the rows in one build:

- **Current**: the page as it is.
- **Memo**: each row is a memoized component.
- **Virtual**: memoized rows with TanStack Virtual 3.13.18. It draws the rows on the screen, 8 more on each side, and the row that has the focus with its two neighbours. Spacer rows hold the place of the others.

Memo and Virtual were a prototype that is not in the repository. **Only the Current columns can be measured again from this repository.** The Memo and Virtual columns are a record of this trial. The spec measures the rows of the revision that it runs on, and writes `"rendering": "current"` to `environment.json` and `summary.md`.

| | |
| --- | --- |
| Revision | `a817c625c1`, with the fix of the option rollback and the prototype |
| Browser | Chromium 145.0.7632.6, headless, 1280 × 720, reduced motion |
| Machine | Linux, 16 CPUs, shared with other test runs |
| Load average | 0.77 to 9.16, median 1.77 |
| Samples | 10 for each condition, 150 in total |
| Failed samples | 0 |

Each cell shows the median and the slowest of the 10 samples.

### Rendering: first render

| Variants, CPU | Current ms | Memo ms | Virtual ms | Rows, Current and Memo | Rows, Virtual | Elements, Current and Memo | Elements, Virtual |
| --- | --: | --: | --: | --: | --: | --: | --: |
| 100, ×1 | 323 / 372 | 331 / 578 | 108 / 130 | 100 | 11 | 3210 | 364 |
| 100, ×4 | 1270 / 1371 | 1335 / 1516 | 436 / 667 | 100 | 11 | 3210 | 364 |
| 500, ×1 | 1624 / 2423 | 1604 / 1953 | 99 / 106 | 500 | 11 | 16010 | 364 |
| 500, ×4 | 6451 / 8163 | 6451 / 7023 | 420 / 455 | 500 | 11 | 16010 | 364 |
| 1000, ×1 | 3977 / 4125 | 3965 / 4105 | 101 / 116 | 1000 | 10 | 32010 | 332 |

The time of the current page grows with the number of variants. Memoized rows do not change it.

### Rendering: scroll

The 95th percentile of the frame times of a sample. No condition had a blank frame.

| Variants, CPU | Current ms | Memo ms | Virtual ms | Width changes, Virtual |
| --- | --: | --: | --: | --: |
| 100, ×1 | 17 / 17 | 17 / 17 | 33 / 50 | 0 |
| 100, ×4 | 33 / 33 | 33 / 33 | 133 / 200 | 0 |
| 500, ×1 | 33 / 67 | 33 / 33 | 50 / 50 | 6 |
| 500, ×4 | 117 / 167 | 117 / 150 | 183 / 200 | 6 |
| 1000, ×1 | 67 / 67 | 67 / 67 | 50 / 50 | 6 |

Virtual rows are slower to scroll up to 500 variants, because each frame draws new rows. The first column also changes its width (by 3 px, 490 px to 487 px, in a check with 500 variants), because the browser sizes the columns from the rows that exist. The width of the current table does not change.

### Rendering: keyboard, focus and selection

| Variants, CPU | One Tab, Current ms | One Tab, Memo ms | One Tab, Virtual ms | Focus errors |
| --- | --: | --: | --: | --: |
| 100, ×1 | 13 / 14 | 12 / 17 | 13 / 16 | 0 |
| 100, ×4 | 31 / 39 | 29 / 38 | 23 / 25 | 0 |
| 500, ×1 | 28 / 48 | 28 / 30 | 12 / 14 | 0 |
| 500, ×4 | 117 / 121 | 116 / 131 | 24 / 27 | 0 |
| 1000, ×1 | 61 / 63 | 58 / 62 | 12 / 14 | 0 |

These checks ran once with 500 variants:

| Check | Current | Virtual |
| --- | --- | --- |
| The focus stays on a control after a scroll away | Yes | Yes |
| Shift+Tab goes to the row before | Yes | Yes |
| Row count for assistive technology | 500 rows in the page | `aria-rowcount` 501 with the header, and `aria-rowindex` on each row |
| The browser finds the SKU of the last row | Yes | **No** |
| Selected text of the whole table has the last row | Yes | **No** |

The table has no row selection. The selected options are in the state of the page, so they stay when a row leaves the page.

### Editing

| Variants, CPU | Shown, Current ms | Shown, Memo ms | Shown, Virtual ms | Saved, Current ms | Saved, Memo ms | Saved, Virtual ms |
| --- | --: | --: | --: | --: | --: | --: |
| 100, ×1 | 275 / 362 | 168 / 259 | 63 / 69 | 394 / 507 | 223 / 335 | 85 / 97 |
| 100, ×4 | 1029 / 1153 | 703 / 1084 | 273 / 305 | 1574 / 1797 | 900 / 1194 | 357 / 411 |
| 500, ×1 | 1372 / 1464 | 822 / 1160 | 63 / 67 | 2177 / 2346 | 908 / 1469 | 83 / 97 |
| 500, ×4 | 5565 / 7795 | 3364 / 3533 | 260 / 273 | 8971 / 11116 | 3632 / 4614 | 352 / 364 |
| 1000, ×1 | 3287 / 3368 | 1690 / 1724 | 63 / 72 | 5434 / 5746 | 1788 / 2269 | 82 / 96 |

The page shows a new option before the server answers, but it draws all rows again first. Memoized rows save about a third to a half of that time.

The behavior of an edit does not depend on how the rows are drawn. `tests/catalog/products.spec.ts` ("while the server answers late or refuses") checks it in CI:

- A late answer: the new option and a spinner show at once, the focus stays, and the check mark comes with the answer.
- A refused change: the select goes back to the option that the server has, and the user can try again.
- Two changes of one select: the select shows what the server saved when it accepts the first change and refuses the second, in both orders of the answers. An answer that comes late does not replace the options of a newer save, also when the two changes are in different option groups.
- The save sends only the id and the options of the variant. Stock, prices and payments are not part of it, and this work did not change how they are saved.

In the check with 500 variants, a refused edit also went back correctly in the virtual table while its row was not in the page.

## Decision

The page keeps the current rows. In the trial, virtual rows made a large table much faster to open and to edit. But they need a new runtime dependency, and the browser can then not find or copy the rows that are not on the screen. A later change can use them for this page. It then needs fixed column widths. Nothing here gives a reason to change the shared `DataTable`.

## Limits

- The numbers do not include the request. Only the saved time includes the answer of a server on the same machine.
- The scroll is a script on the main thread. A wheel or touch scroll can show blank places that this test does not see.
- No screen reader was used. The row count was read from the attributes.
- All rows have the same height, because the cells of this table do not wrap. The prototype measured each row, but no taller row was tested.
- On SQL.js, the server refuses to delete a product with 1000 variants ("Expression tree is too large"). The spec thus does not delete its data. The database is a copy in memory.
