import CoreFoundation
import Foundation

enum JSONTree: Equatable, Sendable {
  case string(String)
  case number(Double)
  case bool(Bool)
  case array([JSONTree])
  case object([String: JSONTree])
  case null

  /// How many arrays are around the value.
  var arrayDepth: Int {
    var depth = 0
    var tree = self
    while case .array(let items) = tree, let first = items.first {
      depth += 1
      tree = first
    }
    return depth
  }
}

/// The deepest `chart.kind` in a document, a snapshot or a change, as in TypeScript. Foundation reads at most 512 levels in one
/// JSON message, and a change has six of its own around the kind.
let maxNodeKindDepth = 500

func jsonTree(_ value: Any) -> JSONTree {
  if value is NSNull { return .null }
  if let string = value as? String { return .string(string) }
  if let number = value as? NSNumber {
    if CFGetTypeID(number) == CFBooleanGetTypeID() { return .bool(number.boolValue) }
    return .number(number.doubleValue)
  }
  if let array = value as? [Any] { return .array(array.map(jsonTree)) }
  if let array = value as? NSArray { return .array(array.map { jsonTree($0) }) }
  if let object = value as? [String: Any] {
    var result: [String: JSONTree] = [:]
    for (key, item) in object { result[key] = jsonTree(item) }
    return .object(result)
  }
  if let object = value as? NSDictionary {
    var result: [String: JSONTree] = [:]
    for (key, item) in object {
      guard let key = key as? String else { continue }
      result[key] = jsonTree(item as Any)
    }
    return .object(result)
  }
  return .null
}

func jsString(_ value: JSONTree) -> String {
  switch value {
  case .string(let string):
    return string
  case .bool(let flag):
    return flag ? "true" : "false"
  case .null:
    return "null"
  case .number(let number):
    if number.isNaN { return "NaN" }
    if number == Double.infinity { return "Infinity" }
    if number == -Double.infinity { return "-Infinity" }

    if abs(number) < 1e21, let integer = Int(exactly: number) {
      return String(integer)
    }
    return String(number)
  case .array(let items):
    return items.map(jsString).joined(separator: ",")
  case .object:
    return "[object Object]"
  }
}

private func jsonNumber(_ number: Double) -> Any {
  if number.isFinite, number.rounded() == number, abs(number) <= 9_007_199_254_740_992 {
    return Int(number)
  }
  return number
}

func jsonAny(_ value: JSONTree) -> Any {
  switch value {
  case .string(let string):
    return string
  case .number(let number):
    return jsonNumber(number)
  case .bool(let flag):
    return flag
  case .array(var items):
    // The arrays around a chart kind, in a loop: a small stack has no room for hundreds of nested calls.
    var around = 0
    while items.count == 1, case .array(let inner) = items[0] {
      items = inner
      around += 1
    }
    var result: Any = items.map(jsonAny)
    for _ in 0..<around { result = [result] as [Any] }
    return result
  case .object(let object):
    var result: [String: Any] = [:]
    for (key, item) in object { result[key] = jsonAny(item) }
    return result
  case .null:
    return NSNull()
  }
}

public struct AnswerRun: Equatable, Sendable {
  public var text: String
  public var link: Bool
  public var href: String?
  public var bold: Bool
  public var italic: Bool
  public var code: Bool
  public var ref: String?

  public init(
    text: String, link: Bool = false, href: String? = nil, bold: Bool = false, italic: Bool = false,
    code: Bool = false, ref: String? = nil
  ) {
    self.text = text
    self.link = link
    self.href = href
    self.bold = bold
    self.italic = italic
    self.code = code
    self.ref = ref
  }
}

public struct AnswerOption: Equatable, Sendable {
  public var label: String
  public var prompt: String
  public var recommended: Bool
  public var rationale: String?

  public init(label: String, prompt: String, recommended: Bool = false, rationale: String? = nil) {
    self.label = label
    self.prompt = prompt
    self.recommended = recommended
    self.rationale = rationale
  }
}

public struct AnswerInsight: Equatable, Sendable {
  public struct Action: Equatable, Sendable {
    public var label: String
    public var href: String
    public init(label: String, href: String) {
      self.label = label
      self.href = href
    }
  }

  public var label: String
  public var value: String
  public var description: String?
  public var action: Action?

  public init(label: String, value: String, description: String? = nil, action: Action? = nil) {
    self.label = label
    self.value = value
    self.description = description
    self.action = action
  }
}

public struct AnswerToolRun: Equatable, Sendable {
  public var tool: String
  public var target: String?

  public init(tool: String, target: String? = nil) {
    self.tool = tool
    self.target = target
  }
}

