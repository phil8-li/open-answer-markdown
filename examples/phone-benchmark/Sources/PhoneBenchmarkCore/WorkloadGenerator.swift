import AnswerMarkdown
import Foundation

/// Serializable selection of change wire version for benchmark runs.
public enum BenchmarkChangeVersion: Int, CaseIterable, Codable, Equatable, Hashable, Sendable {
  case v1 = 1
  case v2 = 2

  public var answerChangeVersion: AnswerChangeVersion {
    switch self {
    case .v1: return .v1
    case .v2: return .v2
    }
  }

  public var displayName: String {
    switch self {
    case .v1: return "Change v1"
    case .v2: return "Change v2"
    }
  }
}

/// Configuration for the deterministic synthetic long-answer + wide-table workload.
public struct BenchmarkWorkloadConfig: Codable, Equatable, Hashable, Sendable {
  public var seed: UInt64
  public var tableColumns: Int
  public var tableRows: Int
  public var proseParagraphsBefore: Int
  public var proseParagraphsAfter: Int
  public var listItems: Int
  public var codeLines: Int
  public var includeFormula: Bool
  public var changeVersion: BenchmarkChangeVersion

  public init(
    seed: UInt64 = 20260401,
    tableColumns: Int = 12,
    tableRows: Int = 300,
    proseParagraphsBefore: Int = 4,
    proseParagraphsAfter: Int = 3,
    listItems: Int = 12,
    codeLines: Int = 24,
    includeFormula: Bool = true,
    changeVersion: BenchmarkChangeVersion = .v2
  ) {
    self.seed = seed
    self.tableColumns = max(2, tableColumns)
    self.tableRows = max(1, tableRows)
    self.proseParagraphsBefore = max(0, proseParagraphsBefore)
    self.proseParagraphsAfter = max(0, proseParagraphsAfter)
    self.listItems = max(0, listItems)
    self.codeLines = max(0, codeLines)
    self.includeFormula = includeFormula
    self.changeVersion = changeVersion
  }

  /// Small smoke preset suitable for quick verification and 1-char chunking checks.
  public static let compact = BenchmarkWorkloadConfig(
    seed: 20260401,
    tableColumns: 8,
    tableRows: 60,
    proseParagraphsBefore: 2,
    proseParagraphsAfter: 2,
    listItems: 6,
    codeLines: 12,
    includeFormula: true,
    changeVersion: .v2
  )

  /// Default real-phone benchmark preset: a long answer with a 12-column, 300-row table.
  public static let standard = BenchmarkWorkloadConfig(
    seed: 20260401,
    tableColumns: 12,
    tableRows: 300,
    proseParagraphsBefore: 4,
    proseParagraphsAfter: 3,
    listItems: 12,
    codeLines: 24,
    includeFormula: true,
    changeVersion: .v2
  )

  /// Stress preset for wide horizontal scroll and sustained memory pressure on phones.
  public static let heavy = BenchmarkWorkloadConfig(
    seed: 20260401,
    tableColumns: 16,
    tableRows: 600,
    proseParagraphsBefore: 6,
    proseParagraphsAfter: 4,
    listItems: 20,
    codeLines: 40,
    includeFormula: true,
    changeVersion: .v2
  )
}

/// Output of the deterministic synthetic workload generator.
public struct GeneratedWorkload: Equatable, Sendable {
  public let config: BenchmarkWorkloadConfig
  public let markdown: String
  public let utf16Length: Int
  public let utf8ByteCount: Int
  public let expectedTableColumns: Int
  public let expectedTableRows: Int

  public init(
    config: BenchmarkWorkloadConfig,
    markdown: String,
    expectedTableColumns: Int,
    expectedTableRows: Int
  ) {
    self.config = config
    self.markdown = markdown
    self.utf16Length = markdown.utf16.count
    self.utf8ByteCount = markdown.utf8.count
    self.expectedTableColumns = expectedTableColumns
    self.expectedTableRows = expectedTableRows
  }
}

/// Deterministic SplitMix64 generator so synthetic inputs are identical on every platform.
struct DeterministicPRNG: Sendable {
  private var state: UInt64

  init(seed: UInt64) {
    self.state = seed == 0 ? 0x9E3779B97F4A7C15 : seed
  }

  mutating func nextUInt64() -> UInt64 {
    state &+= 0x9E3779B97F4A7C15
    var z = state
    z = (z ^ (z >> 30)) &* 0xBF58476D1CE4E5B9
    z = (z ^ (z >> 27)) &* 0x94D049BB133111EB
    return z ^ (z >> 31)
  }

