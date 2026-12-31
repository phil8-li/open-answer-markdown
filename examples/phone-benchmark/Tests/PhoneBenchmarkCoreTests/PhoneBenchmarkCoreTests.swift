import AnswerMarkdown
import Foundation
import PhoneBenchmarkCore
import XCTest

final class PhoneBenchmarkCoreTests: XCTestCase {
  func testWorkloadGeneratorIsDeterministic() {
    let config = BenchmarkWorkloadConfig(
      seed: 42,
      tableColumns: 12,
      tableRows: 40,
      proseParagraphsBefore: 3,
      proseParagraphsAfter: 2,
      listItems: 6,
      codeLines: 12,
      includeFormula: true,
      changeVersion: .v2
    )
    let first = BenchmarkWorkloadGenerator.generate(config)
    let second = BenchmarkWorkloadGenerator.generate(config)
    XCTAssertEqual(first, second)
    XCTAssertEqual(first.expectedTableColumns, 12)
    XCTAssertEqual(first.expectedTableRows, 40)
    XCTAssertGreaterThan(first.utf16Length, 1000)

    var otherConfig = config
    otherConfig.seed = 43
    let other = BenchmarkWorkloadGenerator.generate(otherConfig)
    XCTAssertNotEqual(first.markdown, other.markdown)
  }

  func testWorkloadChunkerPreservesExactTextAcrossStandardSizes() {
    let workload = BenchmarkWorkloadGenerator.generate(.compact)
    for size in WorkloadChunker.standardChunkSizes {
      let pieces = WorkloadChunker.chunks(of: workload.markdown, chunkSize: size)
      XCTAssertFalse(pieces.isEmpty)
      XCTAssertTrue(pieces.allSatisfy { !$0.isEmpty && $0.count <= size })
      XCTAssertEqual(pieces.joined(), workload.markdown)
    }
  }

  func testLatencySummaryStatisticsAccuracy() {
    let small = LatencySummary(samplesMs: [5.0, 1.0, 3.0, 2.0, 4.0])
    XCTAssertEqual(small.count, 5)
    XCTAssertEqual(small.minMs, 1.0, accuracy: 1e-9)
    XCTAssertEqual(small.medianMs, 3.0, accuracy: 1e-9)
    XCTAssertEqual(small.maxMs, 5.0, accuracy: 1e-9)
    XCTAssertEqual(small.totalMs, 15.0, accuracy: 1e-9)
    XCTAssertNil(small.p95Ms, "p95 should be omitted when fewer than 20 samples exist")

    let even = LatencySummary(samplesMs: [10.0, 2.0, 8.0, 4.0])
    XCTAssertEqual(even.medianMs, 6.0, accuracy: 1e-9)

    let twenty = LatencySummary(samplesMs: (1...20).map(Double.init))
    XCTAssertEqual(twenty.count, 20)
    XCTAssertEqual(twenty.medianMs, 10.5, accuracy: 1e-9)
    XCTAssertEqual(twenty.p95Ms ?? -1, 19.0, accuracy: 1e-9)
  }

  func testHeadlessBenchmarkMatchesFullParseAndCapturesRealMetrics() throws {
    for version in BenchmarkChangeVersion.allCases {
      var config = BenchmarkWorkloadConfig.compact
      config.changeVersion = version

      for chunkSize in [16, 64] {
        let result = try PhoneBenchmarkRunner.runHeadless(
          config: config,
          options: BenchmarkRunOptions(chunkSize: chunkSize, emitDetailedSignposts: false, memorySampleStride: 8)
        )
        XCTAssertEqual(result.schemaVersion, BenchmarkResult.currentSchemaVersion)
        XCTAssertEqual(result.mode, .headlessParserAndApply)
        XCTAssertEqual(result.chunkSize, chunkSize)
        XCTAssertTrue(result.verification.passed)
        XCTAssertTrue(result.verification.matchesFullParse)
        XCTAssertTrue(result.verification.receiverMatchesDocument)
        XCTAssertEqual(result.verification.widestTableColumns, config.tableColumns)
        XCTAssertEqual(result.verification.widestTableRows, config.tableRows)
        XCTAssertEqual(result.verification.nodeCount, result.verification.settledNodeCount)
        XCTAssertGreaterThanOrEqual(result.timing.parseAppend.count, 20)
        XCTAssertEqual(result.timing.parseAppend.count, result.timing.applyChange.count)
        XCTAssertNotNil(result.timing.parseAppend.p95Ms)
        XCTAssertNotNil(result.timing.applyChange.p95Ms)
        XCTAssertGreaterThanOrEqual(result.timing.totalWallMs, 0)
        XCTAssertGreaterThanOrEqual(result.timing.parseFinishMs, 0)
        XCTAssertGreaterThanOrEqual(result.timing.applyFinishMs, 0)
        XCTAssertNil(result.timing.frameMetrics)

        #if canImport(Darwin)
        XCTAssertNotNil(result.memory.baselineBytes)
        XCTAssertNotNil(result.memory.peakBytes)
        XCTAssertNotNil(result.memory.postStreamBytes)
        XCTAssertNotNil(result.memory.afterReleaseBytes)
        XCTAssertGreaterThan(result.memory.peakBytes ?? 0, 0)
        XCTAssertGreaterThanOrEqual(result.memory.peakBytes ?? 0, result.memory.baselineBytes ?? 0)
        #endif
      }
    }
  }

