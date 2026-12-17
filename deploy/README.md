# CNHCAR 部署與本機管理中心

發布管理中心應在 Windows 開發電腦執行。本機負責修改、測試、Git commit、推送 `main`、建立版本標籤，以及選擇版本。Ubuntu 只執行正式網站、資料庫和 Docker，並透過受限 SSH 命令接收部署與維護操作。

## Windows 本機管理中心

安裝與設定方式請依照 [本機管理中心操作說明](LOCAL-MANAGER.md)。啟動後會在 `http://127.0.0.1:4178` 開啟本機管理頁面，不會把 GitHub 憑證或 Ubuntu SSH 私鑰上傳。

管理中心提供：

- 檢查工作樹與差異，選擇提交檔案並推送 `main`。
- 確認本機 `main` 與 GitHub 同步後建立不可覆寫的 `vX.Y.Z` 標籤。
- 選擇 GitHub 版本並透過 SSH 部署至 Ubuntu。
- 查看服務狀態和日誌、啟停服務、管理資料庫備份與還原，以及調整系統網址和連接埠。本機管理中心只會操作設定中的 Ubuntu 主機。

登入後的「系統管理」也提供程式與設定的系統備份／還原，以及資料庫備份／還原。系統備份包含可供離線還原的程式映像與設定，不含資料庫；備份檔以管理員設定的密碼加密。還原前會先保存目前資料，備份不會自動清除。請把重要備份下載並存放在另一個安全位置。

主站與本機管理中心已調整介面字級，瀏覽器維持一般縮放比例即可獲得較清楚的閱讀效果；紙本派車單與列印版字級不在此介面調整範圍。

## 網站登入期限

管理畫面右上角會顯示目前日期時間、登入使用者及自動登出倒數，並提供登出按鈕。使用者閒置 15 分鐘會自動登出；單次登入最長 12 小時，即使持續使用也需要重新登入。閒置或最長登入期限到期前 5 分鐘，網站會提醒使用者；閒置提醒可按「繼續使用」重新計算 15 分鐘，但不能延長 12 小時上限。關閉瀏覽器後登入狀態會保留，直到閒置或最長登入期限到期。公開派車申請頁不受此限制，表單上方會顯示目前日期與時間。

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

## 資訊室離線安裝

全新 Ubuntu 24.04 amd64 主機的離線安裝包與既有家用部署流程分開。從已發布 Git 標籤打包、映像與安裝步驟請見[離線安裝包說明](offline/README.md)。

### Windows 一鍵製作離線包（系統負責人）

在 Windows 專案資料夾確認已取得要打包的已測試 Git 標籤，並將核准的初始資料 dump 放在 `deploy\offline\artifacts\master-data`。在檔案總管開啟 `deploy\offline`，對 `Run-Offline-Package.ps1` 按右鍵，選擇「使用 PowerShell 執行」，再依畫面選擇 Git 標籤；若有多份資料 dump，也會顯示清單供選擇。

打包器沿用歷史對照 `v1.4.7` → `1.0.0`、`v1.4.8` → `1.0.1`，新標籤會自動分配下一個離線包版本。對照記錄保存在被 Git 忽略的 `deploy\offline\artifacts\package-version-map.json`；更換開發電腦或重新複製專案時，請保留此檔案以延續標籤對照。離線包會輸出至 `deploy\offline\artifacts\packages` 下的新資料夾，不會覆寫既有包。此流程會以所選標籤及資料 dump 製作離線包，不會修改 Git 標籤、既有 Docker Compose 或家用伺服器部署流程。
