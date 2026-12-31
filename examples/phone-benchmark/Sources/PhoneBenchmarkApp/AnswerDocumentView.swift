#if canImport(SwiftUI)
import AnswerMarkdown
import Foundation
import SwiftUI

/// Renders an `AnswerSnapshot` using stable `node.key` identity and `.equatable()` rows
/// so unchanged settled blocks avoid redundant SwiftUI body evaluation.
public struct AnswerDocumentView: View {
  public let snapshot: AnswerSnapshot

  @ScaledMetric(relativeTo: .body) private var blockSpacing: CGFloat = 12

  public init(snapshot: AnswerSnapshot) {
    self.snapshot = snapshot
  }

  public var body: some View {
    LazyVStack(alignment: .leading, spacing: blockSpacing) {
      ForEach(snapshot.nodes) { node in
        AnswerNodeRowView(node: node)
          .equatable()
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
  }
}

/// Equatable wrapper for a single `AnswerNode` so SwiftUI skips settled unchanged nodes.
struct AnswerNodeRowView: View, Equatable {
  let node: AnswerNode

  @ScaledMetric(relativeTo: .body) private var indentStep: CGFloat = 8
  @ScaledMetric(relativeTo: .body) private var cardPadding: CGFloat = 12

  nonisolated static func == (lhs: AnswerNodeRowView, rhs: AnswerNodeRowView) -> Bool {
    lhs.node == rhs.node
  }

  var body: some View {
    blockContent
      .padding(.leading, CGFloat(min(node.indent, 12)) * indentStep)
      .frame(maxWidth: .infinity, alignment: .leading)
  }

  @ViewBuilder
  private var blockContent: some View {
    switch node.block {
    case .heading(let level, let runs):
      Text(AnswerRunRenderer.attributedString(from: runs))
        .font(headingFont(for: level))
        .accessibilityAddTraits(.isHeader)

    case .paragraph(let runs):
      if case .footnotes(let notes) = readAnswerContent(node.block) {
        VStack(alignment: .leading, spacing: 6) {
          ForEach(Array(notes.enumerated()), id: \.offset) { _, note in
            HStack(alignment: .firstTextBaseline, spacing: 6) {
              Text("[\(note.id)]")
                .font(.caption.monospaced())
                .foregroundStyle(.secondary)
              Text(AnswerRunRenderer.attributedString(from: note.runs))
                .font(.footnote)
            }
          }
        }
      } else {
        Text(AnswerRunRenderer.attributedString(from: runs))
          .font(.body)
          .fixedSize(horizontal: false, vertical: true)
      }

    case .quote(let runs):
      if case .callout(let tone, let calloutRuns) = readAnswerContent(node.block) {
        calloutView(tone: tone, runs: calloutRuns)
      } else {
        HStack(alignment: .top, spacing: 10) {
          Rectangle()
            .fill(Color.secondary.opacity(0.45))
            .frame(width: 3)
          Text(AnswerRunRenderer.attributedString(from: runs))
            .font(.body)
            .foregroundStyle(.secondary)
        }
      }

    case .list(let ordered, let items):
      let depths = answerListDepths(node.marks.map(\.indent))
      VStack(alignment: .leading, spacing: 6) {
        ForEach(Array(items.enumerated()), id: \.offset) { index, itemRuns in
          let depth = index < depths.count ? depths[index] : 0
          let markNumber = index < node.marks.count ? node.marks[index].number : nil
          listItemView(
            ordered: ordered,
            index: index,
            markNumber: markNumber,
            depth: depth,
            runs: itemRuns
          )
        }
      }

    case .code(let text, let lang):
      codeBlockView(text: text, lang: lang)

    case .table(let header, let rows):
      WideTableBlockView(header: header, rows: rows, settled: node.settled)

    case .divider:
      Divider()

    case .options(let options):
      VStack(alignment: .leading, spacing: 6) {
        ForEach(Array(options.enumerated()), id: \.offset) { _, option in
          Label(option.label, systemImage: option.recommended ? "star.fill" : "circle")
            .font(.subheadline)
        }
      }

    case .insights(let items):
      VStack(alignment: .leading, spacing: 6) {
        ForEach(Array(items.enumerated()), id: \.offset) { _, item in
          HStack(alignment: .firstTextBaseline) {
            Text(item.label).font(.subheadline).foregroundStyle(.secondary)
            Spacer(minLength: 8)
            Text(item.value).font(.headline)
          }
        }
      }
      .padding(cardPadding)
      .background(semanticSurfaceBackground, in: RoundedRectangle(cornerRadius: 10))

    case .chart(let chart):
      VStack(alignment: .leading, spacing: 4) {
        Text(chart.title).font(.headline)
        Text("\(chart.kind) chart • \(chart.labels.count) labels • \(chart.series.count) series")
          .font(.caption)
          .foregroundStyle(.secondary)
      }
      .padding(cardPadding)
      .background(semanticSurfaceBackground, in: RoundedRectangle(cornerRadius: 10))

    case .tools(let tools):
      // Display-only: blocks are untrusted data and tool entries are never executed.
      VStack(alignment: .leading, spacing: 4) {
        ForEach(Array(tools.enumerated()), id: \.offset) { _, item in
          Label(item.target.map { "\(item.tool): \($0)" } ?? item.tool, systemImage: "wrench")
            .font(.caption.monospaced())
            .foregroundStyle(.secondary)
        }
      }

    case .context(let refs):
      Text("References: " + refs.joined(separator: ", "))
        .font(.caption)
        .foregroundStyle(.secondary)
    }
  }

  private func headingFont(for level: Int) -> Font {
    switch level {
    case 1: return .title2.bold()
    case 2: return .title3.weight(.semibold)
    default: return .headline
    }
  }

  private func calloutView(tone: AnswerContent.Tone, runs: [AnswerRun]) -> some View {
    HStack(alignment: .top, spacing: 10) {
      Image(systemName: symbol(for: tone))
        .foregroundStyle(color(for: tone))
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 4) {
        Text(tone.rawValue.capitalized)
          .font(.caption.weight(.semibold))
          .foregroundStyle(color(for: tone))
        Text(AnswerRunRenderer.attributedString(from: runs))
          .font(.subheadline)
      }
    }
    .padding(cardPadding)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(semanticSurfaceBackground, in: RoundedRectangle(cornerRadius: 10))
  }

  private func symbol(for tone: AnswerContent.Tone) -> String {
    switch tone {
    case .note: return "info.circle"
    case .tip: return "lightbulb"
    case .important: return "exclamationmark.bubble"
    case .warning: return "exclamationmark.triangle"
    case .caution: return "octagon"
    }
  }

  private func color(for tone: AnswerContent.Tone) -> Color {
    switch tone {
    case .note: return .accentColor
    case .tip: return .green
    case .important: return .purple
    case .warning: return .orange
    case .caution: return .red
    }
  }

  @ViewBuilder
  private func listItemView(
    ordered: Bool,
    index: Int,
    markNumber: Int?,
    depth: Int,
    runs: [AnswerRun]
  ) -> some View {
    let task = readTaskItem(runs)
    HStack(alignment: .firstTextBaseline, spacing: 8) {
      if let task {
        Image(systemName: task.checked ? "checkmark.square.fill" : "square")
          .foregroundStyle(task.checked ? Color.accentColor : Color.secondary)
          .accessibilityLabel(task.checked ? "Completed" : "Incomplete")
        Text(AnswerRunRenderer.attributedString(from: task.runs))
          .font(.body)
      } else {
        Text(ordered ? "\(markNumber ?? (index + 1))." : "•")
          .font(.body.monospacedDigit())
          .foregroundStyle(.secondary)
        Text(AnswerRunRenderer.attributedString(from: runs))
          .font(.body)
      }
    }
    .padding(.leading, CGFloat(min(depth, 6)) * 16)
  }

  private func codeBlockView(text: String, lang: String?) -> some View {
    VStack(alignment: .leading, spacing: 6) {
      if let lang, !lang.isEmpty {
        Text(lang.uppercased())
          .font(.caption2.weight(.semibold))
          .foregroundStyle(.secondary)
      }
      ScrollView(.horizontal, showsIndicators: true) {
        Text(text)
          .font(.footnote.monospaced())
          .textSelection(.enabled)
      }
    }
    .padding(cardPadding)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(semanticSurfaceBackground, in: RoundedRectangle(cornerRadius: 10))
  }

  private var semanticSurfaceBackground: Color {
    #if os(iOS)
    return Color(uiColor: .secondarySystemGroupedBackground)
    #else
    return Color.primary.opacity(0.05)
    #endif
  }
}

/// Horizontally scrollable wide Markdown table with Dynamic Type column scaling.
struct WideTableBlockView: View {
  let header: [[AnswerRun]]
  let rows: [[[AnswerRun]]]
  let settled: Bool

