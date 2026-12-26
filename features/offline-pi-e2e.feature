Feature: Offline Pi CLI acceptance
  Scenario: Installation audit distinguishes complete and missing sources
    Given isolated settings for the workspace packages
    When the installation CLI inspects the configured sources
    Then the exit code and diagnostic distinguish a dead source from a complete installation

  Scenario: The original session receives one terminal result
    Given an isolated Pi CLI using a scripted provider
    When a real child command completes
    Then the next provider request receives its result exactly once without private progress
    And the user's other tools remain active

  Scenario: Finite verification does not accept a premature result
    Given a valid TypeScript project and an invalid source file
    When the monitor runs the compiler with exit completion
    Then the project succeeds and the invalid source returns the TS2322 diagnostic
    And late nonzero exit, malformed JSON, deadline and missing sentinel remain distinct

  Scenario: Failed startup retains local diagnostics
    Given the isolated CLI selects an unknown provider
    When startup fails
    Then the diagnostic identifies the provider and the temporary home is removed
