# Navigation baseline

This baseline measures two journeys in the Dashboard:

1. **Products.** Filter and sort the list, open a row of page two, go back, and open the row again.
2. **Collections.** Expand two parents, load more children, move a child to the other parent, open it, and go back to the tree. Then the server refuses a move, and the user tries it again.

Use it to compare the Dashboard before and after a change to its navigation, its queries or its loading states. The numbers depend on the machine. Compare only runs from the same machine, and do not compare them with the numbers of another app.

## Run it

`navigation.spec.ts` runs each journey once in CI. It checks what the user sees, not the timings.

```bash
cd packages/dashboard
CI=true bunx playwright test --config e2e/playwright.config.ts navigation.spec --project=layout-stability --reporter=list
```

`navigation-baseline.spec.ts` takes the timings. It runs only on request. 30 samples take about one hour. The number of samples must be a whole number from 1. Run it alone: it adds a language to the global settings, and other specs would see it.

```bash
cd packages/dashboard
CI=true NAVIGATION_SAMPLES=30 NAVIGATION_OUTPUT=/path/outside/the/repository \
    NAVIGATION_REVISION="$(git rev-parse HEAD)" \
    bunx playwright test --config e2e/playwright.config.ts navigation-baseline \
    --project=layout-stability --workers=1 --retries=0 --reporter=list
```

`NAVIGATION_REVISION` is the commit that you measure. The spec only writes it into the report. Commit your changes first, or the commit does not describe the measured code. Without it, the report has the commit of the CI run (`GITHUB_SHA`), or `unknown`.

The output folder then contains:

- `summary.md`: the table of this file.
- `samples.json`: the numbers and the behavior of each sample, and the failures.
- `environment.json`: the revision, the browser, the viewport, the fixture and the load average.
- `traces/`: each frame and each request of the median sample and of the slowest sample of each condition. They contain no session token. Do not commit them.

## Protocol

- **Fixture.** The spec creates its data and deletes it at the end: 40 products with 20 on each page, and two root Collections with 25 children each. The tree loads 20 children at a time.
- **Conditions.** Products in All Stores in English, Collections in All Stores in English, and Collections in All Stores in German. The results below have Collections in one Store in German instead: an administrator of all Stores could still work in one Store then. Each runs without a delay and with 750 ms added to each Admin API answer. One sample of each condition runs in turn, so that a busy minute does not fall on one condition only.
- **First and return.** Each sample starts in a new browser context that is signed in. A step marked `document` or `first` has no cached data for its page. A step marked `return` shows data that the same context loaded before.
- **Start.** The time stamp of the click or of the Space key that drops the row, the call of `history.back()`, or the start of the document.
- **End.** The first animation frame that has the correct path, the expected record and a control that the user can use. A list is correct when the row ids and their order are correct. A record is correct when the heading and the name field contain its name. A move also needs its message.
- **Quiet.** A step continues until no request ran for 500 ms. Requests and frames after the end thus count too.
- **Delay.** The page itself adds the delay, after it has the full answer. The refused move is also made in the page: the server never gets it.

### Columns

- **p50 ms, p95 ms**: the time from start to end, by nearest rank.
- **Rows p50 ms**: the first frame with the expected rows, before the message of a move. For `Retry of the move` it is the order that the page shows before the server answers. It has no meaning for the steps that open a record or that expect the original order.
- **Requests, Serial**: the Admin API requests, and the longest chain of requests that ran one after the other.
- **Full-page frames**: frames with the boot screen or a route skeleton in place of the page.
- **Section frames**: frames with a skeleton in a page that is drawn.
- **Busy frames**: frames in which a list waits for an answer, with or without rows.
- **Missing-row frames**: frames with fewer rows than both the first and the last frame.
- **Shell px**: the largest move of the sidebar, the top bar, the search field or the first navigation item.
- **Table px**: the largest move of the toolbar, the header or the top of the rows on one page. It is separate from the shell.

The last seven columns show the median, and the range when the samples differ.

## Results of 2026-12-26

| | |
| --- | --- |
| Revision | `bea7d3be0cd93b062d80285fac3c2f77602edb3b` |
| Browser | Chromium 145.0.7632.6, headless, 1280 × 720 |
| Machine | Linux, 16 CPUs, shared with other test runs |
| Load average | 0.58 to 8.23, median 1.29 |
| Samples | 30 for each condition, 180 in total |
| Failed samples | 0 |

The other test runs on the machine can raise the p95 values. The behavior was the same in all samples.