  @ScaledMetric(relativeTo: .footnote) private var minColumnWidth: CGFloat = 104
  @ScaledMetric(relativeTo: .footnote) private var cellPaddingH: CGFloat = 8
  @ScaledMetric(relativeTo: .footnote) private var cellPaddingV: CGFloat = 6

  var body: some View {
    VStack(alignment: .leading, spacing: 6) {
      HStack {
        Text("\(header.count) columns • \(rows.count) rows")
          .font(.caption)
          .foregroundStyle(.secondary)
        Spacer(minLength: 8)
        Text(settled ? "Settled" : "Streaming")
          .font(.caption2.weight(.medium))
          .foregroundStyle(settled ? Color.secondary : Color.accentColor)
      }

      ScrollView(.horizontal, showsIndicators: true) {
        LazyVStack(alignment: .leading, spacing: 0, pinnedViews: [.sectionHeaders]) {
          Section {
            ForEach(Array(rows.enumerated()), id: \.offset) { rowIndex, row in
              tableRow(cells: row, isHeader: false, shaded: rowIndex % 2 == 1)
            }
          } header: {
            tableRow(cells: header, isHeader: true, shaded: false)
          }
        }
      }
      .clipShape(RoundedRectangle(cornerRadius: 10))
      .overlay(
        RoundedRectangle(cornerRadius: 10)
          .stroke(Color.secondary.opacity(0.2), lineWidth: 1)
      )
    }
  }

