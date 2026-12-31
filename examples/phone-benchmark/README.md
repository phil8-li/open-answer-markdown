# Real-Phone Benchmark (`examples/phone-benchmark`)

> **Status: No real-phone numbers exist yet.**
> No physical iPhone was connected when this harness was built, and the local development machine has only the Apple Command Line Tools installed (no Xcode, no iOS SDK, and no simulator).
> `PhoneBenchmarkCore` and `PhoneBenchmarkCoreTests` were compiled and tested on macOS with Swift 6, and `PhoneBenchmarkApp` plus `AppTemplate/PhoneBenchmarkHostApp.swift` were compiled for macOS and Mac Catalyst 16 with `-swift-version 6 -O -warnings-as-errors`; `.github/workflows/examples.yml` builds `PhoneBenchmarkCore`, `PhoneBenchmarkApp`, and the host template against the iOS SDK on `macos-15`. **The app has not been run on a simulator or a physical iPhone yet.** Do not report desktop runs as phone numbers.

## What this package measures

This standalone Swift 6 package depends on the local `AnswerMarkdown` library (`../..`) and measures a deterministic synthetic **long answer with a wide table** (default preset: 12 columns × 300 rows, plus prose, task list, callout, formula, and code blocks; also Compact 8 × 60 and Heavy 16 × 600 presets):

- **Chunking:** exact `Character`-aligned streaming pieces of **1, 16, and 64 characters**, followed by `finish()`, using either `changeVersion: .v1` or `.v2`.
- **Time (`ContinuousClock`):**
  - `AnswerDocument.append` count, median, and p95 (p95 reported only when `count >= 20`).
  - `AnswerDocument.finish` time.
  - Receiver `AnswerSnapshot.apply` count, median, p95, and `finish` apply time.
  - Total wall time.
  - In **Live SwiftUI Render** mode on iOS: real `CADisplayLink` late-frame counts (`> 1.5x` observed frame budget), worst frame interval, actual observed refresh rate (`measuredRefreshHz`), and hardware maximum (`reportedMaxFPS`). Setting `CADisableMinimumFrameDurationOnPhone` to `YES` in `Info.plist` (included in `AppTemplate/Info.plist`) enables 120 Hz ProMotion callbacks; exporting both `measuredRefreshHz` and `reportedMaxFPS` prevents a 60 Hz display link from being mislabeled as 120 Hz.
