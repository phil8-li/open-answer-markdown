// A reader as strict as JSON.parse. JSONSerialization accepts a trailing comma and a
// byte order mark, keeps the first duplicate key and rounds some numbers.
//
// `skip` is one loop with its own stack, so nesting cannot overflow the thread stack.
// It checks the grammar once; the accessors then visit only the values a caller wants.
struct AnswerJSON {
  private let units: AnswerUnits
  private let end: Int
  /// Offset of the first unit of the only value.
  let root: Int

  /// Returns nil when JSON.parse would throw.
  init?(_ units: AnswerUnits, _ start: Int, _ end: Int) {
    self.units = units
    self.end = end
    var at = start
    while at < end && isJSONWhitespace(units[at]) { at += 1 }
    root = at
    guard let last = skip(at), space(last) == end else { return nil }
  }

  func isObject(_ at: Int) -> Bool { units[at] == 123 }
  func isArray(_ at: Int) -> Bool { units[at] == 91 }

  /// Calls `body` with the key and the value position of each member, in source order.
  func forEachMember(_ object: Int, _ body: (Range<Int>, Int) -> Void) {
    guard isObject(object) else { return }
    var at = space(object + 1)
    while at < end, units[at] == 34, let keyEnd = skipString(at) {
      let value = space(space(keyEnd) + 1)
      body(at + 1..<keyEnd - 1, value)
      guard let next = skip(value) else { return }
      at = space(next)
      guard at < end, units[at] == 44 else { return }
      at = space(at + 1)
    }
  }

  /// The value of a member. The last duplicate wins.
  func member(_ object: Int, _ name: StaticString) -> Int? {
    var found: Int?
    forEachMember(object) { key, value in if keyEquals(key, name) { found = value } }
    return found
  }

  func members(_ object: Int, _ names: [StaticString]) -> [Int?] {
    var found = [Int?](repeating: nil, count: names.count)
    forEachMember(object) { key, value in
      for (index, name) in names.enumerated() where keyEquals(key, name) { found[index] = value }
    }
    return found
  }

  /// Positions of the elements, or nil when the value is not an array or has more than `limit`.
  func elements(_ array: Int, limit: Int = .max) -> [Int]? {
    guard isArray(array) else { return nil }
    var found: [Int] = []
    var at = space(array + 1)
    if units[at] == 93 { return found }
    while true {
      if found.count == limit { return nil }
      found.append(at)
      guard let next = skip(at) else { return nil }
      at = space(next)
      if units[at] != 44 { return found }
      at = space(at + 1)
    }
  }

  /// The string inside `depth` arrays of one element, found in one pass.
  func unwrap(_ start: Int, limit: Int) -> (at: Int, depth: Int)? {
    var at = start
    var depth = 0
    while isArray(at) {
      if depth == limit { return nil }
      depth += 1
      at = space(at + 1)
    }
    guard units[at] == 34, var close = skipString(at) else { return nil }
    for _ in 0..<depth {
      close = space(close)
      guard units[close] == 93 else { return nil }
      close += 1
    }
    return (at, depth)
  }

  func string(_ at: Int?) -> String? {
    guard let at, units[at] == 34, let last = skipString(at) else { return nil }
    let range = at + 1..<last - 1
    if units.find(92, range.lowerBound, range.upperBound) == range.upperBound { return units.string(range) }
    return String(decoding: unescaped(range), as: UTF16.self)
  }

  /// `1e400` gives infinity, as in JavaScript.
  func number(_ at: Int) -> Double? {
    guard units[at] == 45 || isDigit(units[at]), let last = skipNumber(at) else { return nil }
    return Double(units.string(at, last))
  }

  private func keyEquals(_ key: Range<Int>, _ name: StaticString) -> Bool {
    if units.find(92, key.lowerBound, key.upperBound) == key.upperBound {
      return units.equals(name, key.lowerBound, key.upperBound)
    }
    return unescaped(key).withUnsafeBufferPointer { $0.equals(name, 0, $0.count) }
  }

