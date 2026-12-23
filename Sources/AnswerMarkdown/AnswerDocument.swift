public struct AnswerDocumentOptions: Sendable {
  /// Decides whether a context ID can be shown. Sees complete lines only, each once until a rewrite.
  public var acceptReference: @Sendable (String) -> Bool
  /// Handlers for closed fences, by exact tag. They get the body and the tag. Built-in tags win.
  /// A nil result, or a block that breaks a limit of block schema v1, shows the fence as code.
  public var customFences: [String: @Sendable (String, String) -> AnswerBlock?]
  /// The longest text, in UTF-16 units.
  public var maxUnits: Int

  /// Without `acceptReference`, a context fence accepts the same IDs as `parseAnswerMarkdown`.
  public init(
    acceptReference: (@Sendable (String) -> Bool)? = nil,
    customFences: [String: @Sendable (String, String) -> AnswerBlock?] = [:], maxUnits: Int = 16_777_216
  ) {
    self.acceptReference = acceptReference ?? isAnswerContextReference
    self.customFences = customFences
    self.maxUnits = maxUnits
  }
}
