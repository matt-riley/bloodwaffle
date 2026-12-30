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

### State and remaining checks

The shared fixtures distinguish a completed reply from a passed check. A concurrent request can accompany work or a stopped reply. Eligible review actions come from the server projection. The selected thread may report a recorded outcome, while other rows use only scoped live facts. The nine cells carry no percentage or duration.

This review covers the reading surfaces and initial state vocabulary. The full navigation, decision, evidence and recovery journeys belong to later slices. Coarse-pointer and enlarged-text simulations leave physical touch and actual browser zoom open. Full Keyboard Access, VoiceOver, a pale custom accent, increased text, reduced transparency, inactive windows, Dock and Finder presentation and macOS 15 runtime checks still need separate evidence. See [browser checks](https://github.com/matt-riley/bloodwaffle/issues/199), [native checks](https://github.com/matt-riley/bloodwaffle/issues/200) and [the working day](https://github.com/matt-riley/bloodwaffle/issues/201).
