# Griddle design review

[Roadmap #141](https://github.com/matt-riley/bloodwaffle/issues/141) tracks the work. These are synthetic observations. Each review covers only the named surfaces and conditions.

## 01 · Reading, appearance and activity

Compared the populated thread, empty thread and Settings from `26ccba0` with `2baec95` against [the visual system](https://github.com/matt-riley/bloodwaffle/issues/142), [interaction rules](https://github.com/matt-riley/bloodwaffle/issues/143) and [reference screens A, B and E](https://github.com/matt-riley/bloodwaffle/issues/144). A disposable owner asked about a test build, received a paragraph, quote, tasks, table and Swift fence, then typed a two-line draft. The release builds ran on loopback with default fonts, en-GB, UTC, reduced motion and a 1× scale. Captures hid volatile author times. The old web client showed its light appearance even when the OS preferred dark.

### Web

Chromium 153.0.8010.12 and WebKit 26.6 agreed on the populated layout in both appearance settings. Heights in CSS pixels, rounded to the nearest pixel.

| Viewport | Location bar before → after | Transcript before → after |
| --- | ---: | ---: |
| 320 × 568 | 54 → 57 | 313 → 338 |
| 390 × 844 | 54 → 57 | 589 → 614 |
| 820 × 1024 | 54 → 48 | 766 → 803 |
| 1440 × 900 | 66 → 48 | 600 → 684 |

The reading edge aligns with the draft. A phone can use a second header line for activity. The rail stays plum in both appearances. A system popup in WebKit measured 22 px despite its minimum height. An explicit, text-relative height brings the appearance selector to 36 px with a fine pointer and 44 px with an emulated coarse pointer in both engines. The terminal keeps its own opaque background. Only the built-in checklist receives a resolved appearance through its private port.

### Mac

On macOS 27.3.1 the SwiftUI content was hosted at 570 × 468 and 950 × 728 pt in light and dark at 1×. These simulate the space left by a 240 pt sidebar and 52 pt toolbar in the minimum and regular windows. The native harness used a terminal stand-in. The mixed reply now separates quote, task, paragraph, table and fence. An 816 pt table scrolls within 522 pt. The reading edge and draft match at 24 and 163 pt, with a 624 pt regular reading width. System navigation, selection and focus retain native styling. High-contrast role tests cover both appearances.

### Follow-up on the integrated workspace

Repeated the web captures at `91adf91`. The two engines passed 128 browser tests each. Additional checks at 320 × 568 recorded the expected canvas on every sampled animation frame through sign-in, invitation and participant reload in both appearances. A disposable Chromium profile at 200% tab zoom reduced 640 × 1136 to 320 × 568 CSS pixels. The draft stayed in place with no page overflow.

The full native view used an inactive AppKit window at 2×, with three synthetic spaces, 24 sessions including one archived item, duplicate names, a pin, two documents, a widget, a tool wait and a teammate request. Compared with the same baseline at 810 × 520, 1190 × 780 and 1440 × 900 in both appearances. At minimum size a 390 pt reading pane squeezed out the status words. A short mixed thread could also settle on blank space below its last row. The compact header now reserves a line for title and activity. Measuring the opening four entries together restored the table, code and last tool row in the test window. Subsequent entries remain lazy and directly addressable. An 81-entry fixture with uneven row heights kept the requested row in the viewport on 66 jumps across the minimum and regular widths. The fixture uses an in-memory owner snapshot and a terminal stand-in.

### State and remaining checks

The shared fixtures distinguish a completed reply from a passed check. A concurrent request can accompany work or a stopped reply. Eligible review actions come from the server projection. The selected thread may report a recorded outcome, while other rows use only scoped live facts. The nine cells carry no percentage or duration.

This review covers the reading surfaces and initial state vocabulary. The full navigation, decision, evidence and recovery journeys belong to later slices. Physical touch, WebKit zoom, Full Keyboard Access, VoiceOver, a pale custom accent, increased native text, reduced transparency, Dock and Finder presentation and visual checks on macOS 15 still need separate evidence. See [browser checks](https://github.com/matt-riley/bloodwaffle/issues/199), [native checks](https://github.com/matt-riley/bloodwaffle/issues/200) and [the working day](https://github.com/matt-riley/bloodwaffle/issues/201).