  mutating func nextInt(upperBound: Int) -> Int {
    precondition(upperBound > 0, "upperBound must be positive")
    return Int(nextUInt64() % UInt64(upperBound))
  }
}

/// Generates a deterministic, synthetic long answer containing prose, lists, a wide multi-column
/// Markdown table, code, and optional formula/callout blocks.
public enum BenchmarkWorkloadGenerator {
  private static let columnNames = [
    "Region", "Cluster", "Tier", "P50 (ms)", "P95 (ms)", "P99 (ms)",
    "Throughput", "Error Rate", "CPU (%)", "Memory (MB)", "Cache Hit", "Status",
    "Queue Depth", "Retries", "Batch Size", "Notes", "Zone", "Shard",
  ]

  private static let regions = [
    "us-east", "us-west", "eu-central", "eu-west", "ap-northeast", "ap-southeast",
  ]

  private static let tiers = ["edge", "core", "archive", "realtime"]

  private static let statuses = ["nominal", "elevated", "watch", "rebalancing"]

  private static let proseTopics = [
    "Incremental block parsing keeps settled nodes immutable while new tokens arrive at the tail.",
    "Wide comparison tables challenge mobile layout because horizontal scrolling must stay independent of vertical list recycling.",
    "Stable node keys allow list views to retain off-screen row state without rebuilding earlier sections of the answer.",
    "Version 2 changes send only newly appended cell text instead of repeating completed cells on every streaming tick.",
    "Bounded memory matters on handheld devices where background processes are terminated quickly under footprint pressure.",
    "Synthetic datasets keep benchmark comparisons repeatable across operating system releases and hardware generations.",
  ]

  public static func generate(_ config: BenchmarkWorkloadConfig = .standard) -> GeneratedWorkload {
    var rng = DeterministicPRNG(seed: config.seed)
    var sections: [String] = []
    sections.reserveCapacity(16)

    sections.append("# Regional Latency and Capacity Summary")

    if config.proseParagraphsBefore > 0 {
      for i in 0..<config.proseParagraphsBefore {
        let primary = proseTopics[(i + rng.nextInt(upperBound: proseTopics.count)) % proseTopics.count]
        let secondary = proseTopics[(i + 2 + rng.nextInt(upperBound: proseTopics.count)) % proseTopics.count]
        let citation = (i % 3) + 1
        let line =
          "**Section \(i + 1).** \(primary) \(secondary) " +
          "See synthetic trace `trace-\(1000 + i)` and reference [\(citation)] for baseline context."
        sections.append(line)
      }
    }

    sections.append(
      "> [!NOTE] Synthetic benchmark input generated from seed `\(config.seed)`. " +
      "Values are deterministic test data, not production telemetry."
    )

    if config.listItems > 0 {
      sections.append("## Key Findings")
      var listLines: [String] = []
      listLines.reserveCapacity(config.listItems)
      for i in 0..<config.listItems {
        let checked = (i % 3 == 0) ? "x" : " "
        let region = regions[rng.nextInt(upperBound: regions.count)]
        let metric = 12 + rng.nextInt(upperBound: 88)
        listLines.append(
          "- [\(checked)] **\(region)** maintained `\(metric).\(rng.nextInt(upperBound: 10))%` " +
          "headroom across *streaming* ingestion batches."
        )
      }
      sections.append(listLines.joined(separator: "\n"))
    }

    if config.includeFormula {
      sections.append("## Throughput Model")
      sections.append(
        "The steady-state update budget follows \\(T_{\\text{frame}} = \\frac{1000}{f_{\\text{refresh}}}\\) " +
        "milliseconds per frame, with reserve margin for layout and rasterization."
      )
      sections.append(
        """
        ```math
        \\text{budget}_{\\text{parse}} = T_{\\text{frame}} - (T_{\\text{layout}} + T_{\\text{render}})
        ```
        """
      )
    }

    sections.append("## Wide Comparison Table (\(config.tableColumns) Columns x \(config.tableRows) Rows)")
    sections.append(buildWideTable(columns: config.tableColumns, rows: config.tableRows, rng: &rng))

    if config.codeLines > 0 {
      sections.append("## Streaming Consumer Pattern")
      var codeBody: [String] = []
      codeBody.reserveCapacity(config.codeLines)
      codeBody.append("var document = AnswerDocument(options: AnswerDocumentOptions(changeVersion: .v2))")
      codeBody.append("var receiver = AnswerSnapshot()")
      for i in 0..<max(0, config.codeLines - 4) {
        let chunkLen = (i % 3 == 0) ? 16 : 64
        codeBody.append("let delta\(i) = try document.append(chunkStream[\(i)]) // \(chunkLen)-char synthetic step")
      }
      codeBody.append("let closing = document.finish()")
      codeBody.append("try receiver.apply(closing)")
      sections.append("```swift\n" + codeBody.joined(separator: "\n") + "\n```")
    }

    if config.proseParagraphsAfter > 0 {
      sections.append("## Closing Notes")
      for i in 0..<config.proseParagraphsAfter {
        let sentence = proseTopics[(i + 1 + rng.nextInt(upperBound: proseTopics.count)) % proseTopics.count]
        sections.append(
          "Observation \(i + 1): \(sentence) " +
          "Check [documentation](https://example.invalid/benchmark/\(i + 1)) after recording device traces."
        )
      }
    }

    let markdown = sections.joined(separator: "\n\n") + "\n"
    return GeneratedWorkload(
      config: config,
      markdown: markdown,
      expectedTableColumns: config.tableColumns,
      expectedTableRows: config.tableRows
    )
  }

