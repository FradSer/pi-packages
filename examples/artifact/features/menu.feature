Feature: Opt-in Open Artifacts workflows
  Scenario: Choose an existing target
    Given shared and local manifests name the same id
    When I select Update or Show
    Then the menu uses the local version once and passes only the selected id
    And canceling either selection starts no workflow

  Scenario: Run without an interactive terminal
    Given a project has published artifacts
    When I omit the target id or supply an unknown id
    Then the command refuses to guess which one to update

  Scenario: Plan publication without an implicit upload
    When I choose Publish
    Then I receive a local validation procedure and an explicit confirmation step
    And no backend is contacted by the extension

  Scenario: Ignore unsafe input
    Given a malformed, unsafe, or oversized project manifest
    When I open the menu
    Then no unsafe identifier, recipe, URL, or credential reaches the workflow
