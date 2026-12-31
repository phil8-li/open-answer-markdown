import Foundation
#if os(iOS) && canImport(MetricKit)
import MetricKit
#endif

/// Summary extracted from a real iOS MetricKit `MXMetricPayload`.
///
/// MetricKit delivers real device metrics once per 24 hours on physical iPhones
/// (or via Xcode's Debug > Simulate MetricKit Payloads during testing).
public struct MetricKitPayloadSummary: Codable, Equatable, Sendable {
  public let timeStampBeginISO8601: String
  public let timeStampEndISO8601: String
  public let peakMemoryUsageBytes: Double?
  public let cumulativeCPUTimeSeconds: Double?
  public let scrollHitchTimeRatio: Double?

  public init(
    timeStampBeginISO8601: String,
    timeStampEndISO8601: String,
    peakMemoryUsageBytes: Double?,
    cumulativeCPUTimeSeconds: Double?,
    scrollHitchTimeRatio: Double?
  ) {
    self.timeStampBeginISO8601 = timeStampBeginISO8601
    self.timeStampEndISO8601 = timeStampEndISO8601
    self.peakMemoryUsageBytes = peakMemoryUsageBytes
    self.cumulativeCPUTimeSeconds = cumulativeCPUTimeSeconds
    self.scrollHitchTimeRatio = scrollHitchTimeRatio
  }
}

#if os(iOS) && canImport(MetricKit)
/// Subscribes to `MXMetricManager` on iOS to collect system-delivered memory, CPU, and hitch payloads.
public final class PhoneBenchmarkMetricKitObserver: NSObject, MXMetricManagerSubscriber, @unchecked Sendable {
  private let lock = NSLock()
  private var receivedPayloads: [MetricKitPayloadSummary] = []
  private var onReceive: (@Sendable (MetricKitPayloadSummary) -> Void)?

  public init(onReceive: (@Sendable (MetricKitPayloadSummary) -> Void)? = nil) {
    self.onReceive = onReceive
    super.init()
  }

  public func start() {
    MXMetricManager.shared.add(self)
  }

  public func stop() {
    MXMetricManager.shared.remove(self)
  }

  public func snapshots() -> [MetricKitPayloadSummary] {
    lock.lock()
    defer { lock.unlock() }
    return receivedPayloads
  }

  public func didReceive(_ payloads: [MXMetricPayload]) {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime]

    var newSummaries: [MetricKitPayloadSummary] = []
    newSummaries.reserveCapacity(payloads.count)

    for payload in payloads {
      let peakMemoryBytes = payload.memoryMetrics?.peakMemoryUsage.converted(to: .bytes).value
      let cpuSeconds = payload.cpuMetrics?.cumulativeCPUTime.converted(to: .seconds).value
      let hitchRatio = payload.animationMetrics?.scrollHitchTimeRatio.value
      let summary = MetricKitPayloadSummary(
        timeStampBeginISO8601: formatter.string(from: payload.timeStampBegin),
        timeStampEndISO8601: formatter.string(from: payload.timeStampEnd),
        peakMemoryUsageBytes: peakMemoryBytes,
        cumulativeCPUTimeSeconds: cpuSeconds,
        scrollHitchTimeRatio: hitchRatio
      )
      newSummaries.append(summary)
    }

    let handler: (@Sendable (MetricKitPayloadSummary) -> Void)?
    lock.lock()
    receivedPayloads.append(contentsOf: newSummaries)
    handler = onReceive
    lock.unlock()

    if let handler {
      for item in newSummaries {
        handler(item)
      }
    }
  }
}
#else
/// Non-iOS placeholder keeping the API uniform when compiling `PhoneBenchmarkCore` on macOS.
public final class PhoneBenchmarkMetricKitObserver: @unchecked Sendable {
  public init(onReceive: (@Sendable (MetricKitPayloadSummary) -> Void)? = nil) {
    _ = onReceive
  }

  public func start() {}
  public func stop() {}
  public func snapshots() -> [MetricKitPayloadSummary] { [] }
}
#endif
