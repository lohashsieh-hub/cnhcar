# CNHCAR 部署與本機管理中心

發布管理中心應在 Windows 開發電腦執行。本機負責修改、測試、Git commit、推送 `main`、建立版本標籤，以及選擇版本。Ubuntu 只執行正式網站、資料庫和 Docker，並透過受限 SSH 命令接收部署與維護操作。

## Windows 本機管理中心

安裝與設定方式請依照 [本機管理中心操作說明](LOCAL-MANAGER.md)。啟動後會在 `http://127.0.0.1:4178` 開啟本機管理頁面，不會把 GitHub 憑證或 Ubuntu SSH 私鑰上傳。

管理中心提供：

- 檢查工作樹與差異，選擇提交檔案並推送 `main`。
- 確認本機 `main` 與 GitHub 同步後建立不可覆寫的 `vX.Y.Z` 標籤。
- 選擇 GitHub 版本並透過 SSH 部署至 Ubuntu。
- 查看服務狀態和日誌、啟停服務、備份與還原資料庫，以及調整系統網址和連接埠。

## Ubuntu 初次安裝

支援 Ubuntu Server 22.04、24.04、26.04 LTS，架構為 `amd64` 或 `arm64`。安裝前準備：

1. GitHub repository 的唯讀 SSH 私鑰放在 Ubuntu `/root/.ssh/`。
2. Windows 本機管理中心的 SSH 公鑰放在 Ubuntu，例如 `/root/.ssh/cnhcar_deploy.pub`。
3. Ubuntu SSH 主機可從 Windows 連線，並準備一個已推送至 GitHub 的版本標籤。

在 Ubuntu 執行：

```bash
sudo bash deploy/bootstrap.sh
```

安裝程式會部署所選版本、建立資料庫設定與第一位系統管理員，並安裝僅允許核准命令的 `cnhcar-deploy` SSH 帳號。它不會安裝 Ubuntu 網頁管理中心。

## 既有 Ubuntu 安裝遷移

依 [本機管理中心操作說明](LOCAL-MANAGER.md) 安裝受限 SSH 閘道、從 Windows 驗證狀態和部署功能。確認本機管理中心可正常操作後，再停用既有 Ubuntu 網頁管理容器。此操作會保留應用程式、資料庫設定和備份。

Ubuntu 本機緊急復原指令仍可使用：

```bash
sudo cnhcar-recovery status
sudo cnhcar-recovery start
sudo cnhcar-recovery stop
sudo cnhcar-recovery restart
sudo cnhcar-recovery logs api
sudo cnhcar-recovery backup
sudo cnhcar-recovery restore cnhcar-<timestamp>.dump
```