| Condition | Step | n | p50 ms | p95 ms | Rows p50 ms | Requests | Serial | Full-page frames | Section frames | Busy frames | Missing-row frames | Shell px | Table px |
| --- | --- | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: | --: |
| Products, All Stores, en, +0 ms | Open list (document) | 30 | 550 | 590 | 550 | 11 | 3 | 15 (13–17) | 3 (2–4) | 3 (2–4) | 0 | 0 | 0 |
| Products, All Stores, en, +0 ms | Page two (first) | 30 | 135 | 149 | 135 | 1 | 1 | 0 | 0 | 2 (1–3) | 0 | 0 | 0 |
| Products, All Stores, en, +0 ms | Product detail (first) | 30 | 159 | 177 | 15 | 5 | 2 | 0 | 3 (2–3) | 3 (2–3) | 3 (2–3) | 0 | 0 |
| Products, All Stores, en, +0 ms | Back to page two (return) | 30 | 163 | 188 | 163 | 1 | 1 | 0 | 0 | 2 (2–3) | 0 | 0 | 0 |
| Products, All Stores, en, +0 ms | Product detail (return) | 30 | 136 | 151 | 136 | 5 | 1 | 0 | 0 | 2 (2–3) | 0 | 0 | 0 |
| Collections, All Stores, en, +0 ms | Open tree (document) | 30 | 614 | 677 | 614 | 11 | 3 | 15 (14–18) | 3 (2–4) | 3 (2–4) | 0 | 0 | 0 |
| Collections, All Stores, en, +0 ms | Expand A (first) | 30 | 163 | 178 | 163 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 |
| Collections, All Stores, en, +0 ms | Expand B (first) | 30 | 388 | 422 | 388 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 |
| Collections, All Stores, en, +0 ms | Load more of A | 30 | 527 | 566 | 527 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 |
| Collections, All Stores, en, +0 ms | Expand A (return) | 30 | 304 | 333 | 304 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| Collections, All Stores, en, +0 ms | Move child from A to B | 30 | 787 | 849 | 659 | 4 | 2 | 0 | 0 | 3 (2–3) | 0 (0–1) | 0 | 0 |
| Collections, All Stores, en, +0 ms | Collection detail (first) | 30 | 146 | 169 | 16 | 3 | 2 | 0 | 3 (2–3) | 3 (2–3) | 0 | 0 | 0 |
| Collections, All Stores, en, +0 ms | Reopen tree with Back (return) | 30 | 188 | 227 | 188 | 3 | 1 | 0 | 0 | 2 (2–3) | 0 | 0 | 0 |
| Collections, All Stores, en, +0 ms | Rejected move | 30 | 308 | 359 | 281 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 |
| Collections, All Stores, en, +0 ms | Retry of the move | 30 | 809 | 897 | 197 | 3 | 2 | 0 | 0 | 3 (2–4) | 1 (1–2) | 0 | 0 |
| Collections, Store, de, +0 ms | Open tree (document) | 30 | 582 | 654 | 582 | 12 | 3 | 16 (15–19) | 3 (2–4) | 3 (2–4) | 0 | 0 | 0 |
| Collections, Store, de, +0 ms | Expand A (first) | 30 | 154 | 168 | 154 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 |
| Collections, Store, de, +0 ms | Expand B (first) | 30 | 361 | 401 | 361 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 |
| Collections, Store, de, +0 ms | Load more of A | 30 | 498 | 537 | 498 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 |
| Collections, Store, de, +0 ms | Expand A (return) | 30 | 283 | 296 | 283 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| Collections, Store, de, +0 ms | Move child from A to B | 30 | 776 | 823 | 644 | 4 | 2 | 0 | 0 | 3 (2–4) | 0 | 0 | 0 |
| Collections, Store, de, +0 ms | Collection detail (first) | 30 | 142 | 169 | 15 | 3 | 2 | 0 | 3 (2–3) | 3 (2–3) | 0 | 0 | 0 |
| Collections, Store, de, +0 ms | Reopen tree with Back (return) | 30 | 172 | 192 | 172 | 3 | 1 | 0 | 0 | 2 (2–4) | 0 | 0 | 0 |
| Collections, Store, de, +0 ms | Rejected move | 30 | 287 | 320 | 259 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 |
| Collections, Store, de, +0 ms | Retry of the move | 30 | 743 | 834 | 185 | 3 | 2 | 0 | 0 | 3 (2–3) | 1 (0–2) | 0 | 0 |
| Products, All Stores, en, +750 ms | Open list (document) | 30 | 2790 | 2819 | 2790 | 11 | 3 | 105 (104–110) | 48 (47–49) | 48 (47–49) | 0 | 0 | 0 |
| Products, All Stores, en, +750 ms | Page two (first) | 30 | 890 | 924 | 890 | 1 | 1 | 0 | 0 | 47 (46–48) | 0 | 0 | 0 |
| Products, All Stores, en, +750 ms | Product detail (first) | 30 | 930 | 945 | 15 | 5 | 2 | 37 (36–37) | 48 (48–49) | 85 (84–86) | 48 (48–49) | 0 | 0 |
| Products, All Stores, en, +750 ms | Back to page two (return) | 30 | 162 | 210 | 162 | 1 | 1 | 0 | 0 | 47 (47–48) | 0 | 0 | 0 |
| Products, All Stores, en, +750 ms | Product detail (return) | 30 | 145 | 164 | 145 | 5 | 1 | 0 | 0 | 47 (47–48) | 0 | 0 | 0 |
| Collections, All Stores, en, +750 ms | Open tree (document) | 30 | 2834 | 2901 | 2834 | 11 | 3 | 105 (104–108) | 47 (46–50) | 47 (46–50) | 0 | 0 | 0 |
| Collections, All Stores, en, +750 ms | Expand A (first) | 30 | 915 | 940 | 915 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 |
| Collections, All Stores, en, +750 ms | Expand B (first) | 30 | 1139 | 1156 | 1139 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 |
| Collections, All Stores, en, +750 ms | Load more of A | 30 | 1272 | 1315 | 1272 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 |
| Collections, All Stores, en, +750 ms | Expand A (return) | 30 | 295 | 336 | 295 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| Collections, All Stores, en, +750 ms | Move child from A to B | 30 | 2304 | 2374 | 2173 | 4 | 2 | 0 | 0 | 48 (48–49) | 0 (0–2) | 0 | 0 |
| Collections, All Stores, en, +750 ms | Collection detail (first) | 30 | 891 | 904 | 16 | 3 | 2 | 37 | 48 (47–48) | 85 (84–85) | 0 | 0 | 0 |
| Collections, All Stores, en, +750 ms | Reopen tree with Back (return) | 30 | 182 | 207 | 182 | 3 | 1 | 0 | 0 | 47 (47–48) | 0 | 0 | 0 |
| Collections, All Stores, en, +750 ms | Rejected move | 30 | 847 | 862 | 833 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 |
| Collections, All Stores, en, +750 ms | Retry of the move | 30 | 2305 | 2379 | 197 | 3 | 2 | 0 | 0 | 48 (47–49) | 1 (1–2) | 0 | 0 |
| Collections, Store, de, +750 ms | Open tree (document) | 30 | 2809 | 2889 | 2809 | 12 | 3 | 106 (105–108) | 47 (47–50) | 47 (47–50) | 0 | 0 | 0 |
| Collections, Store, de, +750 ms | Expand A (first) | 30 | 903 | 916 | 903 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 |
| Collections, Store, de, +750 ms | Expand B (first) | 30 | 1110 | 1149 | 1110 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 |
| Collections, Store, de, +750 ms | Load more of A | 30 | 1248 | 1288 | 1248 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 |
| Collections, Store, de, +750 ms | Expand A (return) | 30 | 281 | 309 | 281 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| Collections, Store, de, +750 ms | Move child from A to B | 30 | 2235 | 2303 | 2133 | 4 | 2 | 0 | 0 | 48 | 1 (0–2) | 0 | 0 |
| Collections, Store, de, +750 ms | Collection detail (first) | 30 | 889 | 903 | 15 | 3 | 2 | 37 (36–37) | 48 (47–48) | 85 (84–85) | 0 | 0 | 0 |
| Collections, Store, de, +750 ms | Reopen tree with Back (return) | 30 | 174 | 206 | 174 | 3 | 1 | 0 | 0 | 47 (47–48) | 0 | 0 | 0 |
| Collections, Store, de, +750 ms | Rejected move | 30 | 843 | 853 | 826 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 |
| Collections, Store, de, +750 ms | Retry of the move | 30 | 2255 | 2316 | 184 | 3 | 2 | 0 | 0 | 48 (47–49) | 1 (0–2) | 0 | 0 |

