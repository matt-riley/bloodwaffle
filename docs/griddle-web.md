# Griddle browser checks

The [web regression suite](../tests/browser/griddle.test.mjs) exercises the installed web assets with the disposable loopback server and Playwright. It follows [visual tokens](https://github.com/matt-riley/bloodwaffle/issues/142), [interaction rules](https://github.com/matt-riley/bloodwaffle/issues/143) and [reference scenes](https://github.com/matt-riley/bloodwaffle/issues/144). The ordinary browser test glob runs it in both engines.

## Repeat a review

Use the repository's pinned tools and browser versions. Run from the checkout root with the local dependencies installed. Use a new directory for each build and run.

```sh
npm run build
./node_modules/.bin/playwright install chromium webkit
export BW_BINARY="$PWD/bloodwaffle"
export BW_GRIDDLE_SHOTS="$(mktemp -d)"
git rev-parse HEAD > "$BW_GRIDDLE_SHOTS/revision"
for engine in chromium webkit; do
  BW_BROWSER="$engine" node --test tests/browser/griddle.test.mjs || exit 1
done
echo "$BW_GRIDDLE_SHOTS"
```

Omit `BW_GRIDDLE_SHOTS` for the ordinary test run. For a matched comparison, keep the same OS, browser version, fonts and fixture. Match filenames within each engine. Each PNG has a JSON file with role, scene, viewport, input, appearance, scale, engine version, locale, motion and measurements. Compare the 320, 390, 820 and 1440 frames first. Inspect the action area, focus, reading order and changes in the available transcript height. The revision file identifies the checkout. Record any uncommitted changes separately.

The loopback fixture creates three spaces with eight sessions each, duplicate names, a pin, an archive, two documents, a checklist and a dirty Git checkout. An owner, direct participant and viewer use real grants. The model supplies fixed Markdown, a command awaiting approval and an unfinished reply. A teammate's request waits in a different session. The page uses English (UK), UTC, fixed event times, reduced motion and 1× scale. The fixture substitutes a display path and the disposable commit hash while keeping the files and changes requests bound to the real temporary project. Screenshots hide only the changing seconds in timer elements. The tests check the timers before capture.

## Checks and boundaries

- **A and B** · Two decisions with equal session names lead to distinct destinations. Check the command, keyboard dismissal, returned focus, draft and audience, including coarse input at 320×568 and 390×844.
- **C** · Check the unfinished response and controls while another session awaits approval. The Markdown response includes a quote, task list, table and fenced code in DOM order.
- **D** · Check staged and unstaged changes, the selected destination, the 248/667/524 px desktop layout and draft preservation. A direct participant sees no hidden parent or machine controls. A viewer has no actionable requests.
- **E** · Check an empty document and a shared checklist. Exercise the explicit appearance setting against the opposite system preference, forced-colour emulation and 200% root text size. The keyboard route sends a team message and checks the server event. A grant change removes Send.

The mixed conversation also covers 768, 1024, 1280, 1419×819, 1420×820, 1421×821 and 2560 CSS px. At the large-screen transition the bar, prose and prompt sizes, reading column and height reserved outside the transcript must stay consistent.

The reviewed visual baseline uses the [design colours](https://github.com/matt-riley/bloodwaffle/issues/142) for the action fill and keyboard outline. Each engine independently compares two 2×8 px strips of the rendered action against those colours. The strips avoid glyphs and rounded corners. The tests check button names, hit testing, bounds and focus separately. Forced colours and enlarged text use geometry checks. A failure reports the scene, expected and actual values, and the number of differing pixels for a paint regression. A fresh temporary directory holds the synthetic PNG and JSON difference. Negative controls deliberately remove the audience, resize Send, force overflow and erase the focus paint. Their expected failures also leave samples in the temporary directory. The capture guard checks document text and input values across frames. It refuses to write files if it finds an invitation or login link, a token or a temporary workspace path. A separate negative test verifies that the output directory stays empty.

The matrix samples the reference scenes. The separate browser suites cover longer streaming and reconnect journeys, changed revisions, setup and access failures. Physical touch, software keyboard, native browser zoom, actual forced palettes and spoken order need separate checks. For the manual screen-reader pass, follow Needs you to the matching request, inspect the command, cancel, verify the focus return, then read the current audience before sending a team message. Record the platform, assistive technology, announcements and any missed actions under #144.