- **Memory (`task_vm_info` / `phys_footprint`):** baseline before stream, peak during stream, post-stream, and after releasing the document and receiver (headless mode).
- **Environment (privacy-safe):** hardware model identifier (`hw.machine` on iOS, e.g. `iPhone16,2`), OS version, `debug` vs `release` build mode, thermal state before and after (`ProcessInfo.thermalState`), Low Power Mode flag, and iOS battery state/level. Never records device names, user names, or unique identifiers.
- **Energy:** **never estimated in-process.** The app prints no energy number; capture energy externally using the Xcode Instruments **Energy Log** template on an unplugged physical iPhone (or inspect Xcode's **Energy Gauge** during exploratory runs, keeping headline measurements in Release via Instruments **Energy Log** or 24-hour **MetricKit** `MXMetricPayload` summaries).
- **Verification (outside timers):** asserts exact parity with `parseAnswerDocument(fullText)` and confirms receiver `AnswerSnapshot == document.snapshot`, plus final node/table dimensions.

## Package layout

| Path | Role |
| --- | --- |
| `Package.swift` | Swift 6.0 package (`.iOS(.v16), .macOS(.v13)`) with `PhoneBenchmarkCore`, `PhoneBenchmarkApp`, and `PhoneBenchmarkCoreTests` |
| `Sources/PhoneBenchmarkCore/` | Cross-platform synthetic generator, `ContinuousClock` stats, Darwin `phys_footprint` sampler, privacy-safe environment capture, headless runner, JSON/Markdown exporter, and `#if os(iOS)` MetricKit observer |
| `Sources/PhoneBenchmarkApp/` | Native SwiftUI renderer (`LazyVStack` keyed by `node.key` + `.equatable()`, horizontally scrollable wide table, Dynamic Type, safe areas), `CADisplayLink` frame monitor, `OSSignposter` intervals, and export sheet |
| `Tests/PhoneBenchmarkCoreTests/` | XCTest suite checking determinism, chunk integrity, latency statistics, `v1`/`v2` and 1-char streaming parity, real memory sampling, and JSON/Markdown export |
| `AppTemplate/` | Copy-ready `PhoneBenchmarkHostApp.swift` (`@main`) and `Info.plist` (with `UILaunchScreen` and `CADisableMinimumFrameDurationOnPhone` for 120 Hz ProMotion) for an Xcode iOS App wrapper |

## Running on a physical iPhone (macOS + Xcode)

1. **Create a thin iOS App wrapper in Xcode**
   - Open Xcode on a Mac with the iOS SDK installed.
   - Choose **File > New > Project > iOS > App** (Interface: SwiftUI, Language: Swift, Minimum Deployment: iOS 16.0).
   - Choose **File > Add Package Dependencies... > Add Local...** and select `examples/phone-benchmark`. Add the `PhoneBenchmarkApp` library product to your app target.
   - Replace the generated `@main` Swift file with `AppTemplate/PhoneBenchmarkHostApp.swift`, and ensure your target's `Info.plist` includes `UILaunchScreen` and `CADisableMinimumFrameDurationOnPhone` (`true`, required for 120 Hz ProMotion `CADisplayLink` callbacks — see `AppTemplate/Info.plist`).
2. **Switch to a Release build**
   - Open **Product > Scheme > Edit Scheme...**.
   - Set **Run > Info > Build Configuration** to **Release** (and uncheck **Debug executable** when timing).
   - Verify **Profile > Info > Build Configuration** is **Release**.
   - Never publish numbers recorded while the app shows the **Debug build active** banner.
3. **Prepare the physical iPhone**
   - Close background apps, set screen brightness to a fixed level (for example 50%), turn off Low Power Mode, and wait until `Thermal state` reads `nominal`.
   - For **Energy Log** measurements, **unplug the phone from USB/power** (use Xcode wireless device connection or collect on-device MetricKit payloads) because charging prevents accurate battery/energy attribution and raises device temperature.
4. **Record Headless (Parser + Apply) runs**
   - Select **Headless (Parser + Apply)**, preset **Standard (12 x 300)**, **Change v2** (and optionally **Change v1** for comparison).
   - Run chunk sizes **64 chars**, **16 chars**, and **1 char** one at a time.
   - Tap **Inspect & Export JSON / Markdown** after each run and save the exported JSON.
5. **Record Live SwiftUI Render + Xcode Instruments traces**
   - Switch mode to **Live SwiftUI Render** (preset **Standard (12 x 300)**, **64 chars** and **16 chars**).
   - Toggle **Detailed OSSignposter intervals** on only when inspecting fine-grained spans in Instruments (keep it off for headline latency numbers).
   - Launch from Xcode via **Product > Profile (Cmd+I)** and capture:
     - **Time Profiler** (with **Points of Interest** track enabled to filter `org.openanswermarkdown.phone-benchmark` intervals: `BenchmarkStream`, `LiveSwiftUIStream`, `ParseAppend`, `ApplyChange`, `ParseFinish`).
     - **Allocations** (verify `phys_footprint` plateau and post-release drop in headless mode).
     - **Energy Log** (on an unplugged iPhone while streaming and scrolling the wide table horizontally).
6. **Optional: MetricKit (`MXMetricPayload`)**
   - `PhoneBenchmarkMetricKitObserver` subscribes automatically on launch. After running the app on a physical iPhone, iOS delivers aggregated CPU, peak memory, and scroll hitch metrics on its 24-hour cadence (you can test callback wiring in Xcode via **Debug > Simulate MetricKit Payloads**, but never report simulated payloads as measurements).

## Result table template (fill only after real-phone runs)

Replace every cell below only with values exported from a **Release** build on a **physical iPhone** (`isPhysicalIOSDevice == true`):

| Mode | Preset & Change | Chunk | Parse `append` med / p95 | Apply med / p95 | Late frames | `phys_footprint` base / peak / after release | Thermal (before -> after) | Instruments Energy Log |
| --- | --- | ---: | --- | --- | --- | --- | --- | --- |
| Headless | Standard (12 x 300), v2 | 64 | Not measured — run on physical iPhone | Not measured — run on physical iPhone | n/a | Not measured — run on physical iPhone | Not measured — run on physical iPhone | Not measured — run on physical iPhone |
| Headless | Standard (12 x 300), v2 | 16 | Not measured — run on physical iPhone | Not measured — run on physical iPhone | n/a | Not measured — run on physical iPhone | Not measured — run on physical iPhone | Not measured — run on physical iPhone |
| Headless | Standard (12 x 300), v2 | 1 | Not measured — run on physical iPhone | Not measured — run on physical iPhone | n/a | Not measured — run on physical iPhone | Not measured — run on physical iPhone | Not measured — run on physical iPhone |
| Live SwiftUI Render | Standard (12 x 300), v2 | 64 | Not measured — run on physical iPhone | Not measured — run on physical iPhone | Not measured — run on physical iPhone | Not measured — run on physical iPhone | Not measured — run on physical iPhone | Not measured — run on physical iPhone |
| Live SwiftUI Render | Standard (12 x 300), v2 | 16 | Not measured — run on physical iPhone | Not measured — run on physical iPhone | Not measured — run on physical iPhone | Not measured — run on physical iPhone | Not measured — run on physical iPhone | Not measured — run on physical iPhone |
