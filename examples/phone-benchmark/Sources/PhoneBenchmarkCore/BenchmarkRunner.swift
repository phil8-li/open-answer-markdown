import AnswerMarkdown
import Foundation
#if canImport(os)
import os
#endif

/// Distinguishes headless parser+apply runs from live SwiftUI rendering runs.
public enum BenchmarkMode: String, CaseIterable, Codable, Equatable, Hashable, Sendable {
  case headlessParserAndApply = "headless_parser_and_apply"
  case liveSwiftUIRender = "live_swiftui_render"

  public var displayName: String {
    switch self {
    case .headlessParserAndApply: return "Headless (Parser + Apply)"
    case .liveSwiftUIRender: return "Live SwiftUI Render"
    }
  }
}

/// Parity and structure verification computed outside the hot timing loop.
public struct VerificationSummary: Codable, Equatable, Sendable {
  public let matchesFullParse: Bool
  public let receiverMatchesDocument: Bool
  public let nodeCount: Int
  public let settledNodeCount: Int
  public let tableCount: Int
  public let widestTableColumns: Int
  public let widestTableRows: Int
  public let totalChangeOps: Int

  public var passed: Bool {
    matchesFullParse && receiverMatchesDocument && widestTableColumns > 0 && widestTableRows > 0
  }

  public init(
    matchesFullParse: Bool,
    receiverMatchesDocument: Bool,
    nodeCount: Int,
    settledNodeCount: Int,
    tableCount: Int,
    widestTableColumns: Int,
    widestTableRows: Int,
    totalChangeOps: Int
  ) {
    self.matchesFullParse = matchesFullParse
    self.receiverMatchesDocument = receiverMatchesDocument
    self.nodeCount = nodeCount
    self.settledNodeCount = settledNodeCount
    self.tableCount = tableCount
    self.widestTableColumns = widestTableColumns
    self.widestTableRows = widestTableRows
    self.totalChangeOps = totalChangeOps
  }

  public static func verify(
    workload: GeneratedWorkload,
    documentSnapshot: AnswerSnapshot,
    receiverSnapshot: AnswerSnapshot,
    totalChangeOps: Int,
    options: AnswerDocumentOptions
  ) throws -> VerificationSummary {
    let fullSnapshot = try parseAnswerDocument(workload.markdown, options: options)
    let matchesFullParse =
      documentSnapshot.nodes == fullSnapshot.nodes
      && documentSnapshot.finished == fullSnapshot.finished
      && documentSnapshot.withheld == fullSnapshot.withheld
    let receiverMatchesDocument = (receiverSnapshot == documentSnapshot)

    var tableCount = 0
    var widestColumns = 0
    var widestRows = 0
    var settledCount = 0

    for node in documentSnapshot.nodes {
      if node.settled {
        settledCount += 1
      }
      if case .table(let header, let rows) = node.block {
        tableCount += 1
        if header.count > widestColumns {
          widestColumns = header.count
        }
        if rows.count > widestRows {
          widestRows = rows.count
        }
      }
    }

    return VerificationSummary(
      matchesFullParse: matchesFullParse,
      receiverMatchesDocument: receiverMatchesDocument,
      nodeCount: documentSnapshot.nodes.count,
      settledNodeCount: settledCount,
      tableCount: tableCount,
      widestTableColumns: widestColumns,
      widestTableRows: widestRows,
      totalChangeOps: totalChangeOps
    )
  }
}

/// Complete, privacy-safe benchmark measurement record.
public struct BenchmarkResult: Codable, Equatable, Sendable {
  public static let currentSchemaVersion = 1
  public static let defaultEnergyNote =
    "Energy is not measured in-process. Capture Xcode Instruments Energy Log on an unplugged physical iPhone or inspect MetricKit MXMetricPayload."

  public let schemaVersion: Int
  public let recordedAtISO8601: String
  public let mode: BenchmarkMode
  public let chunkSize: Int
  public let workloadConfig: BenchmarkWorkloadConfig
  public let workloadUTF16Units: Int
  public let workloadUTF8Bytes: Int
  public let environment: DeviceEnvironment
  public let thermalStateAfter: String
  public let timing: BenchmarkTimingReport
  public let memory: MemoryReport
  public let verification: VerificationSummary
  public let energyMeasurementNote: String

