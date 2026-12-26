from __future__ import annotations

import json
import io
from pathlib import Path
import subprocess
import tempfile
import tarfile
import textwrap


REPO = Path(__file__).resolve().parents[1]
SCRIPT = (REPO / "scripts" / "publish-release.mjs").read_text(encoding="utf-8")


def run_node(source: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        ["node", "--input-type=module", "-e", textwrap.dedent(source)],
        cwd=REPO,
        capture_output=True,
        text=True,
        check=False,
    )


def test_publish_script_only_enables_provenance_in_github_actions() -> None:
    assert 'process.env.GITHUB_ACTIONS === "true"' in SCRIPT
    assert '...(useProvenance ? ["--provenance"] : [])' in SCRIPT


def test_release_script_queries_the_exact_local_version() -> None:
    assert '`${name}@${version}`' in SCRIPT
    assert '"version", "--json"' in SCRIPT
    assert 'published !== JSON.stringify(local.version)' not in SCRIPT


def test_release_script_does_not_treat_every_registry_error_as_absence() -> None:
    assert "E404" in SCRIPT
    assert "isRegistryNotFound" in SCRIPT
    assert 'catch {\n    published = ""' not in SCRIPT


def test_release_module_is_importable_without_running_release() -> None:
    assert "export function publishRelease" in SCRIPT
    assert "isMainModule" in SCRIPT
    assert "await publishRelease" in SCRIPT

    result = run_node(
        """
        const module = await import("./scripts/publish-release.mjs");
        console.log(typeof module.publishRelease);
        """,
    )
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == "function"


def test_registry_query_distinguishes_exact_404_from_auth_and_bad_versions() -> None:
    result = run_node(
        """
        import { queryExactVersion } from "./scripts/publish-release.mjs";
        const calls = [];
        const run = (_file, args) => {
          calls.push(args);
          if (args[1] === "@scope/pkg@1.2.3") return JSON.stringify("1.2.3");
          if (args[1] === "@scope/pkg@1.2.10") return JSON.stringify(["1.2.10"]);
          if (args[1] === "@scope/pkg@1.2.4") {
            const error = new Error("not found");
            error.stderr = "npm error code E404\\n";
            throw error;
          }
          if (args[1] === "@scope/pkg@1.2.9") {
            const error = new Error("not found");
            error.stdout = JSON.stringify({ error: { code: "E404" } });
            throw error;
          }
          if (args[1] === "@scope/pkg@1.2.5") {
            const error = new Error("auth");
            error.stderr = "npm error code E401\\n";
            throw error;
          }
          if (args[1] === "@scope/pi-e404@1.2.6") {
            const error = new Error("auth");
            error.stderr = "npm error code E401\\nnpm error 404 https://registry/npm/@scope/pi-e404\\n";
            throw error;
          }
          return JSON.stringify("1.2.7");
        };
        const absentVersion = queryExactVersion("@scope/pkg", "1.2.4", run);
        const jsonAbsentVersion = queryExactVersion("@scope/pkg", "1.2.9", run);
        const values = {
          present: queryExactVersion("@scope/pkg", "1.2.3", run),
          arrayVersion: queryExactVersion("@scope/pkg", "1.2.10", run),
          absent: absentVersion ?? null,
          jsonAbsent: jsonAbsentVersion ?? null,
        };
        for (const version of ["1.2.5", "1.2.6", "1.2.8"]) {
          try { queryExactVersion(version === "1.2.6" ? "@scope/pi-e404" : "@scope/pkg", version, run); }
          catch (error) { values[version] = error.message; }
        }
        values.calls = calls;
        console.log(JSON.stringify(values));
        """,
    )
    assert result.returncode == 0, result.stderr
    values = json.loads(result.stdout)
    assert values["present"] == "1.2.3"
    assert values["arrayVersion"] == "1.2.10"
    assert values["absent"] is None
    assert values["jsonAbsent"] is None
    assert "release stopped" in values["1.2.5"]
    assert "release stopped" in values["1.2.6"]
    assert "release stopped" in values["1.2.8"]
    assert "@scope/pkg@1.2.3" in [call[1] for call in values["calls"]]