  private static func buildWideTable(
    columns: Int,
    rows: Int,
    rng: inout DeterministicPRNG
  ) -> String {
    var headers: [String] = []
    headers.reserveCapacity(columns)
    for col in 0..<columns {
      if col < columnNames.count {
        headers.append(columnNames[col])
      } else {
        headers.append("Metric \(col + 1)")
      }
    }

    var lines: [String] = []
    lines.reserveCapacity(rows + 2)
    lines.append("| " + headers.joined(separator: " | ") + " |")
    lines.append("| " + Array(repeating: "---", count: columns).joined(separator: " | ") + " |")

    for row in 0..<rows {
      var cells: [String] = []
      cells.reserveCapacity(columns)
      let region = regions[row % regions.count]
      let tier = tiers[(row + rng.nextInt(upperBound: tiers.count)) % tiers.count]
      let status = statuses[rng.nextInt(upperBound: statuses.count)]

      for col in 0..<columns {
        switch col {
        case 0:
          cells.append("**\(region)**")
        case 1:
          cells.append("`c-\(String(format: "%04d", row + 1))`")
        case 2:
          cells.append(tier)
        case 3:
          cells.append("\(4 + rng.nextInt(upperBound: 18)).\(rng.nextInt(upperBound: 10))")
        case 4:
          cells.append("\(22 + rng.nextInt(upperBound: 45)).\(rng.nextInt(upperBound: 10))")
        case 5:
          cells.append("\(68 + rng.nextInt(upperBound: 90)).\(rng.nextInt(upperBound: 10))")
        case 6:
          cells.append("\(1200 + rng.nextInt(upperBound: 8800)) rps")
        case 7:
          cells.append("0.\(String(format: "%02d", rng.nextInt(upperBound: 40)))%")
        case 8:
          cells.append("\(18 + rng.nextInt(upperBound: 67))%")
        case 9:
          cells.append("\(256 + rng.nextInt(upperBound: 1792))")
        case 10:
          cells.append("\(84 + rng.nextInt(upperBound: 16)).\(rng.nextInt(upperBound: 10))%")
        case 11:
          cells.append(status)
        default:
          cells.append("v\(row + 1)-\(col + 1)-\(rng.nextInt(upperBound: 999))")
        }
      }
      lines.append("| " + cells.joined(separator: " | ") + " |")
    }

    return lines.joined(separator: "\n")
  }
}

/// Splits text into safe fixed-size Character chunks (never splitting a surrogate pair).
public enum WorkloadChunker {
  public static let standardChunkSizes: [Int] = [1, 16, 64]

  public static func chunks(of text: String, chunkSize: Int) -> [String] {
    let size = max(1, chunkSize)
    guard !text.isEmpty else { return [] }

    var result: [String] = []
    result.reserveCapacity((text.count + size - 1) / size)

    var start = text.startIndex
    while start < text.endIndex {
      let end = text.index(start, offsetBy: size, limitedBy: text.endIndex) ?? text.endIndex
      result.append(String(text[start..<end]))
      start = end
    }
    return result
  }
}