  public init(
    schemaVersion: Int = BenchmarkResult.currentSchemaVersion,
    recordedAtISO8601: String,
    mode: BenchmarkMode,
    chunkSize: Int,
    workloadConfig: BenchmarkWorkloadConfig,
    workloadUTF16Units: Int,
    workloadUTF8Bytes: Int,
    environment: DeviceEnvironment,
    thermalStateAfter: String,
    timing: BenchmarkTimingReport,
    memory: MemoryReport,
    verification: VerificationSummary,
    energyMeasurementNote: String = BenchmarkResult.defaultEnergyNote
  ) {
    self.schemaVersion = schemaVersion
    self.recordedAtISO8601 = recordedAtISO8601
    self.mode = mode
    self.chunkSize = chunkSize
    self.workloadConfig = workloadConfig
    self.workloadUTF16Units = workloadUTF16Units
    self.workloadUTF8Bytes = workloadUTF8Bytes
    self.environment = environment
    self.thermalStateAfter = thermalStateAfter
    self.timing = timing
    self.memory = memory
    self.verification = verification
    self.energyMeasurementNote = energyMeasurementNote
  }
}

/// Options controlling how a headless benchmark run executes and emits signposts.
public struct BenchmarkRunOptions: Equatable, Sendable {
  public var chunkSize: Int
  public var emitDetailedSignposts: Bool
  public var memorySampleStride: Int

  public init(
    chunkSize: Int = 64,
    emitDetailedSignposts: Bool = false,
    memorySampleStride: Int = 32
  ) {
    self.chunkSize = max(1, chunkSize)
    self.emitDetailedSignposts = emitDetailedSignposts
    self.memorySampleStride = max(1, memorySampleStride)
  }
}

/// Executes deterministic headless benchmarks measuring `AnswerDocument` parse time,
/// receiver `AnswerSnapshot.apply` time, and Darwin `phys_footprint` memory usage.
public enum PhoneBenchmarkRunner {
  public static let signpostSubsystem = "org.openanswermarkdown.phone-benchmark"
  public static let signpostCategory = "PointsOfInterest"

  /// Runs the streaming benchmark in headless parser + receiver-apply mode.
  public static func runHeadless(
    config: BenchmarkWorkloadConfig = .standard,
    options: BenchmarkRunOptions = BenchmarkRunOptions(),
    environment: DeviceEnvironment? = nil,
    isCancelled: @Sendable () -> Bool = { false }
  ) throws -> BenchmarkResult {
    let workload = BenchmarkWorkloadGenerator.generate(config)
    return try runHeadless(
      workload: workload,
      options: options,
      environment: environment,
      isCancelled: isCancelled
    )
  }