def test_a_package_npm_has_never_published_waits_for_a_manual_first_release() -> None:
    """Trusted publishing cannot create a package that does not exist on npm.

    Five allowlist packages have never been published, so an attempted publish
    stops the whole release at the second package in kit-first order. The
    registry record makes the split: a name npm has never seen waits for the
    documented manual first release, and every other package still publishes.
    """
    feature = (REPO / "features" / "publish-provenance.feature").read_text(encoding="utf-8")
    assert "Scenario: A package npm has never published waits for a manual first release" in feature

    result = run_node(
        """
        import { publishRelease } from "./scripts/publish-release.mjs";
        const workspacePackages = new Map([
          ["@fradser/pi-kit", { directory: "kit", version: "1.0.0" }],
          ["pi-never", { directory: "never", version: "0.1.0" }],
          ["pi-b", { directory: "b", version: "2.0.0" }],
        ]);
        const publishedVersions = {
          "@fradser/pi-kit": ["0.9.0", "1.0.0"],
          "pi-never": [],
          "pi-b": ["1.0.0"],
        };
        const publishes = [];
        const messages = [];
        let failure = null;
        try {
          var outcome = publishRelease({
            rootDir: "/tmp/release-root",
            packagesDir: "/tmp/release-root/packages",
            workspacePackages,
            publishScope: ["@fradser/pi-kit", "pi-never", "pi-b"],
            queryVersion() { return undefined; },
            queryPublishedVersions(name) { return publishedVersions[name]; },
            packAndVerify(directory) {
              return { tarballPath: `${directory}.tgz`, cleanup() {} };
            },
            execFileSync(file, args) { publishes.push(args[1]); return ""; },
            useProvenance: true,
            logger: { log: (line) => messages.push(line) },
          });
        } catch (error) {
          failure = error.message;
        }
        console.log(JSON.stringify({
          failure,
          publishes,
          messages,
          published: outcome.published.map(({ name }) => name),
          firstRelease: outcome.firstRelease.map(({ name, version }) => `${name}@${version}`),
          skipped: outcome.skipped.map(({ name }) => name),
        }));
        """,
    )
    assert result.returncode == 0, result.stderr
    values = json.loads(result.stdout)
    assert values["failure"] is None, values
    assert values["published"] == ["@fradser/pi-kit", "pi-b"], values
    assert values["firstRelease"] == ["pi-never@0.1.0"], values
    assert "pi-never" in values["skipped"], values
    assert [Path(call).name for call in values["publishes"]] == ["kit.tgz", "b.tgz"], values
    assert any("manual first release" in message and "pi-never@0.1.0" in message for message in values["messages"]), values


def test_release_selection_is_stubbed_and_keeps_kit_first() -> None:
    result = run_node(
        """
        import { publishRelease } from "./scripts/publish-release.mjs";
        const workspacePackages = new Map([
          ["@fradser/pi-kit", { directory: "kit", version: "1.0.0" }],
          ["pi-b", { directory: "b", version: "2.0.0" }],
        ]);
        const run = (useProvenance) => {
          const queries = [];
          const publishes = [];
          const cleaned = [];
          const result = publishRelease({
            rootDir: "/tmp/release-root",
            packagesDir: "/tmp/release-root/packages",
            workspacePackages,
            publishScope: ["@fradser/pi-kit", "pi-b"],
            queryVersion(name, version) { queries.push(`${name}@${version}`); return undefined; },
            queryPublishedVersions() { return ["0.1.0"]; },
            packAndVerify(directory) {
              return { tarballPath: `${directory}.tgz`, cleanup: () => cleaned.push(directory) };
            },
            execFileSync(file, args, options) { publishes.push([file, args, options]); },
            useProvenance,
            logger: { log() {} },
          });
          return { queries, publishes, cleaned, published: result.published.map(({ name }) => name) };
        };
        console.log(JSON.stringify({ local: run(false), ci: run(true) }));
        """,
    )
    assert result.returncode == 0, result.stderr
    values = json.loads(result.stdout)
    local = values["local"]
    assert local["queries"] == ["@fradser/pi-kit@1.0.0", "pi-b@2.0.0"]
    assert [call[0] for call in local["publishes"]] == ["npm", "npm"]
    assert all(call[1][0] == "publish" and call[1][1].endswith(".tgz") for call in local["publishes"])
    assert all("--access" in call[1] and "public" in call[1] for call in local["publishes"])
    assert all("--provenance" not in call[1] for call in local["publishes"])
    assert all(call[2]["cwd"] == "/tmp/release-root" for call in local["publishes"])
    assert local["published"] == ["@fradser/pi-kit", "pi-b"]
    assert local["cleaned"] == ["/tmp/release-root/packages/kit", "/tmp/release-root/packages/b"]
    assert all("--provenance" in call[1] for call in values["ci"]["publishes"]), values["ci"]