  private func tableRow(cells: [[AnswerRun]], isHeader: Bool, shaded: Bool) -> some View {
    HStack(alignment: .top, spacing: 0) {
      ForEach(0..<max(header.count, cells.count), id: \.self) { colIndex in
        let runs: [AnswerRun] = colIndex < cells.count ? cells[colIndex] : []
        Text(AnswerRunRenderer.attributedString(from: runs))
          .font(isHeader ? .footnote.weight(.semibold) : .footnote.monospacedDigit())
          .frame(width: minColumnWidth, alignment: .leading)
          .padding(.horizontal, cellPaddingH)
          .padding(.vertical, cellPaddingV)
      }
    }
    .background(rowBackground(isHeader: isHeader, shaded: shaded))
    .overlay(alignment: .bottom) {
      Divider()
    }
  }

  private func rowBackground(isHeader: Bool, shaded: Bool) -> Color {
    if isHeader {
      #if os(iOS)
      return Color(uiColor: .tertiarySystemGroupedBackground)
      #else
      return Color.primary.opacity(0.08)
      #endif
    }
    if shaded {
      return Color.primary.opacity(0.03)
    }
    #if os(iOS)
    return Color(uiColor: .secondarySystemGroupedBackground)
    #else
    return Color.clear
    #endif
  }
}

/// Converts `AnswerRun` arrays into safe `AttributedString` values (only `http`/`https` links).
enum AnswerRunRenderer {
  static func attributedString(from runs: [AnswerRun]) -> AttributedString {
    var result = AttributedString()
    for item in readAnswerInline(runs) {
      switch item {
      case .run(let run):
        result.append(styledRun(run))
      case .citation(_, let run):
        var part = AttributedString(run.text)
        part.font = .caption.weight(.semibold)
        part.foregroundColor = .accentColor
        result.append(part)
      case .math(let source, _, _):
        var part = AttributedString(source)
        part.font = .body.monospaced()
        result.append(part)
      }
    }
    return result
  }

  private static func styledRun(_ run: AnswerRun) -> AttributedString {
    var part = AttributedString(run.text)
    if run.code {
      part.font = .footnote.monospaced()
    } else if run.bold && run.italic {
      part.inlinePresentationIntent = [.stronglyEmphasized, .emphasized]
    } else if run.bold {
      part.inlinePresentationIntent = .stronglyEmphasized
    } else if run.italic {
      part.inlinePresentationIntent = .emphasized
    }

    if let href = run.href, let url = safeURL(from: href) {
      part.link = url
    }
    return part
  }

  private static func safeURL(from raw: String) -> URL? {
    guard let url = URL(string: raw), let scheme = url.scheme?.lowercased() else {
      return nil
    }
    guard scheme == "https" || scheme == "http" else {
      return nil
    }
    return url
  }
}
#endif