public struct AnswerChartSeries: Equatable, Sendable {
  public var label: String
  public var values: [Double]

  public init(label: String, values: [Double]) {
    self.label = label
    self.values = values
  }
}

public struct AnswerChart: Equatable, Sendable {
  public var title: String

  public var kind: String
  public var labels: [String]
  public var series: [AnswerChartSeries]

  var encodedKind: JSONTree

  public init(title: String, kind: String, labels: [String], series: [AnswerChartSeries]) {
    self.title = title
    self.kind = kind
    self.labels = labels
    self.series = series
    self.encodedKind = .string(kind)
  }

  init(
    title: String, kind: String, labels: [String], series: [AnswerChartSeries],
    encodedKind: JSONTree
  ) {
    self.title = title
    self.kind = kind
    self.labels = labels
    self.series = series
    self.encodedKind = encodedKind
  }
}

public enum AnswerBlock: Equatable, Sendable {
  case paragraph(runs: [AnswerRun])
  case heading(level: Int, runs: [AnswerRun])
  case list(ordered: Bool, items: [[AnswerRun]])
  case quote(runs: [AnswerRun])
  case code(text: String, lang: String?)
  case table(header: [[AnswerRun]], rows: [[[AnswerRun]]])
  case divider
  case options([AnswerOption])
  case insights([AnswerInsight])
  case chart(AnswerChart)
  case tools([AnswerToolRun])
  case context(refs: [String])
}

public func answerBlockIsObject(_ block: AnswerBlock) -> Bool {
  switch block {
  case .table, .chart, .options, .insights:
    return true
  case .paragraph, .heading, .list, .quote, .code, .divider, .tools, .context:
    return false
  }
}

public func answerBlocksJSON(_ blocks: [AnswerBlock]) -> [Any] {
  blocks.map(answerBlockJSON)
}

private func answerBlockJSON(_ block: AnswerBlock) -> [String: Any] {
  switch block {
  case .paragraph(let runs):
    return ["type": "p", "runs": runs.map(runJSON)]
  case .heading(let level, let runs):
    return ["type": "heading", "level": level, "runs": runs.map(runJSON)]
  case .list(let ordered, let items):
    var object: [String: Any] = ["type": "list", "items": items.map { $0.map(runJSON) }]
    if ordered { object["ordered"] = true }
    return object
  case .quote(let runs):
    return ["type": "quote", "runs": runs.map(runJSON)]
  case .code(let text, let lang):
    var object: [String: Any] = ["type": "code", "text": text]
    if let lang { object["lang"] = lang }
    return object
  case .table(let header, let rows):
    return [
      "type": "table",
      "header": header.map { $0.map(runJSON) },
      "rows": rows.map { $0.map { $0.map(runJSON) } },
    ]
  case .divider:
    return ["type": "divider"]
  case .options(let options):
    return ["type": "options", "options": options.map(optionJSON)]
  case .insights(let items):
    return ["type": "insights", "items": items.map(insightJSON)]
  case .chart(let chart):
    return [
      "type": "chart",
      "title": chart.title,
      "kind": jsonAny(chart.encodedKind),
      "labels": chart.labels,
      "series": chart.series.map { series -> [String: Any] in
        ["label": series.label, "values": series.values.map(jsonNumber)]
      },
    ]
  case .tools(let items):
    return ["type": "tools", "items": items.map(toolJSON)]
  case .context(let refs):
    return ["type": "context", "refs": refs]
  }
}

private func runJSON(_ run: AnswerRun) -> [String: Any] {
  var object: [String: Any] = ["text": run.text]
  if run.link { object["link"] = true }
  if let href = run.href { object["href"] = href }
  if run.bold { object["bold"] = true }
  if run.italic { object["italic"] = true }
  if run.code { object["code"] = true }
  if let ref = run.ref { object["ref"] = ref }
  return object
}

private func optionJSON(_ option: AnswerOption) -> [String: Any] {
  var object: [String: Any] = ["label": option.label, "prompt": option.prompt]
  if option.recommended { object["recommended"] = true }
  if let rationale = option.rationale { object["rationale"] = rationale }
  return object
}

private func insightJSON(_ insight: AnswerInsight) -> [String: Any] {
  var object: [String: Any] = ["label": insight.label, "value": insight.value]
  if let description = insight.description { object["description"] = description }
  if let action = insight.action {
    object["action"] = ["label": action.label, "href": action.href]
  }
  return object
}

private func toolJSON(_ tool: AnswerToolRun) -> [String: Any] {
  var object: [String: Any] = ["tool": tool.tool]
  if let target = tool.target { object["target"] = target }
  return object
}
