# Windows local release manager

The release manager runs on the Windows development computer. It reads and updates the local Git working tree, pushes commits and version tags through the local Git credential, then connects to Ubuntu over a restricted SSH command gateway to deploy the selected tag and perform maintenance.

## Start the manager

Install Node.js 22 or newer, then install the project dependencies once:

```powershell
npm.cmd --prefix frontend ci
npm.cmd --prefix backend ci
```

Start the local manager from the project directory:

```powershell
powershell.exe -NoExit -ExecutionPolicy Bypass -File .\deploy\start-local-manager.ps1
```

The script keeps a visible PowerShell window open, shows build and server messages, and opens `http://127.0.0.1:4178` when the manager is ready. Keep the window open while using the manager; press `Ctrl+C` to stop it. If startup fails or port 4178 is already occupied, the message stays visible. The application binds to localhost and stores its connection settings under the current Windows user's application data directory.

## Pair it with Ubuntu once

Create a dedicated Windows SSH key for deployment control:

```powershell
ssh-keygen -t ed25519 -f "$env:USERPROFILE\.ssh\cnhcar_deploy"
```

For a new Ubuntu installation, copy this public key to `/root/.ssh/cnhcar_deploy.pub` before running `deploy/bootstrap.sh`. The bootstrap script installs the restricted SSH gateway automatically.

Copy the public key and the two gateway scripts to Ubuntu using an existing administrator SSH account:

```powershell
scp "$env:USERPROFILE\.ssh\cnhcar_deploy.pub" admin@UBUNTU_HOST:/tmp/cnhcar_deploy.pub
scp .\deploy\remote-control\gateway.sh .\deploy\remote-control\install.sh admin@UBUNTU_HOST:/tmp/
ssh admin@UBUNTU_HOST "sudo bash /tmp/install.sh /tmp/cnhcar_deploy.pub"
```

The installer creates a dedicated `cnhcar-deploy` account. Its SSH key is restricted to the `cnhcar` command gateway; it cannot open a shell or forward ports. Before using the manager, connect once and verify the Ubuntu host key fingerprint through a trusted channel:

```powershell
ssh -i "$env:USERPROFILE\.ssh\cnhcar_deploy" cnhcar-deploy@UBUNTU_HOST cnhcar status
```

In the local manager, enter the Ubuntu host, SSH user `cnhcar-deploy`, port `22`, and the private key path. The private key stays on Windows. GitHub authentication also stays in the local Git credential manager or SSH agent.

The database backup page always shows the configured Ubuntu host. This manager operates only on that configured host; check the host before creating, restoring, downloading, or deleting a backup. Changing the host is allowed, but the new host must have its SSH key installed and its host fingerprint verified. The manager does not automatically connect to company servers installed from an offline package.

Database backups are kept until an operator deletes them. Download important backups and store them on a separate device; a backup left only on the Ubuntu host can be lost with that host.

For a passphrase-protected key, load it into the Windows OpenSSH agent with `ssh-add "$env:USERPROFILE\.ssh\cnhcar_deploy"`, then leave the private-key path blank in the manager.

The former Ubuntu web manager on port 9090 is no longer used. After confirming the Windows local manager can connect and perform maintenance, remove the legacy manager container, image, and manager-only settings. This standalone cleanup script keeps the main application settings (`app.env`), application containers, database, releases, and backups. Copy it to Ubuntu before the control repository is updated to a version that removes the old manager files:

```powershell
scp .\deploy\remote-control\disable-web-manager.sh admin@UBUNTU_HOST:/tmp/
ssh admin@UBUNTU_HOST "sudo bash /tmp/disable-web-manager.sh"
```

## Release and deploy

1. Modify and test the application locally.
2. In **整理工作樹**, review the changed files and choose **全選可提交檔案**. Enter one commit message for this update and confirm. The manager commits and pushes `main`; credentials and environment files remain blocked.
3. In **建立版本標籤**, enter a new version such as `V1.0.8`. Publishing requires `main` to match GitHub and the working tree to be clean. The immutable tag points at the pushed commit.
4. In **部署版本**, select the new tag and choose **備份資料庫並部署**. Ubuntu first synchronizes its control repository to GitHub `main`, then backs up the database, deploys the selected application tag, and checks health. It uses the existing rollback flow if application deployment fails.

This is the standard workflow for every update, including changes that only affect the Windows local manager. The local manager UI is rebuilt by `start-local-manager.ps1`; Ubuntu deployment does not replace the Windows tool.

### One-time setup for an existing Ubuntu host

Fresh installations already have the synchronization logic. Before the first deployment from an existing host, update its control checkout once using an administrator SSH session. First verify the control repository has no local changes:

```bash
sudo git -C /opt/cnhcar/control status --short
```

Only if the output is empty, synchronize it:

```bash
sudo git -C /opt/cnhcar/control fetch origin main && sudo git -C /opt/cnhcar/control checkout --detach FETCH_HEAD
```

If status shows changes, stop and review them before synchronizing. Future deployments perform this check and synchronization automatically; they stop safely if the control checkout is modified.

The manager does not automatically run arbitrary test commands or delete working-tree files. Review the changes and test locally before publishing. Files containing credentials are excluded from selection.