  func testSingleCharacterChunkingMaintainsExactParity() throws {
    let config = BenchmarkWorkloadConfig(
      seed: 99,
      tableColumns: 10,
      tableRows: 12,
      proseParagraphsBefore: 1,
      proseParagraphsAfter: 1,
      listItems: 3,
      codeLines: 6,
      includeFormula: true,
      changeVersion: .v2
    )
    let result = try PhoneBenchmarkRunner.runHeadless(
      config: config,
      options: BenchmarkRunOptions(chunkSize: 1, emitDetailedSignposts: false, memorySampleStride: 64)
    )
    XCTAssertTrue(result.verification.passed)
    XCTAssertEqual(result.verification.widestTableColumns, 10)
    XCTAssertEqual(result.verification.widestTableRows, 12)
    XCTAssertGreaterThan(result.timing.parseAppend.count, 1000)
    XCTAssertNotNil(result.timing.parseAppend.p95Ms)
  }

  func testResultExporterRoundTripsPrivacySafeJSONAndMarkdown() throws {
    let config = BenchmarkWorkloadConfig.compact
    let result = try PhoneBenchmarkRunner.runHeadless(
      config: config,
      options: BenchmarkRunOptions(chunkSize: 64)
    )

    let jsonString = try BenchmarkResultExporter.encodeJSON(result)
    let jsonData = try XCTUnwrap(jsonString.data(using: .utf8))
    let decoded = try JSONDecoder().decode(BenchmarkResult.self, from: jsonData)
    XCTAssertEqual(decoded, result)

    // Privacy check: environment records model/OS/build/thermal/battery only, never names or IDs.
    XCTAssertFalse(jsonString.contains("identifierForVendor"))
    XCTAssertFalse(jsonString.contains("deviceName"))
    XCTAssertTrue(jsonString.contains("\"deviceModel\""))
    XCTAssertTrue(jsonString.contains("\"thermalState\""))
    XCTAssertTrue(jsonString.contains("\"energyMeasurementNote\""))

    let markdown = BenchmarkResultExporter.renderMarkdownSummary(result)
    XCTAssertTrue(markdown.contains("Not measured in-process"))
    XCTAssertTrue(markdown.contains("phys_footprint"))
    XCTAssertTrue(markdown.contains("PASS"))
  }

  func testPhysicalIOSDeviceGateExcludesMacCatalystAndIOSAppOnMac() {
    XCTAssertTrue(
      DeviceEnvironment.evaluatePhysicalIOSDevice(
        isIOSDeviceTarget: true,
        isMacCatalystApp: false,
        isiOSAppOnMac: false
      )
    )
    XCTAssertFalse(
      DeviceEnvironment.evaluatePhysicalIOSDevice(
        isIOSDeviceTarget: true,
        isMacCatalystApp: true,
        isiOSAppOnMac: false
      )
    )
    XCTAssertFalse(
      DeviceEnvironment.evaluatePhysicalIOSDevice(
        isIOSDeviceTarget: true,
        isMacCatalystApp: false,
        isiOSAppOnMac: true
      )
    )
    XCTAssertFalse(
      DeviceEnvironment.evaluatePhysicalIOSDevice(
        isIOSDeviceTarget: false,
        isMacCatalystApp: false,
        isiOSAppOnMac: false
      )
    )
    #if os(macOS) || targetEnvironment(simulator) || targetEnvironment(macCatalyst)
    XCTAssertFalse(DeviceEnvironment.captureHeadless().isPhysicalIOSDevice)
    #endif
  }