  /// Runs the streaming benchmark on a pre-generated workload.
  public static func runHeadless(
    workload: GeneratedWorkload,
    options: BenchmarkRunOptions = BenchmarkRunOptions(),
    environment: DeviceEnvironment? = nil,
    isCancelled: @Sendable () -> Bool = { false }
  ) throws -> BenchmarkResult {
    let env = environment ?? DeviceEnvironment.captureHeadless()
    let chunks = WorkloadChunker.chunks(of: workload.markdown, chunkSize: options.chunkSize)
    let docOptions = AnswerDocumentOptions(changeVersion: workload.config.changeVersion.answerChangeVersion)

    #if canImport(os)
    let signposter = OSSignposter(subsystem: signpostSubsystem, category: signpostCategory)
    let runState = signposter.beginInterval("BenchmarkStream")
    #endif

    let baselineBytes = ProcessMemorySampler.physicalFootprintBytes()
    var peakBytes = baselineBytes
    var postStreamBytes: UInt64?

    let clock = ContinuousClock()
    var parseSamplesMs: [Double] = []
    var applySamplesMs: [Double] = []
    parseSamplesMs.reserveCapacity(chunks.count)
    applySamplesMs.reserveCapacity(chunks.count)

    var parseFinishMs: Double = 0
    var applyFinishMs: Double = 0
    var totalWallMs: Double = 0
    var verification: VerificationSummary

    do {
      var document = AnswerDocument(options: docOptions)
      var receiver = AnswerSnapshot()
      var totalOps = 0

      let wallStart = clock.now
      for (index, chunk) in chunks.enumerated() {
        if isCancelled() {
          #if canImport(os)
          signposter.endInterval("BenchmarkStream", runState)
          #endif
          throw CancellationError()
        }
        #if canImport(os)
        let parseState = options.emitDetailedSignposts ? signposter.beginInterval("ParseAppend") : nil
        #endif
        let parseStart = clock.now
        let change = try document.append(chunk)
        let parseDuration = clock.now - parseStart
        #if canImport(os)
        if let parseState { signposter.endInterval("ParseAppend", parseState) }
        #endif
        parseSamplesMs.append(BenchmarkClock.milliseconds(from: parseDuration))
        totalOps += change.ops.count

        #if canImport(os)
        let applyState = options.emitDetailedSignposts ? signposter.beginInterval("ApplyChange") : nil
        #endif
        let applyStart = clock.now
        try receiver.apply(change)
        let applyDuration = clock.now - applyStart
        #if canImport(os)
        if let applyState { signposter.endInterval("ApplyChange", applyState) }
        #endif
        applySamplesMs.append(BenchmarkClock.milliseconds(from: applyDuration))

        if (index + 1) % options.memorySampleStride == 0 {
          if let sample = ProcessMemorySampler.physicalFootprintBytes() {
            if let currentPeak = peakBytes {
              if sample > currentPeak { peakBytes = sample }
            } else {
              peakBytes = sample
            }
          }
        }
      }

      #if canImport(os)
      let finishState = signposter.beginInterval("ParseFinish")
      #endif
      let finishParseStart = clock.now
      let finishChange = document.finish()
      parseFinishMs = BenchmarkClock.milliseconds(from: clock.now - finishParseStart)
      totalOps += finishChange.ops.count

      let finishApplyStart = clock.now
      try receiver.apply(finishChange)
      applyFinishMs = BenchmarkClock.milliseconds(from: clock.now - finishApplyStart)
      #if canImport(os)
      signposter.endInterval("ParseFinish", finishState)
      #endif

      totalWallMs = BenchmarkClock.milliseconds(from: clock.now - wallStart)

      postStreamBytes = ProcessMemorySampler.physicalFootprintBytes()
      if let post = postStreamBytes {
        if let currentPeak = peakBytes {
          if post > currentPeak { peakBytes = post }
        } else {
          peakBytes = post
        }
      }

      if isCancelled() {
        #if canImport(os)
        signposter.endInterval("BenchmarkStream", runState)
        #endif
        throw CancellationError()
      }

      verification = try VerificationSummary.verify(
        workload: workload,
        documentSnapshot: document.snapshot,
        receiverSnapshot: receiver,
        totalChangeOps: totalOps,
        options: docOptions
      )
    }

    #if canImport(os)
    signposter.endInterval("BenchmarkStream", runState)
    #endif

    let afterReleaseBytes = ProcessMemorySampler.physicalFootprintBytes()
    let memory = MemoryReport(
      baselineBytes: baselineBytes,
      peakBytes: peakBytes,
      postStreamBytes: postStreamBytes,
      afterReleaseBytes: afterReleaseBytes
    )
    let timing = BenchmarkTimingReport(
      totalWallMs: totalWallMs,
      parseAppend: LatencySummary(samplesMs: parseSamplesMs),
      parseFinishMs: parseFinishMs,
      applyChange: LatencySummary(samplesMs: applySamplesMs),
      applyFinishMs: applyFinishMs,
      frameMetrics: nil
    )

    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]

    return BenchmarkResult(
      recordedAtISO8601: formatter.string(from: Date()),
      mode: .headlessParserAndApply,
      chunkSize: options.chunkSize,
      workloadConfig: workload.config,
      workloadUTF16Units: workload.utf16Length,
      workloadUTF8Bytes: workload.utf8ByteCount,
      environment: env,
      thermalStateAfter: DeviceEnvironment.currentThermalStateLabel(),
      timing: timing,
      memory: memory,
      verification: verification
    )
  }
}