### Comparison with the targets

The targets for a return are provisional: no full-page frames, and a p95 of 100 ms. They are not measurements.

| Return | Full-page frames | p95 without delay | p95 with 750 ms |
| --- | --: | --: | --: |
| Back to page two of the products | 0 | 188 ms | 210 ms |
| Product detail | 0 | 151 ms | 164 ms |
| Expand parent A again | 0 | 296 to 333 ms | 309 to 336 ms |
| Back to the Collection tree | 0 | 192 to 227 ms | 206 to 207 ms |

Each return meets the first target. No return meets the second. The delay changes the returns by little, because the page shows the cached rows and requests them again in the background.

### Behavior

- **URL and scope.** Back restored the URL and the row order. For the products, the URL has the filters, the sort order and the page. Every request of every step used the selected language. The Store was compared for the requests of the Back step only: they used the selected Store.
- **Scroll.** Back restored the position of the product list (793 px). The Collection tree went to the top (1395 px before, 0 px after).
- **Focus.** Before the click, the focus was on the link of the row. After Back, no element had the focus, in the product list and in the tree.
- **Tree after a move.** The order and the counts agreed with the server: 24 and 26 children. Parent A had all 25 children on screen before the move, and 20 after it, with "Load 4 more".
- **Requests of a move.** A move to another parent makes four requests: the move, then the root list and the children of both parents. The last three start after the move is complete. The old rows stay on screen until the three answers arrive. This is why the 750 ms delay counts two times.
- **Why the extra children go away.** After a move, `collections.tsx` removes the cached child queries of the parent and resets the pages that the component keeps in its state. The list then requests only the first page.
- **Refused move.** The page showed two messages for one error: "Failed to update collection position" and "Failed to reorder items". The rows went back to their original order, the focus stayed on the handle of the row, and the server had not changed. The second try succeeded and agreed with the server.
- **Movement.** The tracked parts of the shell and of the table did not change their position in any step. See the columns `Shell px` and `Table px`.

