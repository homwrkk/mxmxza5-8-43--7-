# GitHub Repository Setup Checklist

Use this checklist whenever a repository is imported or created. Repository files (agent instructions, CI, Dependabot config, `.gitignore`) come with the code. GitHub settings and rulesets do not, so this checklist and `scripts/github-security-setup.ps1` apply them.

## Before you start (once per computer)

1. Install the GitHub CLI if `gh` is not available:
   ```
   winget install --id GitHub.cli
   ```
2. Log in:
   ```
   gh auth login
   ```
3. Confirm your account has **admin** access to the repository. The script stops if it does not.

## Step 1: Confirm the repository files are present

- [ ] `AGENTS.md`
- [ ] `.gitignore`
- [ ] `.github/workflows/ci.yml`
- [ ] `.github/dependabot.yml`
- [ ] `scripts/github-security-setup.ps1`

## Step 2: Run the script

Option A: from the repository root (the folder containing `scripts`). Do not `cd` anywhere first, because `.\scripts\...` is relative to the current folder:

```
powershell -ExecutionPolicy Bypass -File .\scripts\github-security-setup.ps1 OWNER/REPO
```

Option B: from the saved copy folder, using the script that lives outside the repo (for example `C:\Scripts`):

```
cd C:\Scripts
powershell -ExecutionPolicy Bypass -File .\github-security-setup.ps1 OWNER/REPO
```

Replace `OWNER/REPO` with the repository, for example `imprst/mxmxza5-8-43--5-`.

### Where the script lives

- GitHub (always current): https://github.com/imprst/mxmxza5-8-43--5- at `scripts/github-security-setup.ps1`
- Saved copy on this computer: `C:\Scripts\github-security-setup.ps1`
- Local repository folder: _(add the path here)_

Every step should print `[ok]`:

- [ ] Dependabot alerts
- [ ] Dependabot security updates
- [ ] Private vulnerability reporting
- [ ] CodeQL default setup
- [ ] Secret scanning, push protection
- [ ] Ruleset `Protect main`
- [ ] Verify secret scanning settings
- [ ] Verify Dependabot alerts

If a step prints `[fail]`, read the message beneath it, fix that setting, and run the script again. Running it again is safe.

## Step 3: Turn on the settings the script cannot set

- [ ] **Dependabot malware alerts:** Settings > Advanced Security > Dependabot malware alerts > Enable
- [ ] **Dependency graph:** Settings > Advanced Security > Dependency graph is On

## Step 4: Run CI once

- [ ] Open a pull request or push to `main` so the CI workflow runs at least once. The `checks` status requirement in the ruleset cannot be met until this has happened.

## Step 5: Verify in GitHub Settings

Open Settings > Advanced Security and Settings > Rules.

**Manual (you must turn these on yourself):**

- [ ] Dependency graph: On
- [ ] Malware alerts: On

**Set by the script (check only):**

- [ ] Private vulnerability reporting: enabled
- [ ] Dependabot alerts: On
- [ ] Dependabot security updates: On
- [ ] CodeQL analysis: Default setup, configured
- [ ] Secret Protection: enabled, with Push protection On
- [ ] Rules > `Protect main`: Active, targets `main`, bypass list empty
- [ ] `Protect main` > Require status checks: `checks` is listed

## Known gaps

- **Secret scanning non-provider patterns:** GitHub reports this as disabled and does not show a toggle for this repository. The script does not set or check it.
- **Secret scanning validity checks:** GitHub reports this as disabled. The script does not set or check it. It is a minor option and can be ignored.
- **AI Scan options, Grouped security updates, Agentic autofix:** off, and the script does not set them.

## How the ruleset affects your work

- Nobody can push directly to `main`, including repository admins, because the ruleset has no bypass list.
- Changes go through a branch and a pull request.
- A pull request can merge only after the `checks` status passes.
- Dependabot pull requests follow the same rules.
