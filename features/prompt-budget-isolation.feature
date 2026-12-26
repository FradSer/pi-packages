Feature: Prompt-budget measurements use controlled inputs

  Scenario: Count injected sections in a fully equipped session
    Given Bash, monitor_start and codemode are active
    When the benchmark runs the monitor and context hooks
    Then both named sections count toward the total even when neither hook returns a prompt

  Scenario: Ambient saved Agents do not alter the fixed guidance budget
    Given personal Agent definitions exist outside the benchmark
    When the benchmark measures the fixed guidance sections
    Then it uses an empty isolated Agent catalog and project directory
    And it does not read personal credentials or definitions
    And existing section and total ceilings stay unchanged