### Limits

- The product journey runs in All Stores in English only.
- The fixture is small and the server is on the same machine. The numbers without delay do not show a real network.
- The time of a request is the time that the page sees. It includes the time in which the page is busy.

## Collection tree on 2026-12-27

The tree keeps the loaded children of each parent in one query cache entry, and restores its state on Back. The results above are from `bea7d3be0c`, which does not do this. This table compares two other runs on the same machine, each with 10 samples for each condition and no failed samples: `a817c625c1` without it (before) and `67f6404358` with it (after). Each cell has the p50 in ms, before → after.

| Step | All Stores, +0 ms | Store, +0 ms | All Stores, +750 ms | Store, +750 ms | Requests |
| --- | --: | --: | --: | --: | --: |
| Load more of A | 579 → 218 | 542 → 201 | 1299 → 965 | 1314 → 952 | 1 → 1 |
| Move child from A to B | 847 → 580 | 884 → 559 | 2341 → 1244 | 2328 → 1209 | 4 → 4 |
| Move child from A to B, first frame with the new rows | 725 → 201 | 756 → 194 | 2205 → 215 | 2237 → 199 | |
| Retry of the move | 868 → 580 | 768 → 532 | 2422 → 1215 | 2297 → 1192 | 3 → 3 |
| Rejected move | 367 → 479 | 318 → 461 | 854 → 891 | 863 → 884 | 1 → 3 |
| Reopen tree with Back | 215 → 335 | 206 → 334 | 190 → 313 | 217 → 296 | 3 → 3 |

The machine was busier in the first run (median load 5.41, then 1.91). The product steps, which did not change, were 1 to 19% faster in the second run. Do not read a difference of that size as an effect of the change.

- **Tree after a move.** Parent A keeps all 24 children on screen, and parent B shows 21 with "Load 5 more".
- **Requests of a move.** The number is the same. The page shows the new rows when the server accepts the move, and does not wait for the reload.
- **Rejected move.** The page reloads the lists of the move after an error, because the server can have done the move when only its answer was lost. These are two of the three requests. It does not reload when the server refuses the permission, because the server then moved nothing.
- **Back is slower.** The page draws the tree with all its children at once. `a817c625c1` draws the tree without them first. In the median trace, the requests start 180 ms after Back, and 42 ms after Back in `a817c625c1`. The shared table then renders all rows again before the first paint. A test left the children out of the first of these two renders. In 12 samples of Back only, the p50 went from 326 to 222 ms, but the page went to the top. The page thus keeps both renders.
- **Index in a Store.** The runs in the table do not have these requests, and there are no timings for them. The index of a move counts the siblings that the Store does not list. A drop thus reads the siblings before the move, which is one more request. There is no such request for the first place when the administrator may edit all Stores, or when the page refuses the drop from what it already knows. All Stores makes this request only when there is one Store, or when the order of the rows around the place is not known. A drop that the page refuses reloads nothing, unless the page can be out of date.
- **Scroll and focus.** Back restores the focus on the link of the row. The scroll position was the same or up to 26 px less, which is less than one row.