def test_published_version_that_wins_the_publish_race_is_not_a_release_failure() -> None:
    """A version that landed first is already published, whichever stream says so.

    The main-branch retry runs the publisher immediately after the Changesets
    step published the same versions, and npm answers that version query from a
    staged record or a stale edge cache, so the write is rejected with 409
    Conflict. npm can report it on either captured stream, so both shapes are
    covered here; the documented retry contract skips already published versions
    safely either way.

    The failure fixture mirrors the real error shape: execFileSync reports the
    exit status and the registry text arrives on one captured stream.
    """
    result = run_node(
        """
        import { publishRelease } from "./scripts/publish-release.mjs";
        const conflictText =
          '[E409] 409 Conflict - PUT https://registry.npmjs.org/@fradser%2fpi-kit' +
          ' - Cannot publish over previously staged version "1.0.0".\\n';
        const run = (stream) => {
          const calls = [];
          const stdioModes = [];
          const messages = [];
          const result = publishRelease({
            rootDir: "/tmp/release-root",
            packagesDir: "/tmp/release-root/packages",
            workspacePackages: new Map([
              ["@fradser/pi-kit", { directory: "kit", version: "1.0.0" }],
              ["pi-b", { directory: "b", version: "2.0.0" }],
            ]),
            publishScope: ["@fradser/pi-kit", "pi-b"],
            queryVersion() { return undefined; },
            queryPublishedVersions() { return ["0.1.0"]; },
            packAndVerify(directory) {
              return { tarballPath: `${directory}.tgz`, cleanup() {} };
            },
            execFileSync(file, args, options) {
              calls.push(`${file} ${args.join(" ")}`);
              stdioModes.push(options.stdio);
              if (!args[1].endsWith("/kit.tgz")) return "";
              const error = new Error("Command failed: npm publish /tmp/release-root/packages/kit.tgz");
              error.status = 1;
              error.stdout = stream === "stdout" ? conflictText : "";
              error.stderr = stream === "stderr" ? conflictText : "";
              throw error;
            },
            useProvenance: false,
            logger: { log: (line) => messages.push(line) },
          });
          return { stream, calls, stdioModes, messages, published: result.published.map(({ name }) => name) };
        };
        console.log(JSON.stringify([run("stdout"), run("stderr")]));
        """,
    )
    assert result.returncode == 0, result.stderr
    cases = json.loads(result.stdout)
    assert [case["stream"] for case in cases] == ["stdout", "stderr"]
    for case in cases:
        assert len(case["calls"]) == 2, case
        assert case["published"] == ["@fradser/pi-kit", "pi-b"], case
        for mode in case["stdioModes"]:
            assert isinstance(mode, list) and mode[2] == "pipe", (
                "the publish child must pipe stderr, otherwise a registry conflict is unreadable: "
                f"{case['stream']} {mode}"
            )
        assert any("409 Conflict" in message for message in case["messages"]), case
        assert any("already published" in message for message in case["messages"]), case


