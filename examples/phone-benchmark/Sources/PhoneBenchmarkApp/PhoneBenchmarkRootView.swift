#if canImport(SwiftUI)
import AnswerMarkdown
import Foundation
import PhoneBenchmarkCore
import SwiftUI
#if os(iOS) && canImport(UIKit)
import UIKit
#elseif os(macOS) && canImport(AppKit)
import AppKit
#endif

/// Native Apple HIG root screen for running and exporting real-phone benchmarks.
public struct PhoneBenchmarkRootView: View {
  @StateObject private var model = BenchmarkSessionModel()

  @Environment(\.dynamicTypeSize) private var dynamicTypeSize
  @ScaledMetric(relativeTo: .body) private var sectionSpacing: CGFloat = 16
  @ScaledMetric(relativeTo: .body) private var cardPadding: CGFloat = 14

  public init() {}

  public var body: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: sectionSpacing) {
          environmentBanners
          controlsCard
          if let error = model.lastError {
            errorBanner(error)
          }
          if let result = model.lastResult {
            resultsCard(result)
          }
          if !model.metricKitPayloads.isEmpty {
            metricKitCard
          }
          if !model.snapshot.nodes.isEmpty {
            renderedAnswerSection
          }
        }
        .padding()
      }
      .background(pageBackground)
      .navigationTitle("Phone Benchmark")
      .toolbar {
        ToolbarItemGroup(placement: .automatic) {
          if model.lastResult != nil {
            Button {
              model.copiedNotice = nil
              model.showingExportSheet = true
            } label: {
              Label("Export", systemImage: "square.and.arrow.up")
            }
          }
          Button {
            model.resetView()
          } label: {
            Label("Clear", systemImage: "trash")
          }
          .disabled(model.isRunning)
        }
      }
      .sheet(isPresented: $model.showingExportSheet) {
        exportSheet
      }
    }
  }

  @ViewBuilder
  private var environmentBanners: some View {
    let env = model.environmentPreview
    if env.buildMode != "release" {
      banner(
        icon: "exclamationmark.triangle.fill",
        tint: .orange,
        title: "Debug build active",
        message: "Switch the Xcode Run/Profile scheme to Release before recording phone numbers."
      )
    }
    if !env.isPhysicalIOSDevice {
      banner(
        icon: "iphone.slash",
        tint: .secondary,
        title: "Not a physical iPhone",
        message: "Running on \(env.deviceModel) (\(env.operatingSystem)). Do not publish these numbers as real-phone results."
      )
    }
  }

  private func banner(icon: String, tint: Color, title: String, message: String) -> some View {
    HStack(alignment: .top, spacing: 10) {
      Image(systemName: icon)
        .foregroundStyle(tint)
        .accessibilityHidden(true)
      VStack(alignment: .leading, spacing: 2) {
        Text(title).font(.subheadline.weight(.semibold))
        Text(message).font(.footnote).foregroundStyle(.secondary)
      }
    }
    .padding(cardPadding)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(surfaceBackground, in: RoundedRectangle(cornerRadius: 12))
  }

  private var controlsCard: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text("Workload and Streaming")
        .font(.headline)

      VStack(alignment: .leading, spacing: 8) {
        labeledControl("Mode") {
          Picker("Mode", selection: $model.mode) {
            ForEach(BenchmarkMode.allCases, id: \.self) { mode in
              Text(mode.displayName).tag(mode)
            }
          }
          .pickerStyle(.segmented)
        }

        labeledControl("Table preset") {
          Picker("Table preset", selection: $model.preset) {
            ForEach(WorkloadPreset.allCases) { preset in
              Text(preset.title).tag(preset)
            }
          }
          .pickerStyle(.menu)
        }

        labeledControl("Chunk size") {
          Picker("Chunk size", selection: $model.chunkSize) {
            ForEach(WorkloadChunker.standardChunkSizes, id: \.self) { size in
              Text("\(size) chars").tag(size)
            }
          }
          .pickerStyle(.segmented)
        }

        labeledControl("Changes") {
          Picker("Changes", selection: $model.changeVersion) {
            ForEach(BenchmarkChangeVersion.allCases, id: \.self) { version in
              Text(version.displayName).tag(version)
            }
          }
          .pickerStyle(.segmented)
        }

        Toggle("Detailed OSSignposter intervals", isOn: $model.emitDetailedSignposts)
          .font(.subheadline)
      }
      .disabled(model.isRunning)

      if model.isRunning {
        ProgressView(value: model.progress)
          .progressViewStyle(.linear)
      }

      HStack(spacing: 12) {
        Button {
          model.startBenchmark()
        } label: {
          Label(
            model.isRunning ? "Running..." : "Run Benchmark",
            systemImage: "play.fill"
          )
          .frame(maxWidth: .infinity, minHeight: 44)
        }
        .buttonStyle(.borderedProminent)
        .disabled(model.isRunning)

        if model.isRunning {
          Button(role: .cancel) {
            model.cancelBenchmark()
          } label: {
            Text("Stop")
              .frame(minHeight: 44)
          }
          .buttonStyle(.bordered)
        }
      }

      Text(model.statusMessage)
        .font(.footnote)
        .foregroundStyle(.secondary)
    }
    .padding(cardPadding)
    .background(surfaceBackground, in: RoundedRectangle(cornerRadius: 12))
  }

  private func labeledControl<Content: View>(
    _ title: String,
    @ViewBuilder content: () -> Content
  ) -> some View {
    Group {
      if dynamicTypeSize.isAccessibilitySize {
        VStack(alignment: .leading, spacing: 4) {
          Text(title).font(.subheadline).foregroundStyle(.secondary)
          content()
        }
      } else {
        VStack(alignment: .leading, spacing: 4) {
          Text(title).font(.caption).foregroundStyle(.secondary)
          content()
        }
      }
    }
  }

  private func errorBanner(_ message: String) -> some View {
    banner(icon: "xmark.octagon.fill", tint: .red, title: "Error", message: message)
  }

  private func resultsCard(_ result: BenchmarkResult) -> some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack {
        Text("Measured Result")
          .font(.headline)
        Spacer()
        Label(
          result.verification.passed ? "Verified" : "Mismatch",
          systemImage: result.verification.passed ? "checkmark.seal.fill" : "exclamationmark.triangle.fill"
        )
        .font(.caption.weight(.semibold))
        .foregroundStyle(result.verification.passed ? Color.green : Color.red)
      }

      metricRow("Total wall time", formatMs(result.timing.totalWallMs))
      metricRow(
        "Parse append (med / p95)",
        "\(formatMs(result.timing.parseAppend.medianMs)) / \(formatOptionalMs(result.timing.parseAppend.p95Ms))"
      )
      metricRow("Parse finish", formatMs(result.timing.parseFinishMs))
      metricRow(
        "Apply change (med / p95)",
        "\(formatMs(result.timing.applyChange.medianMs)) / \(formatOptionalMs(result.timing.applyChange.p95Ms))"
      )
      metricRow("Updates", "\(result.timing.parseAppend.count) chunks (\(result.chunkSize) chars)")
      metricRow(
        "phys_footprint (base / peak)",
        "\(formatMiB(result.memory.baselineBytes)) / \(formatMiB(result.memory.peakBytes))"
      )
      if let afterRelease = result.memory.afterReleaseBytes {
        metricRow("phys_footprint (after release)", formatMiB(afterRelease))
      }
      if let frames = result.timing.frameMetrics {
        let measuredHz = String(format: "%.1f", frames.measuredRefreshHz)
        metricRow(
          "Late frames (\(measuredHz) Hz / max \(frames.reportedMaxFPS) Hz)",
          "\(frames.lateFrames) / \(frames.framesObserved) (worst \(formatMs(frames.worstFrameMs)))"
        )
      }
      metricRow(
        "Thermal state",
        "\(result.environment.thermalState) -> \(result.thermalStateAfter)"
      )
      metricRow(
        "Energy",
        "Measure externally via Instruments Energy Log"
      )

      Button {
        model.copiedNotice = nil
        model.showingExportSheet = true
      } label: {
        Label("Inspect & Export JSON / Markdown", systemImage: "doc.text")
          .frame(maxWidth: .infinity, minHeight: 44)
      }
      .buttonStyle(.bordered)
    }
    .padding(cardPadding)
    .background(surfaceBackground, in: RoundedRectangle(cornerRadius: 12))
  }

  private func metricRow(_ label: String, _ value: String) -> some View {
    Group {
      if dynamicTypeSize.isAccessibilitySize {
        VStack(alignment: .leading, spacing: 2) {
          Text(label).font(.caption).foregroundStyle(.secondary)
          Text(value).font(.subheadline.monospacedDigit())
        }
      } else {
        HStack(alignment: .firstTextBaseline) {
          Text(label).font(.subheadline).foregroundStyle(.secondary)
          Spacer(minLength: 8)
          Text(value).font(.subheadline.monospacedDigit()).multilineTextAlignment(.trailing)
        }
      }
    }
  }

  private var metricKitCard: some View {
    VStack(alignment: .leading, spacing: 8) {
      Text("MetricKit Payloads (\(model.metricKitPayloads.count))")
        .font(.headline)
      ForEach(Array(model.metricKitPayloads.enumerated()), id: \.offset) { _, payload in
        VStack(alignment: .leading, spacing: 2) {
          Text("\(payload.timeStampBeginISO8601) -> \(payload.timeStampEndISO8601)")
            .font(.caption.monospaced())
          if let peak = payload.peakMemoryUsageBytes {
            Text("Peak memory: \(String(format: "%.2f MiB", peak / 1_048_576.0))")
              .font(.footnote)
          }
          if let cpu = payload.cumulativeCPUTimeSeconds {
            Text("Cumulative CPU: \(String(format: "%.2f s", cpu))")
              .font(.footnote)
          }
        }
      }
    }
    .padding(cardPadding)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(surfaceBackground, in: RoundedRectangle(cornerRadius: 12))
  }

  private var renderedAnswerSection: some View {
    VStack(alignment: .leading, spacing: 10) {
      Text("Rendered Answer (\(model.snapshot.nodes.count) nodes)")
        .font(.headline)
      AnswerDocumentView(snapshot: model.snapshot)
    }
    .padding(cardPadding)
    .background(surfaceBackground, in: RoundedRectangle(cornerRadius: 12))
  }

  private var exportSheet: some View {
    NavigationStack {
      ScrollView {
        VStack(alignment: .leading, spacing: 16) {
          if let copiedNotice = model.copiedNotice {
            Text(copiedNotice)
              .font(.footnote.weight(.medium))
              .foregroundStyle(.green)
          }

          VStack(alignment: .leading, spacing: 8) {
            HStack {
              Text("Markdown Summary").font(.headline)
              Spacer()
              Button("Copy") {
                copyToClipboard(model.exportedMarkdown())
                model.copiedNotice = "Copied Markdown summary."
              }
              .buttonStyle(.bordered)
            }
            Text(model.exportedMarkdown())
              .font(.caption.monospaced())
              .textSelection(.enabled)
              .padding(10)
              .frame(maxWidth: .infinity, alignment: .leading)
              .background(surfaceBackground, in: RoundedRectangle(cornerRadius: 8))
          }

          VStack(alignment: .leading, spacing: 8) {
            HStack {
              Text("Structured JSON").font(.headline)
              Spacer()
              ShareLink(item: model.exportedJSON()) {
                Label("Share", systemImage: "square.and.arrow.up")
              }
              .buttonStyle(.bordered)
              Button("Copy") {
                copyToClipboard(model.exportedJSON())
                model.copiedNotice = "Copied JSON result."
              }
              .buttonStyle(.bordered)
            }
            Text(model.exportedJSON())
              .font(.caption.monospaced())
              .textSelection(.enabled)
              .padding(10)
              .frame(maxWidth: .infinity, alignment: .leading)
              .background(surfaceBackground, in: RoundedRectangle(cornerRadius: 8))
          }
        }
        .padding()
      }
      .navigationTitle("Export Result")
      .toolbar {
        ToolbarItem(placement: .cancellationAction) {
          Button("Cancel") {
            model.showingExportSheet = false
          }
        }
        ToolbarItem(placement: .confirmationAction) {
          Button("Done") {
            model.showingExportSheet = false
          }
        }
      }
    }
    .presentationDetents([.medium, .large])
    .presentationDragIndicator(.visible)
  }

  private func copyToClipboard(_ text: String) {
    #if os(iOS) && canImport(UIKit)
    UIPasteboard.general.string = text
    #elseif os(macOS) && canImport(AppKit)
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(text, forType: .string)
    #endif
  }

  private func formatMs(_ ms: Double) -> String {
    String(format: "%.3f ms", ms)
  }

  private func formatOptionalMs(_ ms: Double?) -> String {
    guard let ms else { return "n/a" }
    return formatMs(ms)
  }

  private func formatMiB(_ bytes: UInt64?) -> String {
    guard let bytes else { return "n/a" }
    return String(format: "%.2f MiB", Double(bytes) / 1_048_576.0)
  }

  private var pageBackground: Color {
    #if os(iOS)
    return Color(uiColor: .systemGroupedBackground)
    #else
    return Color.clear
    #endif
  }

  private var surfaceBackground: Color {
    #if os(iOS)
    return Color(uiColor: .secondarySystemGroupedBackground)
    #else
    return Color.primary.opacity(0.05)
    #endif
  }
}
#endif
