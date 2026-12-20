# CNHCAR 部署與本機管理中心

發布管理中心應在 Windows 開發電腦執行。本機負責修改、測試、Git commit、推送 `main`、建立版本標籤，以及選擇版本。Ubuntu 只執行正式網站、資料庫和 Docker，並透過受限 SSH 命令接收部署與維護操作。

## Windows 本機管理中心

安裝與設定方式請依照 [本機管理中心操作說明](LOCAL-MANAGER.md)。啟動後會在 `http://127.0.0.1:4178` 開啟本機管理頁面，不會把 GitHub 憑證或 Ubuntu SSH 私鑰上傳。

管理中心提供：

- 檢查工作樹與差異，選擇提交檔案並推送 `main`。
- 確認本機 `main` 與 GitHub 同步後建立不可覆寫的 `vX.Y.Z` 標籤。
- 選擇 GitHub 版本並透過 SSH 部署至 Ubuntu。
- 查看服務狀態和日誌、啟停服務、管理資料庫備份與還原，以及調整系統網址和連接埠。本機管理中心只會操作設定中的 Ubuntu 主機。

網站「系統管理」保留資料庫備份、下載、刪除與還原，並可由瀏覽器將 USB 上的完整 PostgreSQL dump 上傳到伺服器。上傳只會驗證並加入資料庫備份清單，不會自動還原；還原需由管理員另行選取並確認，系統會先建立目前資料的安全備份。離線安裝包已包含核准的基礎資料快照；完整資料庫 dump 用於需要保留業務資料的重建。舊版系統備份檔不會因移除系統備份功能而自動刪除。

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

離線交付文件分兩個責任場域：

- [開發／打包端操作](offline/DEVELOPER.md)：家裡／開發端選定 release、製作完整安裝包或更新包、簽核及交付 USB。
- [資訊室操作手冊](offline/README.md)：資訊室收到 USB／檔案後，辨識用途、掛載複製、解壓、執行安裝／更新／災難重建及回報，不需要知道家裡打包細節。

交付物應明確標示用途、目標 Ubuntu／架構、release／離線版本、checksum及是否另附完整資料庫 dump。完整安裝包內含核准基礎資料快照；若災難重建要保留業務資料，另附完整資料庫 dump，安裝後由資訊室使用系統管理頁面上傳及確認還原。完整安裝與應用程式更新是不同交付物，不要互相替代。
