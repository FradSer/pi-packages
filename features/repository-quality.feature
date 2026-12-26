Feature: Repository quality gates
  The repository exposes one local check command that exercises the package and
  root tests, TypeScript validation, and packed manifest validation.

  Scenario: The check command runs all local quality gates
    Given the repository dependencies are installed
    When a contributor runs `bun run check`
    Then the native package tests run
    And the extension TypeScript project is checked
    And the offline installation and real Pi CLI tests are typechecked and run
    And every workspace package is pack-validated without publishing
    And the packed agent-teams runtime is checked

  Scenario: Pull requests and releases share the quality gate
    Given GitHub Actions installs Node, Bun, and pytest
    When a pull request or release workflow runs
    Then it runs `bun run check` before release actions

  Scenario: CI installs the Bun runtime required by package tests
    Given package pytest fixtures invoke Bun subprocesses
    When a pull request or release workflow runs
    Then it installs Bun 1.4.1 before `bun run check`

  Scenario: Local publishing uses the repository quality gate
    Given a contributor invokes the root `bun run publish` command
    When the command prepares the allowlisted release
    Then it runs `bun run check` before the release script

  Scenario: Declared runtime sources are not hidden by ignore rules
    Given package manifests declare runtime files under ignored generic directories
    When the repository checks source visibility
    Then each declared runtime source is visible to version control
    And pack validation can include those sources in a fresh checkout
