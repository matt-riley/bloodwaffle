# Native layout and accessibility checks

The [native layout test](../tests/mac-interactions.mjs) exercises the installed-style app and its bundled server. It uses a fresh loopback workspace and a synthetic model. It opens two transparent, mouse-ignoring windows in the test process. The fixture never activates the desktop app or requests a permission.

## Run twice

Follow the [Mac build instructions](../CONTRIBUTING.md#build-the-mac-app) on Apple silicon. Keep the same app for the two runs. Give each run a new absolute directory outside the checkout.

```sh
npm run build:mac
sh tests/mac.sh
BW_NATIVE_SERVER="$PWD/build/Bloodwaffle.app/Contents/MacOS/bloodwaffle-server" node --test tests/native.mjs

base="$(mktemp -d)"
for run in first second
do
  BW_LAYOUT_OUTPUT="$base/$run" BW_LAYOUT_REVISION="$(git rev-parse HEAD)" \
    node --test --test-name-pattern='native layout' tests/mac-interactions.mjs || exit 1
done
```

Without `BW_LAYOUT_OUTPUT`, the packaged interaction suite exercises the AppKit checks and reports the accessibility hierarchy as unavailable. With it, [the inspector](../tests/mac-ax.swift) reads the accessibility hierarchy of the disposable process only. It uses existing Accessibility permission. A denied or unavailable hierarchy remains open. Missing controls in a readable tree fail the scene.

The export contains 52 PNGs and a manifest with the app and server digests, revision, OS and build, architecture, locale, time zone, role, requested and effective appearances, scale and frame dimensions. Bounds use window points measured from the bottom left. The manifest includes per-frame key status, conversation size and accessibility status. It records the measured search contrast and any unavailable sizes. It excludes raw accessibility values, authentication material and filesystem paths. The fixture uses synthetic names, temporary loopback ports and live timestamps. Review the images before sharing.

## Compare matched views

Compare the same filenames across runs and then against a build from a separate baseline checkout. Match the OS, locale, scale, appearance, text size and window dimensions first. Use native controls from the same OS as references. Keep the runs separate if a display constrains a requested size. Compare control bounds, order and readability before looking at pixel differences. Times, disposable ports, native materials and focus animation can differ. The image of a hidden sidebar selection can be black when AppKit caches its material. Verify that row in a visible fixture window.

- `empty-810-light.png` and `mixed-1190-dark.png` illustrate the two sessions. Both use 810 × 520, 876 × 600, 1190 × 780 and 1440 × 900 points in light and dark. Check the title, Details and Changes, the draft and the populated workspace’s Review request action. The clipping check moves a control two points beyond its allowed area. The two prompts must keep their own text, first responder and selection through resizing, search dismissal and Settings.
- The mixed reply contains a quote, two tasks, prose, a table and a Swift fence. Check all six block bounds inside the reply, including blocks scrolled out of view. The hierarchy checks the order of the prompt, reply and request in separate containers, then the quoted text, tasks, prose, table cells and code in the reply.
- `search-810-dark.png` shows the selected result for First draft. The fixture substitutes a pale highlight for the active row. It checks the two-point leading marker, field editor and selected button. It samples the foreground at the marker and the background in the empty part of the row. The minimum ratio is 4.5:1. The `-contrast` variants request high-contrast appearances and use the 20-point conversation setting.
- `settings-520-light-account.png` and `settings-760-dark-coding-tools.png` illustrate both navigation layouts. Check Account, People and groups, Providers, Agent, Coding tools and Drafts at 520 × 400 and 760 × 560 content points. Each section must expose its heading and Done, and the inspector checks a named form control.

## Manual checks

Use a separate test account and a disposable project. Record the OS build, active or inactive state, scale, settings, steps, result and gaps per run. The app requires macOS 26 or later on Apple silicon. Keep macOS 15 marked unsupported. Run macOS 26 and the current system separately.

1. With Full Keyboard Access, switch between the two windows. Follow the visible focus from the sidebar to the review action and composer. Enter different drafts. Open search with ⌘K, move the selection with the arrows and press Escape. Check the same insertion point and the other draft. Repeat with Settings, both navigation layouts and every section. Check keyboard access to the first and last controls by scrolling.
2. With VoiceOver, follow the title, toolbar, conversation and composer. Check the selected search result, separate message containers, table headers, empty cells, code and review actions. Confirm the announcement and focus after returning from Settings. Check terminal controls and record whether Ghostty exposes readable text. Try Escape in the terminal and return to the prompt.
3. Repeat at minimum and regular sizes in both appearances with a pale system accent, enlarged text, Increase Contrast, Reduce Motion and Reduce Transparency. Verify the selected row when the app is active and inactive. Check the leading marker, text and focus ring separately. Repeat with 1× and 2× displays where available.

A cached image, appearance override or accessible tree cannot certify spoken output, physical display changes, system settings or a keyboard journey. Keep unobserved checks open under [#144](https://github.com/matt-riley/bloodwaffle/issues/144) and [#200](https://github.com/matt-riley/bloodwaffle/issues/200).
