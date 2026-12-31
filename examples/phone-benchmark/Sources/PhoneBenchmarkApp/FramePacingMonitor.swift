import Foundation
import PhoneBenchmarkCore
#if os(iOS) && canImport(QuartzCore) && canImport(UIKit)
import QuartzCore
import UIKit

/// Measures real display frame intervals on iOS using `CADisplayLink`.
///
/// Counts frames whose interval exceeds 1.5x the display link's scheduled frame budget
/// (e.g., > 25 ms at 60 Hz or > 12.5 ms at 120 Hz ProMotion) and exports both the
/// actual observed refresh rate (`measuredRefreshHz`) and `UIScreen.main.maximumFramesPerSecond`
/// (`reportedMaxFPS`).
@MainActor
public final class FramePacingMonitor {
  private var displayLink: CADisplayLink?
  private var lastTimestamp: CFTimeInterval?
  private var reportedMaxFPS = 60
  private var frameIntervalsMs: [Double] = []
  private var scheduledBudgetsMs: [Double] = []

  public init() {}

  public func start() {
    _ = stop()
    let maxFPS = max(60, UIScreen.main.maximumFramesPerSecond)
    reportedMaxFPS = maxFPS
    lastTimestamp = nil
    frameIntervalsMs.removeAll(keepingCapacity: true)
    scheduledBudgetsMs.removeAll(keepingCapacity: true)

    let link = CADisplayLink(target: self, selector: #selector(handleFrame(_:)))
    let maxRate = Float(maxFPS)
    link.preferredFrameRateRange = CAFrameRateRange(
      minimum: 60,
      maximum: maxRate,
      preferred: maxRate
    )
    link.add(to: .main, forMode: .common)
    displayLink = link
  }

  public func stop() -> FrameTimingMetrics? {
    guard let link = displayLink else { return nil }
    link.invalidate()
    displayLink = nil
    return FrameTimingMetrics.summarize(
      reportedMaxFPS: reportedMaxFPS,
      frameIntervalsMs: frameIntervalsMs,
      scheduledBudgetsMs: scheduledBudgetsMs
    )
  }

  @objc private func handleFrame(_ link: CADisplayLink) {
    let now = link.timestamp
    let scheduledMs = max(0.0, (link.targetTimestamp - link.timestamp) * 1000.0)
    if let prev = lastTimestamp {
      let deltaMs = max(0.0, (now - prev) * 1000.0)
      frameIntervalsMs.append(deltaMs)
      scheduledBudgetsMs.append(scheduledMs)
    }
    lastTimestamp = now
  }
}
#else
/// Placeholder on non-iOS platforms where `CADisplayLink` is unavailable.
/// Always returns `nil` rather than synthesizing fake frame pacing numbers.
@MainActor
public final class FramePacingMonitor {
  public init() {}
  public func start() {}
  public func stop() -> FrameTimingMetrics? { nil }
}
#endif
