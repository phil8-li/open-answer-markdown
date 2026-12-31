import Foundation
import PhoneBenchmarkCore
#if os(iOS) && canImport(QuartzCore) && canImport(UIKit)
import QuartzCore
import UIKit

/// Measures real display frame intervals on iOS using `CADisplayLink`.
///
/// Counts frames whose interval exceeds 1.5x the display's target frame budget
/// (e.g., > 25 ms on 60 Hz or > 12.5 ms on 120 Hz ProMotion).
@MainActor
public final class FramePacingMonitor {
  private var displayLink: CADisplayLink?
  private var lastTimestamp: CFTimeInterval?
  private var framesObserved = 0
  private var lateFrames = 0
  private var worstFrameMs: Double = 0
  private var targetRefreshRateHz = 60
  private var targetBudgetMs = 1000.0 / 60.0

  public init() {}

  public func start() {
    _ = stop()
    let maxFPS = UIScreen.main.maximumFramesPerSecond
    targetRefreshRateHz = max(60, maxFPS)
    targetBudgetMs = 1000.0 / Double(targetRefreshRateHz)
    lastTimestamp = nil
    framesObserved = 0
    lateFrames = 0
    worstFrameMs = 0

    let link = CADisplayLink(target: self, selector: #selector(handleFrame(_:)))
    link.add(to: .main, forMode: .common)
    displayLink = link
  }

  public func stop() -> FrameTimingMetrics? {
    guard let link = displayLink else { return nil }
    link.invalidate()
    displayLink = nil
    guard framesObserved > 0 else { return nil }
    return FrameTimingMetrics(
      targetRefreshRateHz: targetRefreshRateHz,
      targetFrameBudgetMs: targetBudgetMs,
      framesObserved: framesObserved,
      lateFrames: lateFrames,
      worstFrameMs: worstFrameMs
    )
  }

  @objc private func handleFrame(_ link: CADisplayLink) {
    let now = link.timestamp
    if let prev = lastTimestamp {
      let deltaMs = max(0.0, (now - prev) * 1000.0)
      framesObserved += 1
      if deltaMs > worstFrameMs {
        worstFrameMs = deltaMs
      }
      let expectedMs = max(targetBudgetMs, (link.targetTimestamp - link.timestamp) * 1000.0)
      if deltaMs > expectedMs * 1.5 {
        lateFrames += 1
      }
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
