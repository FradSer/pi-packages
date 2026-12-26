# Open Artifacts workflow example

This private extension adapts the menu proposed in [#20](https://github.com/FradSer/pi-packages/pull/20).
It runs from this checkout and stays outside the published workspaces.

Run `bun install` in the checkout, then start Pi in the project containing your
recipes with `pi -e /absolute/path/to/pi-packages/examples/artifact/index.ts`.
Use `/artifact` to open the menu. Escape cancels either picker.

| Command | Procedure |
| --- | --- |
| `/artifact publish` or `create` | Review a recipe and validate locally before requesting approval to create a page. |
| `/artifact update <id>` | Review the selected page and recipe before requesting approval to redeploy. |
| `/artifact status` | Ask for a read-only check of watched files. |
| `/artifact show <id>` or `inspect <id>` | Inspect the selected page after checking the remote instance. |

Update and Show offer a picker when no id is supplied in the TUI. Headless
calls require an explicit id. The extension reads ids and integer versions
from `.artifacts/manifest.json` and `.artifacts/manifest.local.json` in the
working directory. Local entries override shared ids. This manifest tracks
one versioned report.

```json
{ "artifacts": [{ "id": "weekly-report", "version": 2 }] }
```

Manifests must be regular files up to 1 MiB. Supported ids start with a letter
or digit and use ASCII letters, digits, underscores or hyphens (128 characters
maximum). Recipe paths, URLs and credentials from these files stay out of
the procedure message.

## Execution boundary

The extension sends a workflow to the current Pi session. It never runs a
shell command or connects to an instance itself. The agent may use its own
tools. Keep Pi's tool approvals enabled and review the recipe, target and
destination before allowing a write. The confirmation instruction guides the
model. Enforce access controls separately.

For CLI operations, set `OPEN_ARTIFACTS_CLI` to the absolute path of a
trusted, complete local Open Artifacts `artifact.mjs` installation. Configure
its instance and credentials separately. The original proposal omitted
four library modules imported by its scripts. This example therefore ships
no CLI, authentication helper, automatic update hook or default destination.

Run `bun test examples/artifact/tests` from the checkout to exercise the
menu and routing without a remote service.