def test_publish_failure_that_is_not_a_conflict_still_stops_the_release() -> None:
    result = run_node(
        """
        import { publishRelease } from "./scripts/publish-release.mjs";
        const forbidden = () => {
          const error = new Error("Command failed: npm publish /tmp/release-root/packages/kit.tgz");
          error.status = 1;
          error.stdout = "";
          error.stderr = Buffer.from("npm error code E403\\nnpm error 403 Forbidden - PUT https://registry.npmjs.org/@fradser%2fpi-kit\\n");
          return error;
        };
        const calls = [];
        const messages = [];
        let failure = null;
        try {
          publishRelease({
            rootDir: "/tmp/release-root",
            packagesDir: "/tmp/release-root/packages",
            workspacePackages: new Map([
              ["@fradser/pi-kit", { directory: "kit", version: "1.0.0" }],
              ["pi-b", { directory: "b", version: "2.0.0" }],
            ]),
            publishScope: ["@fradser/pi-kit", "pi-b"],
            queryVersion() { return undefined; },
            queryPublishedVersions() { return ["0.1.0"]; },
            packAndVerify(directory) {
              return { tarballPath: `${directory}.tgz`, cleanup() {} };
            },
            execFileSync(file, args) { calls.push(`${file} ${args.join(" ")}`); throw forbidden(); },
            useProvenance: false,
            logger: { log: (line) => messages.push(line) },
          });
        } catch (error) {
          failure = error.message;
        }
        console.log(JSON.stringify({ calls, messages, failure }));
        """,
    )
    assert result.returncode == 0, result.stderr
    values = json.loads(result.stdout)
    assert values["failure"] is not None, values
    assert "403 Forbidden" in values["failure"], "the registry text must survive the re-throw"
    assert len(values["calls"]) == 1, values
    assert any("403 Forbidden" in message for message in values["messages"]), values


def test_failed_ci_runs_report_a_workflow_error_annotation() -> None:
    """A failed publish is only diagnosable through annotations: the runner hides
    the step log behind repository admin rights, so the failure has to arrive as
    a workflow error command that keeps npm's own words."""
    feature = (REPO / "features" / "publish-provenance.feature").read_text(encoding="utf-8")
    assert "Scenario: A failed publish run is readable from the run annotations" in feature
    assert "function reportRunFailure" in SCRIPT
    assert r'::error::${message.replace(/\r?\n/g, "%0A")}' in SCRIPT
    assert 'process.env.GITHUB_ACTIONS === "true"' in SCRIPT
    assert "reportRunFailure(error instanceof Error ? error.message : String(error))" in SCRIPT


def test_pack_check_mode_covers_workspace_packages_without_registry_or_publish() -> None:
    result = run_node(
        """
        import { publishRelease } from "./scripts/publish-release.mjs";
        const workspacePackages = new Map([
          ["@fradser/pi-kit", { directory: "kit", version: "1.0.0" }],
          ["pi-b", { directory: "b", version: "2.0.0" }],
          ["pi-extra", { directory: "extra", version: "3.0.0" }],
        ]);
        const verified = [];
        const checked = publishRelease({
          workspacePackages,
          publishScope: ["@fradser/pi-kit", "pi-b"],
          verifyPackedManifest(directory) { verified.push(directory); },
          execFileSync() { throw new Error("registry or publish must not run in check mode"); },
          checkOnly: true,
          logger: { log() {} },
        });
        console.log(JSON.stringify({ names: checked.checked.map(({ name }) => name), verified }));
        """,
    )
    assert result.returncode == 0, result.stderr
    values = json.loads(result.stdout)
    assert values["names"] == ["@fradser/pi-kit", "pi-b", "pi-extra"]
    assert values["verified"] == [
        str(REPO / "packages" / "kit"),
        str(REPO / "packages" / "b"),
        str(REPO / "packages" / "extra"),
    ]


