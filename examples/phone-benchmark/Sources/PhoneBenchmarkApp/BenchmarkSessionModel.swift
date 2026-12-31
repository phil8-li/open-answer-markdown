#if canImport(SwiftUI)
import AnswerMarkdown
import Foundation
import PhoneBenchmarkCore
import SwiftUI
#if canImport(os)
import os
#endif

/// Preset sizes offered in the benchmark UI.
public enum WorkloadPreset: String, CaseIterable, Identifiable, Sendable {
  case compact
  case standard
  case heavy

  public var id: String { rawValue }

  public var title: String {
    switch self {
    case .compact: return "Compact (8 x 60)"
    case .standard: return "Standard (12 x 300)"
    case .heavy: return "Heavy (16 x 600)"
    }
  }

  public func config(changeVersion: BenchmarkChangeVersion) -> BenchmarkWorkloadConfig {
    var base: BenchmarkWorkloadConfig
    switch self {
    case .compact: base = .compact
    case .standard: base = .standard
    case .heavy: base = .heavy
    }
    base.changeVersion = changeVersion
    return base
  }
}

/// Drives both headless and live SwiftUI rendering benchmarks on the main actor.
@MainActor
public final class BenchmarkSessionModel: ObservableObject {
  @Published public var preset: WorkloadPreset = .standard
  @Published public var chunkSize: Int = 64
  @Published public var mode: BenchmarkMode = .liveSwiftUIRender
  @Published public var changeVersion: BenchmarkChangeVersion = .v2
  @Published public var emitDetailedSignposts: Bool = false
  @Published public var showingExportSheet: Bool = false
  @Published public var copiedNotice: String?

  @Published public private(set) var isRunning: Bool = false
  @Published public private(set) var progress: Double = 0
  @Published public private(set) var statusMessage: String = "Ready to run on a physical iPhone (Release build)."
  @Published public private(set) var snapshot: AnswerSnapshot = AnswerSnapshot()
  @Published public private(set) var lastResult: BenchmarkResult?
  @Published public private(set) var lastError: String?
  @Published public private(set) var metricKitPayloads: [MetricKitPayloadSummary] = []

  private var activeTask: Task<Void, Never>?
  private let frameMonitor = FramePacingMonitor()
  private var metricKitObserver: PhoneBenchmarkMetricKitObserver?

  public init() {
    let observer = PhoneBenchmarkMetricKitObserver { [weak self] summary in
      Task { @MainActor [weak self] in
        self?.metricKitPayloads.append(summary)
      }
    }
    observer.start()
    self.metricKitObserver = observer
  }

  deinit {
    metricKitObserver?.stop()
  }

  public var environmentPreview: DeviceEnvironment {
    DeviceEnvironment.captureOnMainActor()
  }

  public func startBenchmark() {
    cancelBenchmark()
    lastError = nil
    lastResult = nil
    progress = 0
    isRunning = true

    let config = preset.config(changeVersion: changeVersion)
    let runOptions = BenchmarkRunOptions(
      chunkSize: chunkSize,
      emitDetailedSignposts: emitDetailedSignposts
    )
    let selectedMode = mode
    let startEnv = DeviceEnvironment.captureOnMainActor()

    activeTask = Task { [weak self] in
      guard let self else { return }
      switch selectedMode {
      case .headlessParserAndApply:
        await self.executeHeadless(config: config, options: runOptions, environment: startEnv)
      case .liveSwiftUIRender:
        await self.executeLiveRender(config: config, options: runOptions, environment: startEnv)
      }
    }
  }

  public func cancelBenchmark() {
    activeTask?.cancel()
    activeTask = nil
    _ = frameMonitor.stop()
    isRunning = false
  }

  public func resetView() {
    cancelBenchmark()
    snapshot = AnswerSnapshot()
    lastResult = nil
    lastError = nil
    progress = 0
    statusMessage = "Cleared snapshot."
  }

