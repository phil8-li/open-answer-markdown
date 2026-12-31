import Foundation

/// High-resolution duration conversion helpers for `ContinuousClock`.
public enum BenchmarkClock {
  @inline(__always)
  public static func milliseconds(from duration: Duration) -> Double {
    let c = duration.components
    return Double(c.seconds) * 1_000.0 + Double(c.attoseconds) / 1_000_000_000_000_000.0
  }
}

/// Summary statistics for a series of timed operations (milliseconds).
///
/// `p95Ms` is reported only when `count >= 20`, matching the repository's reporting policy
/// in `docs/PERFORMANCE.md`.
public struct LatencySummary: Codable, Equatable, Sendable {
  public let count: Int
  public let totalMs: Double
  public let minMs: Double
  public let medianMs: Double
  public let p95Ms: Double?
  public let maxMs: Double

  public init(
    count: Int,
    totalMs: Double,
    minMs: Double,
    medianMs: Double,
    p95Ms: Double?,
    maxMs: Double
  ) {
    self.count = count
    self.totalMs = totalMs
    self.minMs = minMs
    self.medianMs = medianMs
    self.p95Ms = p95Ms
    self.maxMs = maxMs
  }

  public init(samplesMs: [Double]) {
    guard !samplesMs.isEmpty else {
      self.init(count: 0, totalMs: 0, minMs: 0, medianMs: 0, p95Ms: nil, maxMs: 0)
      return
    }
    let sorted = samplesMs.sorted()
    let n = sorted.count
    let total = sorted.reduce(0.0, +)
    let median: Double
    if n % 2 == 1 {
      median = sorted[n / 2]
    } else {
      median = (sorted[(n / 2) - 1] + sorted[n / 2]) * 0.5
    }
    let p95: Double?
    if n >= 20 {
      let rank = Int(ceil(0.95 * Double(n))) - 1
      let idx = min(max(0, rank), n - 1)
      p95 = sorted[idx]
    } else {
      p95 = nil
    }
    self.init(
      count: n,
      totalMs: total,
      minMs: sorted[0],
      medianMs: median,
      p95Ms: p95,
      maxMs: sorted[n - 1]
    )
  }
}

/// Real display-link frame pacing metrics captured during live UI streaming on iOS.
///
/// Always `nil` in headless parser-only mode or on platforms without a display-link monitor.
public struct FrameTimingMetrics: Codable, Equatable, Sendable {
  /// Maximum refresh rate reported by `UIScreen.main.maximumFramesPerSecond`.
  public let reportedMaxFPS: Int
  /// Actual observed `CADisplayLink` refresh rate in Hz (`framesObserved / totalObservedSeconds`).
  public let measuredRefreshHz: Double
  /// Effective frame budget in milliseconds derived from observed display-link cadence.
  public let targetFrameBudgetMs: Double
  public let framesObserved: Int
  public let lateFrames: Int
  public let worstFrameMs: Double

  public var lateFrameRatio: Double {
    guard framesObserved > 0 else { return 0 }
    return Double(lateFrames) / Double(framesObserved)
  }

  public init(
    reportedMaxFPS: Int,
    measuredRefreshHz: Double,
    targetFrameBudgetMs: Double,
    framesObserved: Int,
    lateFrames: Int,
    worstFrameMs: Double
  ) {
    self.reportedMaxFPS = reportedMaxFPS
    self.measuredRefreshHz = measuredRefreshHz
    self.targetFrameBudgetMs = targetFrameBudgetMs
    self.framesObserved = framesObserved
    self.lateFrames = lateFrames
    self.worstFrameMs = worstFrameMs
  }

  /// Summarizes raw `CADisplayLink` frame intervals and scheduled frame budgets.
  ///
  /// Uses the actual observed cadence (`scheduledBudgetsMs`, falling back to `frameIntervalsMs`
  /// and `reportedMaxFPS`) so a 60 Hz display link on a 120 Hz ProMotion screen is never
  /// mislabeled as 120 Hz.
  public static func summarize(
    reportedMaxFPS: Int,
    frameIntervalsMs: [Double],
    scheduledBudgetsMs: [Double]
  ) -> FrameTimingMetrics? {
    guard !frameIntervalsMs.isEmpty else { return nil }
    let safeReportedMax = max(1, reportedMaxFPS)
    let fallbackBudgetMs = 1000.0 / Double(safeReportedMax)

    let validScheduled = scheduledBudgetsMs.filter { $0 > 0 }
    let effectiveBudgetMs: Double
    if !validScheduled.isEmpty {
      effectiveBudgetMs = LatencySummary(samplesMs: validScheduled).medianMs
    } else {
      let validIntervals = frameIntervalsMs.filter { $0 > 0 }
      effectiveBudgetMs = validIntervals.isEmpty ? fallbackBudgetMs : LatencySummary(samplesMs: validIntervals).medianMs
    }

    var late = 0
    var worst: Double = 0
    var totalMs: Double = 0
    for (index, deltaMs) in frameIntervalsMs.enumerated() {
      let clamped = max(0.0, deltaMs)
      totalMs += clamped
      if clamped > worst {
        worst = clamped
      }
      let expectedMs: Double
      if index < scheduledBudgetsMs.count && scheduledBudgetsMs[index] > 0 {
        expectedMs = scheduledBudgetsMs[index]
      } else {
        expectedMs = effectiveBudgetMs
      }
      if clamped > expectedMs * 1.5 {
        late += 1
      }
    }

    let measuredHz: Double = totalMs > 0 ? (Double(frameIntervalsMs.count) * 1000.0) / totalMs : 0
    return FrameTimingMetrics(
      reportedMaxFPS: safeReportedMax,
      measuredRefreshHz: measuredHz,
      targetFrameBudgetMs: effectiveBudgetMs,
      framesObserved: frameIntervalsMs.count,
      lateFrames: late,
      worstFrameMs: worst
    )
  }
}

/// Complete timing breakdown for a benchmark run.
public struct BenchmarkTimingReport: Codable, Equatable, Sendable {
  public let totalWallMs: Double
  public let parseAppend: LatencySummary
  public let parseFinishMs: Double
  public let applyChange: LatencySummary
  public let applyFinishMs: Double
  public let frameMetrics: FrameTimingMetrics?

  public init(
    totalWallMs: Double,
    parseAppend: LatencySummary,
    parseFinishMs: Double,
    applyChange: LatencySummary,
    applyFinishMs: Double,
    frameMetrics: FrameTimingMetrics? = nil
  ) {
    self.totalWallMs = totalWallMs
    self.parseAppend = parseAppend
    self.parseFinishMs = parseFinishMs
    self.applyChange = applyChange
    self.applyFinishMs = applyFinishMs
    self.frameMetrics = frameMetrics
  }
}