def test_packed_manifest_failure_uses_real_tar_format_without_publish(tmp_path: Path) -> None:
    tarball = tmp_path / "package.tgz"
    manifest = {"name": "demo", "version": "1.0.0", "dependencies": {"kit": "workspace:*"}}
    with tarfile.open(tarball, "w:gz") as archive:
        payload = json.dumps(manifest).encode("utf-8")
        info = tarfile.TarInfo("package/package.json")
        info.size = len(payload)
        archive.addfile(info, io.BytesIO(payload))

    result = run_node(
        f"""
        import {{ execFileSync as realExecFileSync }} from "node:child_process";
        import {{ verifyPackedManifest }} from "./scripts/publish-release.mjs";
        try {{
          verifyPackedManifest("packages/kit", {{
            execFileSync(file, args, options) {{
              if (file === "bun") return {json.dumps(str(tarball))};
              return realExecFileSync(file, args, options);
            }},
          }});
          console.log("unexpected-pass");
        }} catch (error) {{
          console.log(error.message);
        }}
        """,
    )
    assert result.returncode == 0, result.stderr
    assert "unresolved workspace protocol dependency" in result.stdout


def test_pack_validation_mode_is_registry_free_and_kit_first() -> None:
    feature = (REPO / "features" / "publish-provenance.feature").read_text(encoding="utf-8")
    assert "Pack validation can run without registry access" in feature
    assert '"@fradser/pi-kit"' in SCRIPT
    assert 'process.argv.includes("--check")' in SCRIPT