  public func exportedJSON() -> String {
    guard let result = lastResult else { return "" }
    return (try? BenchmarkResultExporter.encodeJSON(result)) ?? ""
  }

  public func exportedMarkdown() -> String {
    guard let result = lastResult else { return "" }
    return BenchmarkResultExporter.renderMarkdownSummary(result)
  }

  private func executeHeadless(
    config: BenchmarkWorkloadConfig,
    options: BenchmarkRunOptions,
    environment: DeviceEnvironment
  ) async {
    statusMessage = "Running headless parser + apply benchmark..."
    snapshot = AnswerSnapshot()

    do {
      let result: BenchmarkResult = try await Self.runHeadlessOffMain(
        config: config,
        options: options,
        environment: environment
      )
      guard !Task.isCancelled else { return }
      self.lastResult = result
      self.progress = 1.0
      self.isRunning = false
      self.statusMessage = result.verification.passed
        ? "Headless run complete (verified)."
        : "Headless run finished with verification mismatch."
    } catch is CancellationError {
      self.isRunning = false
      self.statusMessage = "Cancelled."
    } catch {
      guard !Task.isCancelled else { return }
      self.lastError = error.localizedDescription
      self.isRunning = false
      self.statusMessage = "Benchmark failed."
    }
  }

  private final class HeadlessCancelFlag: @unchecked Sendable {
    private let lock = NSLock()
    private var cancelled = false

    func cancel() {
      lock.lock()
      cancelled = true
      lock.unlock()
    }

    var isCancelled: Bool {
      lock.lock()
      let value = cancelled
      lock.unlock()
      return value
    }
  }

