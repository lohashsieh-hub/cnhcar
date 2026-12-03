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
powershell -ExecutionPolicy Bypass -File .\deploy\start-local-manager.ps1
```

It opens `http://127.0.0.1:4178`. Keep the PowerShell window open while using the manager. The application binds to localhost and stores its connection settings under the current Windows user's application data directory.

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

For a passphrase-protected key, load it into the Windows OpenSSH agent with `ssh-add "$env:USERPROFILE\.ssh\cnhcar_deploy"`, then leave the private-key path blank in the manager.

After confirming deployments and maintenance work from the local manager, remove the old Ubuntu web manager while preserving the application and backups:

```powershell
scp .\deploy\remote-control\disable-web-manager.sh admin@UBUNTU_HOST:/tmp/
ssh admin@UBUNTU_HOST "sudo bash /tmp/disable-web-manager.sh"
```

## Release and deploy

1. Modify and test the application locally.
2. In the local manager, review the changed file list, select the files to commit, enter a commit message, and confirm. The manager commits and pushes `main`; it refuses non-`main` branches, pre-staged changes, and non-fast-forward pushes.
3. Enter a new version such as `V1.0.8`. The manager checks that local `main` exactly matches GitHub `main`, creates the immutable `v1.0.8` tag, and pushes the tag.
4. Select the tag and choose **備份並部署**. Ubuntu fetches that tag, backs up the database, deploys it, checks health, and uses its existing rollback flow if deployment fails.

The manager intentionally does not automatically run arbitrary test commands or delete working-tree files. Review the changed files and test locally before publishing. Credentials and environment files are excluded from selection.