  func testHeadlessBenchmarkRespectsCancellation() {
    XCTAssertThrowsError(
      try PhoneBenchmarkRunner.runHeadless(
        config: .compact,
        options: BenchmarkRunOptions(chunkSize: 16),
        isCancelled: { true }
      )
    ) { error in
      XCTAssertTrue(error is CancellationError)
    }
  }

  func testFrameTimingMetricsReportsMeasuredRefreshRateAlongsideReportedMaxFPS() throws {
    // 120 Hz ProMotion screen whose CADisplayLink ran at 60 Hz (e.g. capped or Low Power Mode).
    let sixtyHzBudget = 1000.0 / 60.0
    let cappedIntervals = Array(repeating: sixtyHzBudget, count: 59) + [30.0]
    let cappedBudgets = Array(repeating: sixtyHzBudget, count: 60)
    let capped = try XCTUnwrap(
      FrameTimingMetrics.summarize(
        reportedMaxFPS: 120,
        frameIntervalsMs: cappedIntervals,
        scheduledBudgetsMs: cappedBudgets
      )
    )
    XCTAssertEqual(capped.reportedMaxFPS, 120)
    XCTAssertEqual(capped.framesObserved, 60)
    XCTAssertEqual(capped.lateFrames, 1)
    XCTAssertEqual(capped.worstFrameMs, 30.0, accuracy: 1e-6)
    XCTAssertEqual(capped.targetFrameBudgetMs, sixtyHzBudget, accuracy: 1e-6)
    XCTAssertLessThan(capped.measuredRefreshHz, 61.0)
    XCTAssertGreaterThan(capped.measuredRefreshHz, 58.0)

    // True 120 Hz ProMotion CADisplayLink (8.333 ms cadence): a 15 ms frame is > 1.5x (12.5 ms) and counts as late.
    let proMotionBudget = 1000.0 / 120.0
    let proIntervals = Array(repeating: proMotionBudget, count: 119) + [15.0]
    let proBudgets = Array(repeating: proMotionBudget, count: 120)
    let pro = try XCTUnwrap(
      FrameTimingMetrics.summarize(
        reportedMaxFPS: 120,
        frameIntervalsMs: proIntervals,
        scheduledBudgetsMs: proBudgets
      )
    )
    XCTAssertEqual(pro.reportedMaxFPS, 120)
    XCTAssertEqual(pro.lateFrames, 1)
    XCTAssertEqual(pro.targetFrameBudgetMs, proMotionBudget, accuracy: 1e-6)
    XCTAssertGreaterThan(pro.measuredRefreshHz, 115.0)
    XCTAssertLessThan(pro.measuredRefreshHz, 121.0)

    // JSON & Markdown export must include both measuredRefreshHz and reportedMaxFPS (never "@ 120 Hz" for a 60 Hz link).
    let base = try PhoneBenchmarkRunner.runHeadless(
      config: .compact,
      options: BenchmarkRunOptions(chunkSize: 64)
    )
    let liveTiming = BenchmarkTimingReport(
      totalWallMs: base.timing.totalWallMs,
      parseAppend: base.timing.parseAppend,
      parseFinishMs: base.timing.parseFinishMs,
      applyChange: base.timing.applyChange,
      applyFinishMs: base.timing.applyFinishMs,
      frameMetrics: capped
    )
    let liveResult = BenchmarkResult(
      recordedAtISO8601: base.recordedAtISO8601,
      mode: .liveSwiftUIRender,
      chunkSize: base.chunkSize,
      workloadConfig: base.workloadConfig,
      workloadUTF16Units: base.workloadUTF16Units,
      workloadUTF8Bytes: base.workloadUTF8Bytes,
      environment: base.environment,
      thermalStateAfter: base.thermalStateAfter,
      timing: liveTiming,
      memory: base.memory,
      verification: base.verification
    )
    let json = try BenchmarkResultExporter.encodeJSON(liveResult)
    XCTAssertTrue(json.contains("\"measuredRefreshHz\""))
    XCTAssertTrue(json.contains("\"reportedMaxFPS\""))
    let decoded = try JSONDecoder().decode(BenchmarkResult.self, from: Data(json.utf8))
    XCTAssertEqual(decoded.timing.frameMetrics, capped)

    let markdown = BenchmarkResultExporter.renderMarkdownSummary(liveResult)
    XCTAssertTrue(markdown.contains("measured 59.2 Hz, screen max 120 Hz"), markdown)
    XCTAssertFalse(markdown.contains("@ 120 Hz"))
  }
}