  private nonisolated static func runHeadlessOffMain(
    config: BenchmarkWorkloadConfig,
    options: BenchmarkRunOptions,
    environment: DeviceEnvironment
  ) async throws -> BenchmarkResult {
    let flag = HeadlessCancelFlag()
    return try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { continuation in
        DispatchQueue.global(qos: .userInitiated).async {
          do {
            let result = try PhoneBenchmarkRunner.runHeadless(
              config: config,
              options: options,
              environment: environment,
              isCancelled: { flag.isCancelled }
            )
            continuation.resume(returning: result)
          } catch {
            continuation.resume(throwing: error)
          }
        }
      }
    } onCancel: {
      flag.cancel()
    }
  }

  private func executeLiveRender(
    config: BenchmarkWorkloadConfig,
    options: BenchmarkRunOptions,
    environment: DeviceEnvironment
  ) async {
    statusMessage = "Streaming live into SwiftUI view..."
    let workload = BenchmarkWorkloadGenerator.generate(config)
    let chunks = WorkloadChunker.chunks(of: workload.markdown, chunkSize: options.chunkSize)
    let docOptions = AnswerDocumentOptions(changeVersion: config.changeVersion.answerChangeVersion)

    #if canImport(os)
    let signposter = OSSignposter(
      subsystem: PhoneBenchmarkRunner.signpostSubsystem,
      category: PhoneBenchmarkRunner.signpostCategory
    )
    let streamInterval = signposter.beginInterval("LiveSwiftUIStream")
    #endif

    let baselineBytes = ProcessMemorySampler.physicalFootprintBytes()
    var peakBytes = baselineBytes
    var postStreamBytes: UInt64?

    let clock = ContinuousClock()
    var parseSamplesMs: [Double] = []
    var applySamplesMs: [Double] = []
    parseSamplesMs.reserveCapacity(chunks.count)
    applySamplesMs.reserveCapacity(chunks.count)

    snapshot = AnswerSnapshot()
    frameMonitor.start()

    var document = AnswerDocument(options: docOptions)
    var totalOps = 0
    // Yield to SwiftUI layout/render periodically so real frames render while streaming.
    let chunksPerFrameYield = options.chunkSize == 1 ? 64 : (options.chunkSize <= 16 ? 8 : 2)

    do {
      let wallStart = clock.now
      for (index, chunk) in chunks.enumerated() {
        if Task.isCancelled {
          _ = frameMonitor.stop()
          #if canImport(os)
          signposter.endInterval("LiveSwiftUIStream", streamInterval)
          #endif
          isRunning = false
          statusMessage = "Cancelled."
          return
        }

        let parseStart = clock.now
        let change = try document.append(chunk)
        parseSamplesMs.append(BenchmarkClock.milliseconds(from: clock.now - parseStart))
        totalOps += change.ops.count

        let applyStart = clock.now
        try snapshot.apply(change)
        applySamplesMs.append(BenchmarkClock.milliseconds(from: clock.now - applyStart))

        if (index + 1) % options.memorySampleStride == 0 {
          if let sample = ProcessMemorySampler.physicalFootprintBytes() {
            if let currentPeak = peakBytes {
              if sample > currentPeak { peakBytes = sample }
            } else {
              peakBytes = sample
            }
          }
        }

        if (index + 1) % chunksPerFrameYield == 0 {
          progress = Double(index + 1) / Double(max(1, chunks.count))
          await Task.yield()
        }
      }

      let finishParseStart = clock.now
      let finishChange = document.finish()
      let parseFinishMs = BenchmarkClock.milliseconds(from: clock.now - finishParseStart)
      totalOps += finishChange.ops.count

      let finishApplyStart = clock.now
      try snapshot.apply(finishChange)
      let applyFinishMs = BenchmarkClock.milliseconds(from: clock.now - finishApplyStart)

      // Allow one final render turn before stopping display-link sampling.
      progress = 1.0
      await Task.yield()

      let totalWallMs = BenchmarkClock.milliseconds(from: clock.now - wallStart)
      let frameMetrics = frameMonitor.stop()

      #if canImport(os)
      signposter.endInterval("LiveSwiftUIStream", streamInterval)
      #endif

      postStreamBytes = ProcessMemorySampler.physicalFootprintBytes()
      if let post = postStreamBytes {
        if let currentPeak = peakBytes {
          if post > currentPeak { peakBytes = post }
        } else {
          peakBytes = post
        }
      }

      let verification = try VerificationSummary.verify(
        workload: workload,
        documentSnapshot: document.snapshot,
        receiverSnapshot: snapshot,
        totalChangeOps: totalOps,
        options: docOptions
      )

      // Live view retains `snapshot` so the user can scroll the wide table after completion;
      // therefore `afterReleaseBytes` is recorded as `nil` in live mode (only headless releases).
      let memory = MemoryReport(
        baselineBytes: baselineBytes,
        peakBytes: peakBytes,
        postStreamBytes: postStreamBytes,
        afterReleaseBytes: nil
      )
      let timing = BenchmarkTimingReport(
        totalWallMs: totalWallMs,
        parseAppend: LatencySummary(samplesMs: parseSamplesMs),
        parseFinishMs: parseFinishMs,
        applyChange: LatencySummary(samplesMs: applySamplesMs),
        applyFinishMs: applyFinishMs,
        frameMetrics: frameMetrics
      )

      let formatter = ISO8601DateFormatter()
      formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]

      lastResult = BenchmarkResult(
        recordedAtISO8601: formatter.string(from: Date()),
        mode: .liveSwiftUIRender,
        chunkSize: options.chunkSize,
        workloadConfig: config,
        workloadUTF16Units: workload.utf16Length,
        workloadUTF8Bytes: workload.utf8ByteCount,
        environment: environment,
        thermalStateAfter: DeviceEnvironment.currentThermalStateLabel(),
        timing: timing,
        memory: memory,
        verification: verification
      )
      isRunning = false
      statusMessage = verification.passed
        ? "Live render complete (verified). Scroll table horizontally to inspect."
        : "Live render finished with verification mismatch."
    } catch {
      _ = frameMonitor.stop()
      #if canImport(os)
      signposter.endInterval("LiveSwiftUIStream", streamInterval)
      #endif
      lastError = error.localizedDescription
      isRunning = false
      statusMessage = "Live render failed."
    }
  }
}
#endif
