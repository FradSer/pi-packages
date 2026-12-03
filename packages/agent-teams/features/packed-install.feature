Feature: Agent Teams installed from its release tarball
  Scenario: npm hoists the companion package
    Given an otherwise empty Pi profile and a packed Agent Teams installation
    When npm hoists Subagents next to Agent Teams
    Then Pi loads message and the Subagents coordination tools exactly once

  Scenario: Subagents is already enabled in Pi
    Given a Pi profile that already declares Subagents
    When Agent Teams is installed from its tarball with npm's default layout
    Then each coordination tool has exactly one registrant
    And the retired task plugin is not registered