/// Formats benchmark results as stable JSON or a copyable Markdown summary table.
public enum BenchmarkResultExporter {
  public static func encodeJSON(_ result: BenchmarkResult) throws -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
    let data = try encoder.encode(result)
    guard let text = String(data: data, encoding: .utf8) else {
      throw NSError(
        domain: "PhoneBenchmarkCore",
        code: 1,
        userInfo: [NSLocalizedDescriptionKey: "Failed to decode UTF-8 benchmark JSON"]
      )
    }
    return text
  }

  public static func renderMarkdownSummary(_ result: BenchmarkResult) -> String {
    let parseP95: String = result.timing.parseAppend.p95Ms.map { formatMs($0) } ?? "n/a (<20)"
    let applyP95: String = result.timing.applyChange.p95Ms.map { formatMs($0) } ?? "n/a (<20)"
    let baselineMB = formatBytesMB(result.memory.baselineBytes)
    let peakMB = formatBytesMB(result.memory.peakBytes)
    let afterReleaseMB = formatBytesMB(result.memory.afterReleaseBytes)
    let peakDeltaMB = formatSignedBytesMB(result.memory.peakDeltaBytes)
    let batterySummary: String
    if let state = result.environment.batteryState {
      if let pct = result.environment.batteryLevelPercent {
        batterySummary = "\(state) (\(pct)%)"
      } else {
        batterySummary = state
      }
    } else {
      batterySummary = "n/a"
    }

    var lines: [String] = []
    lines.append("### Phone Benchmark Run (\(result.mode.displayName))")
    lines.append("")
    lines.append("| Field | Value |")
    lines.append("| --- | --- |")
    lines.append("| Device model | `\(result.environment.deviceModel)` (physical iOS: \(result.environment.isPhysicalIOSDevice)) |")
    lines.append("| OS / Build | \(result.environment.operatingSystem) / `\(result.environment.buildMode)` |")
    lines.append("| Thermal (before -> after) | `\(result.environment.thermalState)` -> `\(result.thermalStateAfter)` (Low Power: \(result.environment.lowPowerModeEnabled)) |")
    lines.append("| Battery | \(batterySummary) |")
    lines.append("| Workload | \(result.workloadConfig.tableColumns) cols x \(result.workloadConfig.tableRows) rows, \(result.workloadUTF16Units) UTF-16 units, seed `\(result.workloadConfig.seed)`, `\(result.workloadConfig.changeVersion.displayName)` |")
    lines.append("| Chunk size / updates | \(result.chunkSize) chars / \(result.timing.parseAppend.count) appends |")
    lines.append("| Total wall time | \(formatMs(result.timing.totalWallMs)) ms |")
    lines.append("| Parse `append` median / p95 | \(formatMs(result.timing.parseAppend.medianMs)) / \(parseP95) ms |")
    lines.append("| Parse `finish` | \(formatMs(result.timing.parseFinishMs)) ms |")
    lines.append("| Receiver `apply` median / p95 | \(formatMs(result.timing.applyChange.medianMs)) / \(applyP95) ms |")
    lines.append("| Receiver `finish` apply | \(formatMs(result.timing.applyFinishMs)) ms |")
    if let frames = result.timing.frameMetrics {
      let pct = String(format: "%.1f%%", frames.lateFrameRatio * 100.0)
      let measuredHz = String(format: "%.1f", frames.measuredRefreshHz)
      lines.append(
        "| Late frames (measured \(measuredHz) Hz, screen max \(frames.reportedMaxFPS) Hz) | \(frames.lateFrames) / \(frames.framesObserved) (\(pct)), worst \(formatMs(frames.worstFrameMs)) ms |"
      )
    } else {
      lines.append("| Late frames | n/a (headless or non-display-link run) |")
    }
    lines.append("| `phys_footprint` base / peak / after release | \(baselineMB) / \(peakMB) / \(afterReleaseMB) (peak delta \(peakDeltaMB)) |")
    lines.append("| Verification | \(result.verification.passed ? "PASS" : "FAIL") (\(result.verification.nodeCount) nodes, \(result.verification.widestTableColumns)x\(result.verification.widestTableRows) table) |")
    lines.append("| Energy | Not measured in-process — record Xcode Instruments Energy Log separately |")
    return lines.joined(separator: "\n")
  }

  private static func formatMs(_ value: Double) -> String {
    String(format: "%.3f", value)
  }

  private static func formatBytesMB(_ bytes: UInt64?) -> String {
    guard let bytes else { return "n/a" }
    return String(format: "%.2f MiB", Double(bytes) / 1_048_576.0)
  }

  private static func formatSignedBytesMB(_ bytes: Int64?) -> String {
    guard let bytes else { return "n/a" }
    let sign = bytes >= 0 ? "+" : "-"
    let magnitude = Double(bytes == Int64.min ? UInt64(Int64.max) + 1 : UInt64(abs(bytes)))
    return String(format: "%@%.2f MiB", sign, magnitude / 1_048_576.0)
  }
}