def test_workflow_runs_publish_script_after_version_commits() -> None:
    workflow = (REPO / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8")
    assert "publish: bun scripts/publish-release.mjs" in workflow
    assert "NPM_CONFIG_PROVENANCE" in workflow
    assert "oven-sh/setup-bun@v2" in workflow
    assert 'bun-version: "1.4.1"' in workflow
    assert "actions/setup-python@v7" in workflow
    assert "python3 -m pip install" in workflow
    assert "run: bun install --frozen-lockfile" in workflow
    assert "run: bun run check" in workflow
    assert "pnpm" not in workflow


def test_version_step_refreshes_the_bun_lockfile_before_publishing() -> None:
    """bun pm pack rewrites `workspace:*` from bun.lock, so a version bump that
    left the lockfile behind would publish consumers pinned to the old pi-kit.

    The step runs through a script because a bare `bun x changeset version` only
    reports "bun failed with exit code 1" when the release tree is wrong.
    """
    feature = (REPO / "features" / "publish-provenance.feature").read_text(encoding="utf-8")
    assert "Version bumps refresh the lockfile that packing reads" in feature
    assert "Scenario: A failed version step reports the tree it ran in" in feature
    workflow = (REPO / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8")
    assert "version: bash scripts/changeset-version.sh" in workflow
    script = (REPO / "scripts" / "changeset-version.sh").read_text(encoding="utf-8")
    assert "bun x changeset version" in script
    assert script.rstrip().endswith("bun install"), "the lockfile refresh must follow a successful bump"
    assert "::error::" in script


def test_pull_request_quality_workflow_runs_the_same_check() -> None:
    workflow = (REPO / ".github" / "workflows" / "quality.yml").read_text(encoding="utf-8")
    assert "pull_request:" in workflow
    assert "oven-sh/setup-bun@v2" in workflow
    assert 'bun-version: "1.4.1"' in workflow
    assert "actions/setup-python@v7" in workflow
    assert "permissions:\n  contents: read" in workflow
    assert "python3 -m pip install" in workflow
    assert "run: bun run check" in workflow
    assert "pnpm" not in workflow


def test_workflow_has_a_main_branch_publish_retry() -> None:
    workflow = (REPO / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8")
    assert "if: github.ref == 'refs/heads/main'" in workflow
    assert "bun scripts/publish-release.mjs" in workflow


def test_workflow_skips_retry_when_changesets_created_a_version_pr() -> None:
    workflow = (REPO / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8")
    assert "steps.changesets.outputs.hasChangesets != 'true'" in workflow
    assert "steps.changesets.outputs.has-changesets" not in workflow


def test_workflow_uses_node_24_compatible_actions() -> None:
    workflow = (REPO / ".github" / "workflows" / "release.yml").read_text(encoding="utf-8")
    assert "actions/checkout@v5" in workflow
    assert "actions/setup-node@v5" in workflow
    assert "pnpm/action-setup@v5" not in workflow
    assert "actions/checkout@v4" not in workflow
    assert "actions/setup-node@v4" not in workflow
    # Trusted publishing and provenance need npm >= 11.5.1 on the runner.
    assert "npm install --global npm@^11.5.1" in workflow


def test_publish_allowlist_covers_every_workspace_package_and_skill_router() -> None:
    assert '"pi-skill-router"' in SCRIPT
    assert '"pi-mattpocock"' not in SCRIPT
    assert '"pi-marketingskills"' not in SCRIPT
    import re
    match = re.search(r"PUBLISH_SCOPE\s*=\s*Object\.freeze\(\[(.*?)\]\)", SCRIPT, re.S)
    assert match, "PUBLISH_SCOPE not found in scripts/publish-release.mjs"
    scope = re.findall(r'"([^"]+)"', match.group(1))
    workspace_names = {
        json.loads(manifest.read_text(encoding="utf-8"))["name"]
        for manifest in sorted((REPO / "packages").glob("*/package.json"))
    }
    assert [name for name in scope if name not in workspace_names] == []
    assert sorted(workspace_names - set(scope)) == []


def test_publish_script_verifies_packed_manifest_before_publishing() -> None:
    feature = (REPO / "features" / "publish-provenance.feature").read_text(encoding="utf-8")
    assert "Publishing verifies packed packages contain no unresolved workspace protocols" in feature
    assert "verifyPackedManifest" in SCRIPT
    assert "workspace:" in SCRIPT


def test_installation_audit_supports_object_sources_and_sdk_path_forms() -> None:
    feature = (REPO / "features" / "package-root-entry.feature").read_text(encoding="utf-8")
    assert "Installation audit follows Pi package source forms" in feature

    import_result = run_node(
        """
        const module = await import("./scripts/check-installation.mjs");
        console.log(typeof module.checkInstallation);
        """,
    )
    assert import_result.returncode == 0, import_result.stderr
    assert import_result.stdout.strip() == "function"

    package_entries: list[object] = []
    for package_dir in sorted((REPO / "packages").iterdir()):
        manifest_path = package_dir / "package.json"
        if not manifest_path.is_file():
            continue
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        if not manifest.get("pi") and "pi-package" not in manifest.get("keywords", []):
            continue
        if manifest["name"] == "@fradser/pi-utils":
            package_entries.append({"source": f"npm:{manifest['name']}@{manifest['version']}", "extensions": []})
        elif manifest["name"] == "@fradser/pi-monitor":
            package_entries.append(package_dir.as_uri())
        else:
            package_entries.append(str(package_dir))

    with tempfile.TemporaryDirectory() as temp_dir:
        settings_path = Path(temp_dir) / "settings.json"
        settings_path.write_text(
            json.dumps({"packages": package_entries, "privateValue": "do-not-print"}),
            encoding="utf-8",
        )
        result = subprocess.run(
            ["node", "scripts/check-installation.mjs", str(settings_path)],
            cwd=REPO,
            capture_output=True,
            text=True,
            check=False,
        )

    assert result.returncode == 0, result.stdout + result.stderr
    assert "do-not-print" not in result.stdout


def test_installation_audit_diagnoses_entries_without_echoing_private_values(tmp_path: Path) -> None:
    settings_path = tmp_path / "settings.json"
    settings_path.write_text(
        json.dumps(
            {
                "packages": [
                    {"secret": "also-private"},
                    {"source": str(tmp_path / "private-package"), "token": "do-not-print"},
                    None,
                ]
            }
        ),
        encoding="utf-8",
    )
    result = subprocess.run(
        ["node", "scripts/check-installation.mjs", str(settings_path)],
        cwd=REPO,
        capture_output=True,
        text=True,
        check=False,
    )

    assert result.returncode == 1
    assert "DEAD     settings.packages[1]" in result.stdout
    assert "INVALID  settings.packages[0]" in result.stdout
    assert "settings.packages[1]" in result.stdout
    assert "settings.packages[2]" in result.stdout
    assert "do-not-print" not in result.stdout
    assert "also-private" not in result.stdout
    assert str(tmp_path) not in result.stdout


def test_installation_audit_reports_a_checkout_without_a_workspace_install(tmp_path: Path) -> None:
    """Given a configured local package whose runtime dependency is not linked
    When the installation audit resolves that package
    Then it reports the dependency as broken and names the install command
    And linking the dependency clears the finding.
    """
    workspace = tmp_path / "workspace"
    demo = workspace / "packages" / "demo"
    kit = workspace / "packages" / "kit"
    demo.mkdir(parents=True)
    kit.mkdir(parents=True)
    (kit / "package.json").write_text(json.dumps({"name": "@fradser/pi-kit", "version": "0.0.0"}), encoding="utf-8")
    (demo / "package.json").write_text(
        json.dumps(
            {
                "name": "@fradser/pi-demo",
                "keywords": ["pi-package"],
                "dependencies": {"@fradser/pi-kit": "workspace:*"},
            }
        ),
        encoding="utf-8",
    )
    settings_path = tmp_path / "settings.json"
    settings_path.write_text(json.dumps({"packages": [str(demo)]}), encoding="utf-8")

    def audit() -> dict[str, object]:
        result = run_node(
            f"""
            const {{ checkInstallation }} = await import("./scripts/check-installation.mjs");
            const lines = [];
            const result = checkInstallation({{
                settingsPath: {json.dumps(str(settings_path))},
                packagesDir: {json.dumps(str(workspace / "packages"))},
                logger: {{ log: (line) => lines.push(line) }},
            }});
            console.log(JSON.stringify({{ broken: result.broken, lines }}));
            """,
        )
        assert result.returncode == 0, result.stderr
        return json.loads(result.stdout)

    uninstalled = audit()
    assert [entry["dependencies"] for entry in uninstalled["broken"]] == [["@fradser/pi-kit"]]
    assert uninstalled["lines"][0] == (
        "BROKEN   packages/demo (@fradser/pi-demo) — @fradser/pi-kit does not resolve"
    )
    assert uninstalled["lines"][1].strip().startswith("fix: ")
    assert uninstalled["lines"][1].strip().endswith("install")

    linked = workspace / "node_modules" / "@fradser" / "pi-kit"
    linked.mkdir(parents=True)
    (linked / "package.json").write_text(json.dumps({"name": "@fradser/pi-kit", "version": "0.0.0"}), encoding="utf-8")

    installed = audit()
    assert installed["broken"] == []
    assert installed["lines"][0].startswith("OK: ")


def test_root_quality_feature_and_scripts_are_declared() -> None:
    feature = (REPO / "features" / "repository-quality.feature").read_text(encoding="utf-8")
    assert "The check command runs all local quality gates" in feature
    assert "Pull requests and releases share the quality gate" in feature
    assert "CI installs the Bun runtime required by package tests" in feature
    assert "Local publishing uses the repository quality gate" in feature

    manifest = json.loads((REPO / "package.json").read_text(encoding="utf-8"))
    assert manifest["scripts"]["test"] in ("python3 -m pytest packages tests", "uv run pytest packages tests") or "bun test" in manifest["scripts"]["test"]
    assert manifest["scripts"]["check"] == (
        "bun run test && bun run typecheck && bun run typecheck:e2e && bun run test:e2e"
        " && bun run pack:check && bun run check:agent-teams-packed"
    )
    assert manifest["scripts"]["typecheck:e2e"] == "bun x tsc --noEmit -p tsconfig.e2e.json"
    assert manifest["scripts"]["test:e2e"] == "node --import tsx --test --test-concurrency=1 tests/official-e2e/*.e2e.ts"
    assert manifest["scripts"]["typecheck"] == "bun x tsc --noEmit -p tsconfig.extensions.json"
    assert manifest["scripts"]["pack:check"] == "bun scripts/publish-release.mjs --check"
    assert manifest["scripts"]["publish"] == "bun run check && bun scripts/publish-release.mjs"
    assert manifest["workspaces"] == ["packages/*", "deprecated/tasks", "deprecated/plan-mode"]
    assert manifest["packageManager"].startswith("bun@")
    for documentation in [REPO / "README.md", REPO / "README.zh-CN.md", REPO / "AGENTS.md"]:
        text = documentation.read_text(encoding="utf-8")
        assert "pytest" in text
        assert "1.4.1" in text
