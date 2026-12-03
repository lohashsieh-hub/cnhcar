# Git Workflow

## Standard update routine

For each update you want to keep, use the same sequence in the Windows local manager:

1. Open **整理工作樹**, review the changed files, and choose **全選可提交檔案**. Credential and environment files are blocked from selection.
2. Enter one commit message and confirm. The manager commits the selected files and pushes `main` to GitHub.
3. Confirm the working tree is clean. Any file not selected remains uncommitted and blocks publishing a version tag.
4. Publish a new, unique version tag such as `v1.0.8`. The tag points at the `main` commit already pushed to GitHub.
5. Deploy that tag to Ubuntu. Deployment synchronizes the Ubuntu control repository to GitHub `main`, backs up the database, deploys the selected app tag, and checks health.

Use this routine for every update, including changes to the Windows local manager. Its interface is built locally by `deploy/start-local-manager.ps1`; Ubuntu deployment does not replace the Windows tool.

## Working tree rules

- The local manager only commits from `main`; switch back to `main` before using it.
- Review file diffs before committing. A clean working tree means there are no remaining changed or untracked files.
- Selecting only some files is allowed, but the other changes remain visible and prevent publishing until you handle them.
- The manager refuses pre-staged files, non-fast-forward pushes, and credential files. Do not force-add secrets to work around these protections.
- Publishing requires local `main` to match GitHub `main`; version tags are immutable.
- Ubuntu control synchronization stops if `/opt/cnhcar/control` contains local changes, so it never silently overwrites them.

## Repository and local data

- The Windows repository uses the configured GitHub `origin` for commits, tags, and deployment releases.
- Never commit `.env`, passwords, session secrets, database data, SSH private keys, `node_modules`, or build output.
- Local settings for the Windows manager are stored outside the repository in the current Windows user's application data directory.

## Test database isolation

Integration tests clear test tables. Do not run test suites concurrently against the same PostgreSQL database. Give each worktree a separate test database and set its `DATABASE_URL` in an ignored local `.env` file, or serialize test runs.
