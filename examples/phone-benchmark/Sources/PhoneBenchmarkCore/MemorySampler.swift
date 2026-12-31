import Foundation
#if canImport(Darwin)
import Darwin
#endif

/// Process physical memory footprint snapshot (`task_vm_info.phys_footprint`) across a benchmark run.
public struct MemoryReport: Codable, Equatable, Sendable {
  public let baselineBytes: UInt64?
  public let peakBytes: UInt64?
  public let postStreamBytes: UInt64?
  public let afterReleaseBytes: UInt64?
  public let peakDeltaBytes: Int64?
  public let postStreamDeltaBytes: Int64?
  public let afterReleaseDeltaBytes: Int64?

  public init(
    baselineBytes: UInt64?,
    peakBytes: UInt64?,
    postStreamBytes: UInt64?,
    afterReleaseBytes: UInt64?
  ) {
    self.baselineBytes = baselineBytes
    self.peakBytes = peakBytes
    self.postStreamBytes = postStreamBytes
    self.afterReleaseBytes = afterReleaseBytes
    self.peakDeltaBytes = Self.signedDelta(from: baselineBytes, to: peakBytes)
    self.postStreamDeltaBytes = Self.signedDelta(from: baselineBytes, to: postStreamBytes)
    self.afterReleaseDeltaBytes = Self.signedDelta(from: baselineBytes, to: afterReleaseBytes)
  }

  private static func signedDelta(from baseline: UInt64?, to current: UInt64?) -> Int64? {
    guard let baseline, let current else { return nil }
    if current >= baseline {
      let diff = current - baseline
      return diff <= UInt64(Int64.max) ? Int64(diff) : Int64.max
    } else {
      let diff = baseline - current
      return diff <= UInt64(Int64.max) ? -Int64(diff) : Int64.min
    }
  }
}

/// Reads the current process's real physical footprint via Darwin `task_info(TASK_VM_INFO)`.
///
/// `phys_footprint` matches the memory metric reported by Xcode Memory Gauge, Instruments
/// Allocations/VM Tracker, and iOS Jetsam limits.
public enum ProcessMemorySampler {
  public static func physicalFootprintBytes() -> UInt64? {
    #if canImport(Darwin)
    var info = task_vm_info_data_t()
    var count = mach_msg_type_number_t(
      MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size
    )
    let result: kern_return_t = withUnsafeMutablePointer(to: &info) { ptr in
      ptr.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { intPtr in
        task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), intPtr, &count)
      }
    }
    guard result == KERN_SUCCESS else { return nil }
    return info.phys_footprint
    #else
    return nil
    #endif
  }
}
