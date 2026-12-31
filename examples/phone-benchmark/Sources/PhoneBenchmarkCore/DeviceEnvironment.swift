import Foundation
#if canImport(Darwin)
import Darwin
#endif
#if os(iOS) && canImport(UIKit)
import UIKit
#endif

/// Privacy-safe device and runtime metadata recorded alongside benchmark results.
///
/// Intentionally excludes device names, hostnames, user names, and unique identifiers.
public struct DeviceEnvironment: Codable, Equatable, Sendable {
  public let deviceModel: String
  public let operatingSystem: String
  public let buildMode: String
  public let isPhysicalIOSDevice: Bool
  public let thermalState: String
  public let lowPowerModeEnabled: Bool
  public let batteryState: String?
  public let batteryLevelPercent: Int?

  public init(
    deviceModel: String,
    operatingSystem: String,
    buildMode: String,
    isPhysicalIOSDevice: Bool,
    thermalState: String,
    lowPowerModeEnabled: Bool,
    batteryState: String?,
    batteryLevelPercent: Int?
  ) {
    self.deviceModel = deviceModel
    self.operatingSystem = operatingSystem
    self.buildMode = buildMode
    self.isPhysicalIOSDevice = isPhysicalIOSDevice
    self.thermalState = thermalState
    self.lowPowerModeEnabled = lowPowerModeEnabled
    self.batteryState = batteryState
    self.batteryLevelPercent = batteryLevelPercent
  }

  /// Captures current non-UI environment fields from any actor/thread.
  public static func captureHeadless(
    batteryState: String? = nil,
    batteryLevelPercent: Int? = nil
  ) -> DeviceEnvironment {
    let process = ProcessInfo.processInfo
    let version = process.operatingSystemVersion
    let versionString = "\(version.majorVersion).\(version.minorVersion).\(version.patchVersion)"
    let isMacCatalyst: Bool
    let isIOSAppOnMac: Bool
    #if targetEnvironment(macCatalyst)
    isMacCatalyst = true
    #elseif os(iOS) || os(macOS)
    isMacCatalyst = process.isMacCatalystApp
    #else
    isMacCatalyst = false
    #endif

    #if os(iOS) || os(macOS)
    if #available(iOS 14.0, macOS 11.0, *) {
      isIOSAppOnMac = process.isiOSAppOnMac
    } else {
      isIOSAppOnMac = false
    }
    #else
    isIOSAppOnMac = false
    #endif

    let osLabel: String
    #if targetEnvironment(macCatalyst)
    osLabel = "Mac Catalyst \(versionString)"
    #elseif os(iOS)
    osLabel = isIOSAppOnMac ? "iOS on Mac \(versionString)" : "iOS \(versionString)"
    #elseif os(macOS)
    osLabel = "macOS \(versionString)"
    #else
    osLabel = "Other \(versionString)"
    #endif

    let buildMode: String
    #if DEBUG
    buildMode = "debug"
    #else
    buildMode = "release"
    #endif

    let isIOSDeviceTarget: Bool
    #if os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst)
    isIOSDeviceTarget = true
    #else
    isIOSDeviceTarget = false
    #endif

    let physicalIOS = evaluatePhysicalIOSDevice(
      isIOSDeviceTarget: isIOSDeviceTarget,
      isMacCatalystApp: isMacCatalyst,
      isiOSAppOnMac: isIOSAppOnMac
    )

    return DeviceEnvironment(
      deviceModel: hardwareModelIdentifier(),
      operatingSystem: osLabel,
      buildMode: buildMode,
      isPhysicalIOSDevice: physicalIOS,
      thermalState: thermalStateLabel(process.thermalState),
      lowPowerModeEnabled: process.isLowPowerModeEnabled,
      batteryState: batteryState,
      batteryLevelPercent: batteryLevelPercent
    )
  }

  /// Returns `true` only on a physical iOS device, excluding simulators, Mac Catalyst,
  /// and iOS/iPadOS apps running on Apple Silicon Macs.
  public static func evaluatePhysicalIOSDevice(
    isIOSDeviceTarget: Bool,
    isMacCatalystApp: Bool,
    isiOSAppOnMac: Bool
  ) -> Bool {
    isIOSDeviceTarget && !isMacCatalystApp && !isiOSAppOnMac
  }

  /// Captures environment including iOS battery state/level on the main actor.
  @MainActor
  public static func captureOnMainActor() -> DeviceEnvironment {
    #if os(iOS) && canImport(UIKit)
    let device = UIDevice.current
    let previousMonitoring = device.isBatteryMonitoringEnabled
    if !previousMonitoring {
      device.isBatteryMonitoringEnabled = true
    }
    let stateLabel: String
    switch device.batteryState {
    case .unplugged: stateLabel = "unplugged"
    case .charging: stateLabel = "charging"
    case .full: stateLabel = "full"
    case .unknown: stateLabel = "unknown"
    @unknown default: stateLabel = "unknown"
    }
    let rawLevel = device.batteryLevel
    let levelPercent: Int? = rawLevel >= 0 ? Int((rawLevel * 100.0).rounded()) : nil
    return captureHeadless(batteryState: stateLabel, batteryLevelPercent: levelPercent)
    #else
    return captureHeadless(batteryState: nil, batteryLevelPercent: nil)
    #endif
  }

  public static func currentThermalStateLabel() -> String {
    thermalStateLabel(ProcessInfo.processInfo.thermalState)
  }

  public static func thermalStateLabel(_ state: ProcessInfo.ThermalState) -> String {
    switch state {
    case .nominal: return "nominal"
    case .fair: return "fair"
    case .serious: return "serious"
    case .critical: return "critical"
    @unknown default: return "unknown"
    }
  }

  private static func hardwareModelIdentifier() -> String {
    #if canImport(Darwin)
    #if os(iOS) && !targetEnvironment(macCatalyst)
    let key = "hw.machine"
    #else
    let key = "hw.model"
    #endif
    var size: Int = 0
    if sysctlbyname(key, nil, &size, nil, 0) == 0, size > 1 {
      var buffer = [CChar](repeating: 0, count: size)
      if sysctlbyname(key, &buffer, &size, nil, 0) == 0 {
        let bytes = buffer.prefix { $0 != 0 }.map { UInt8(bitPattern: $0) }
        if let value = String(bytes: bytes, encoding: .utf8), !value.isEmpty {
          return value
        }
      }
    }
    #endif
    return "unknown"
  }
}
