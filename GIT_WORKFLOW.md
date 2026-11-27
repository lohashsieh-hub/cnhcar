# Git Workflow

## Repository Scope

This repository is local to `D:\cnhcar`. It does not include or modify the pet management system repository. No remote is configured; add one only after the agency approves a Git hosting service.

## Start a Feature

From PowerShell:

```powershell
Set-Location D:\cnhcar
git status --short
git switch -c feature/short-name
```

Use a descriptive branch name such as `feature/trip-mileage` or `fix/request-scope`. Keep each branch focused on one feature or fix.

## Review and Commit

Before committing, run the relevant backend tests and front-end build, then inspect exactly what will be committed:

```powershell
git status --short
git diff
git add backend/src/server.js frontend/src/App.jsx
git diff --cached
git commit -m "feat: add trip mileage recording"
```

Stage only files belonging to the change. Never commit `.env`, passwords, session secrets, database data, `node_modules`, or build output.

## Finish a Feature

After the feature is verified:

```powershell
git switch main
git merge --no-ff feature/short-name
git branch -d feature/short-name
```

If the merge has conflicts, resolve them and rerun the affected tests before continuing.

## Parallel Worktrees

`git worktree` requires at least one commit in the repository. After reviewing and making the initial baseline commit, a second feature can use a separate directory:

```powershell
git worktree add ..\cnhcar-trip-mileage -b feature/trip-mileage main
git worktree list
git worktree remove ..\cnhcar-trip-mileage
```

Each worktree shares the same Git history but has its own files and branch. Do not remove a worktree with uncommitted changes unless you intend to discard them.

## Test Database Isolation

The integration tests clear test tables. Do not run test suites concurrently against the same PostgreSQL database. Give each worktree a separate test database and set its `DATABASE_URL` in an ignored local `.env` file, or serialize test runs.

## Current Setup

- Default branch: `main`; create a focused feature branch for each task
- Remote: none
- Initial baseline and feature commits exist
- LINE/Google authentication and production Git hosting: not configured
