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
  public let targetRefreshRateHz: Int
  public let targetFrameBudgetMs: Double
  public let framesObserved: Int
  public let lateFrames: Int
  public let worstFrameMs: Double

  public var lateFrameRatio: Double {
    guard framesObserved > 0 else { return 0 }
    return Double(lateFrames) / Double(framesObserved)
  }

  public init(
    targetRefreshRateHz: Int,
    targetFrameBudgetMs: Double,
    framesObserved: Int,
    lateFrames: Int,
    worstFrameMs: Double
  ) {
    self.targetRefreshRateHz = targetRefreshRateHz
    self.targetFrameBudgetMs = targetFrameBudgetMs
    self.framesObserved = framesObserved
    self.lateFrames = lateFrames
    self.worstFrameMs = worstFrameMs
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
