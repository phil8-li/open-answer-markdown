// The grammar is defined on UTF-16 code units, as in JavaScript. A Swift Character
// can hide a delimiter behind a combining mark, so document text is never read as one.
typealias AnswerUnits = UnsafeBufferPointer<UInt16>

extension String {
  /// Calls `body` with the UTF-16 units of the string, valid only during the call.
  func withAnswerUnits<Result>(_ body: (AnswerUnits) throws -> Result) rethrows -> Result {
    var text = self
    return try text.withUTF8 { bytes in
      try withUnsafeTemporaryAllocation(of: UInt16.self, capacity: bytes.count) { buffer in
        let count = decodeUTF8(bytes, into: buffer)
        return try body(AnswerUnits(rebasing: buffer[..<count]))
      }
    }
  }
}

/// A Swift string holds valid UTF-8, so the sequence lengths need no check.
private func decodeUTF8(_ bytes: UnsafeBufferPointer<UInt8>, into out: UnsafeMutableBufferPointer<UInt16>) -> Int {
  var i = 0
  var n = 0
  while i < bytes.count {
    let first = bytes[i]
    if first < 0x80 {
      out[n] = UInt16(first)
      i += 1
    } else if first < 0xE0 {
      out[n] = UInt16(first & 0x1F) << 6 | UInt16(bytes[i + 1] & 0x3F)
      i += 2
    } else if first < 0xF0 {
      let high: UInt16 = UInt16(first & 0x0F) << 12
      let low: UInt16 = UInt16(bytes[i + 1] & 0x3F) << 6
      out[n] = high | low | UInt16(bytes[i + 2] & 0x3F)
      i += 3
    } else {
      let plane: UInt32 = UInt32(first & 0x07) << 18
      let high: UInt32 = UInt32(bytes[i + 1] & 0x3F) << 12
      let low: UInt32 = UInt32(bytes[i + 2] & 0x3F) << 6
      let scalar: UInt32 = (plane | high | low | UInt32(bytes[i + 3] & 0x3F)) - 0x10000
      out[n] = 0xD800 | UInt16(scalar >> 10)
      n += 1
      out[n] = 0xDC00 | UInt16(scalar & 0x3FF)
      i += 4
    }
    n += 1
  }
  return n
}

func isHighSurrogate(_ unit: UInt16) -> Bool { unit & 0xFC00 == 0xD800 }
func isLowSurrogate(_ unit: UInt16) -> Bool { unit & 0xFC00 == 0xDC00 }

/// White space of JavaScript `\s` and `trim`: it has U+FEFF, and it does not have U+0085.
@inline(__always)
func isJSTrimWhitespace(_ unit: UInt16) -> Bool {
  if unit < 0x80 { return unit == 32 || (unit >= 9 && unit <= 13) }
  switch unit {
  case 0x00A0, 0x1680, 0x2000...0x200A, 0x2028, 0x2029, 0x202F, 0x205F, 0x3000, 0xFEFF: return true
  default: return false
  }
}

extension UnsafeBufferPointer where Element == UInt16 {
  /// The range without white space at both ends.
  func trimmed(_ start: Int, _ end: Int) -> Range<Int> {
    var lo = start
    while lo < end && isJSTrimWhitespace(self[lo]) { lo += 1 }
    return lo..<trimmedEnd(lo, end)
  }

  func trimmedEnd(_ start: Int, _ end: Int) -> Int {
    var hi = end
    while hi > start && isJSTrimWhitespace(self[hi - 1]) { hi -= 1 }
    return hi
  }

  /// The first position of `unit` in `start..<end`, or `end`.
  @inline(__always)
  func find(_ unit: UInt16, _ start: Int, _ end: Int) -> Int {
    var i = start
    while i < end && self[i] != unit { i += 1 }
    return i
  }

  /// The first position of `unit` that no backslash escapes, or `end`.
  func findOpen(_ unit: UInt16, _ start: Int, _ end: Int, from lo: Int) -> Int {
    var i = find(unit, start, end)
    while i < end && isEscaped(i, from: lo) { i = find(unit, i + 1, end) }
    return i
  }

  /// True after an odd number of backslashes. The text starts at `lo`.
  @inline(__always)
  func isEscaped(_ at: Int, from lo: Int) -> Bool {
    var start = at
    while start > lo && self[start - 1] == 92 { start -= 1 }
    return (at - start) & 1 == 1
  }

  /// True when `.` of JavaScript does not match every unit. LF never occurs inside a line.
  func hasLineBreak(_ start: Int, _ end: Int) -> Bool {
    for i in start..<end where self[i] == 13 || self[i] & 0xFFFE == 0x2028 { return true }
    return false
  }

  func hasPrefix(_ text: StaticString, at start: Int, _ end: Int) -> Bool {
    let count = text.utf8CodeUnitCount
    if end - start < count { return false }
    for i in 0..<count where self[start + i] != UInt16(text.utf8Start[i]) { return false }
    return true
  }

  func equals(_ text: StaticString, _ start: Int, _ end: Int) -> Bool {
    end - start == text.utf8CodeUnitCount && hasPrefix(text, at: start, end)
  }

  /// Compares ASCII letters without case, as `toLowerCase` does for the built-in fence tags.
  func equalsIgnoringCase(_ text: StaticString, _ start: Int, _ end: Int) -> Bool {
    let count = text.utf8CodeUnitCount
    if end - start != count { return false }
    for i in 0..<count {
      let unit = self[start + i]
      let lower = unit >= 65 && unit <= 90 ? unit + 32 : unit
      if lower != UInt16(text.utf8Start[i]) { return false }
    }
    return true
  }

  /// A new string. Half of a surrogate pair becomes U+FFFD.
  func string(_ start: Int, _ end: Int) -> String {
    if start >= end { return "" }
    var bits: UInt16 = 0
    for i in start..<end { bits |= self[i] }
    if bits < 0x80 {
      return String(unsafeUninitializedCapacity: end - start) { out in
        for i in start..<end { out[i - start] = UInt8(truncatingIfNeeded: self[i]) }
        return end - start
      }
    }
    return String(decoding: AnswerUnits(rebasing: self[start..<end]), as: UTF16.self)
  }

  func string(_ range: Range<Int>) -> String { string(range.lowerBound, range.upperBound) }
}

func jsTrim(_ text: String) -> String {
  text.withAnswerUnits { units in
    let range = units.trimmed(0, units.count)
    return range.count == units.count ? text : units.string(range)
  }
}

/// Swift `==` treats `é` and `e` + U+0301 as equal. Two strings are the same text only when their units are equal.
func sameText(_ a: String, _ b: String) -> Bool {
  a.utf8.count == b.utf8.count && a.utf8.elementsEqual(b.utf8)
}

func sameText(_ a: String?, _ b: String?) -> Bool {
  switch (a, b) {
  case (nil, nil): return true
  case (let a?, let b?): return sameText(a, b)
  default: return false
  }
}