  private func unescaped(_ range: Range<Int>) -> [UInt16] {
    var out: [UInt16] = []
    out.reserveCapacity(range.count)
    var i = range.lowerBound
    while i < range.upperBound {
      guard units[i] == 92 else {
        out.append(units[i])
        i += 1
        continue
      }
      let escape = units[i + 1]
      i += 2
      switch escape {
      case 98: out.append(8)
      case 102: out.append(12)
      case 110: out.append(10)
      case 114: out.append(13)
      case 116: out.append(9)
      case 117:
        var value: UInt16 = 0
        for unit in units[i..<i + 4] {
          let digit: UInt16 = hexValue(unit) ?? 0
          value = (value << 4) | digit
        }
        out.append(value)
        i += 4
      default: out.append(escape)
      }
    }
    return out
  }

  private func space(_ start: Int) -> Int {
    var i = start
    while i < end && isJSONWhitespace(units[i]) { i += 1 }
    return i
  }

  /// The end of the value that starts at `start`, or nil when it is not valid JSON.
  private func skip(_ start: Int) -> Int? {
    var objects: [Bool] = []
    var at = start
    value: while true {
      guard at < end else { return nil }
      switch units[at] {
      case 123:
        at = space(at + 1)
        guard at < end else { return nil }
        if units[at] == 125 {
          at += 1
        } else {
          guard let next = skipKey(at) else { return nil }
          at = next
          objects.append(true)
          continue value
        }
      case 91:
        at = space(at + 1)
        guard at < end else { return nil }
        if units[at] == 93 {
          at += 1
        } else {
          objects.append(false)
          continue value
        }
      case 34:
        guard let next = skipString(at) else { return nil }
        at = next
      case 116 where units.hasPrefix("true", at: at, end): at += 4
      case 102 where units.hasPrefix("false", at: at, end): at += 5
      case 110 where units.hasPrefix("null", at: at, end): at += 4
      default:
        guard let next = skipNumber(at) else { return nil }
        at = next
      }
      while let isObject = objects.last {
        at = space(at)
        guard at < end else { return nil }
        if units[at] == 44 {
          at = space(at + 1)
          if isObject {
            guard let next = skipKey(at) else { return nil }
            at = next
          }
          continue value
        }
        guard units[at] == (isObject ? 125 : 93) else { return nil }
        at += 1
        objects.removeLast()
      }
      return at
    }
  }

  private func skipKey(_ start: Int) -> Int? {
    guard start < end, units[start] == 34, let last = skipString(start) else { return nil }
    let colon = space(last)
    return colon < end && units[colon] == 58 ? space(colon + 1) : nil
  }

  private func skipString(_ start: Int) -> Int? {
    var i = start + 1
    while i < end {
      let unit = units[i]
      if unit == 34 { return i + 1 }
      if unit < 32 { return nil }
      i += 1
      guard unit == 92 else { continue }
      guard i < end else { return nil }
      switch units[i] {
      case 34, 47, 92, 98, 102, 110, 114, 116: i += 1
      case 117:
        guard i + 5 <= end, units[i + 1..<i + 5].allSatisfy({ hexValue($0) != nil }) else { return nil }
        i += 5
      default: return nil
      }
    }
    return nil
  }

  private func skipNumber(_ start: Int) -> Int? {
    var i = start
    func digits() -> Bool {
      let first = i
      while i < end && isDigit(units[i]) { i += 1 }
      return i > first
    }
    if i < end && units[i] == 45 { i += 1 }
    if i < end && units[i] == 48 { i += 1 } else if !digits() { return nil }
    if i < end && units[i] == 46 {
      i += 1
      if !digits() { return nil }
    }
    if i < end && units[i] | 32 == 101 {
      i += 1
      if i < end && (units[i] == 43 || units[i] == 45) { i += 1 }
      if !digits() { return nil }
    }
    return i
  }
}

func isDigit(_ unit: UInt16) -> Bool { unit >= 48 && unit <= 57 }

private func isJSONWhitespace(_ unit: UInt16) -> Bool { unit == 32 || unit == 10 || unit == 13 || unit == 9 }

private func hexValue(_ unit: UInt16) -> UInt16? {
  if isDigit(unit) { return unit - 48 }
  let lower = unit | 32
  return lower >= 97 && lower <= 102 ? lower - 87 : nil
}
