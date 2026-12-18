# 離線交付物製作與簽核（開發端）

本文件供家裡／開發端使用。資訊室不需要閱讀本文件，只需要交付包內的操作說明。

## 文件分工

- 本文件：打包工具、映像、release tag、初始資料及交付簽核。
- [README.md](README.md)：資訊室收到 USB／交付檔後的操作手冊。
- 完整安裝包：新主機、重灌或災難重建。
- 更新包：已有系統修 BUG／套用已驗證程式更新。

## Windows 一鍵入口

在檔案總管開啟 `deploy\offline`，對 `Run-Offline-Package.ps1` 或 `Run-CNHCAR-Offline.ps1` 按右鍵，選擇「使用 PowerShell 執行」。工具會詢問：

1. 建立完整安裝／重灌／災難重建包。
2. 建立應用程式更新包。

若右鍵執行遭政策阻擋，請依組織核准方式執行或簽章腳本，不要要求資訊室調整 PowerShell 執行策略。

## 製作完整安裝包

前置：

- 已取得要交付的已測試 Git tag。
- Docker Desktop／Docker daemon 可執行。
- `git`、`docker`、`tar` 在 PATH。
- 核准初始資料 dump 放在 `deploy\offline\artifacts\master-data`，檔名符合 `cnhcar-master-data-*.dump`。

執行完整安裝包產生器，或由 launcher 選擇完整安裝模式：

```powershell
powershell -ExecutionPolicy Bypass -File .\deploy\offline\Run-CNHCAR-Offline.ps1
```

產生器會：

- 驗證 Git tag、commit及本機映像環節。
- 建置 API／Web 映像。
- 使用 PostgreSQL 16 Alpine 映像。
- 從核准 dump 建立限定的初始資料 SQL。
- 裝載 Ubuntu 24.04 amd64 Docker離線套件。
- 儲存三個 runtime images。
- 寫入 `METADATA`、`SHA256SUMS`及操作說明。
- 在 artifacts 的 packages／資料夾產生 tar.gz。

目前完整安裝包預設為 Ubuntu 24.04 amd64。未驗證 Ubuntu 組合仍需由家裡端實機驗證，不要將未測試結果直接交付。

## 製作應用程式更新包

執行 launcher，選擇更新包模式：

```powershell
powershell -ExecutionPolicy Bypass -File .\deploy\offline\Run-CNHCAR-Offline.ps1
```

依提示輸入：

- 目標 release tag。
- 目前安裝的離線版本。
- 新離線版本。
- 目標 Ubuntu（目前預設 24.04）。

更新包產生器會建置目標 API／Web／PostgreSQL映像，包含 `update.sh`、`METADATA`、`SHA256SUMS`。更新包不是完整安裝包，不應在既有安裝上重建資料庫或重匯入初始資料。

若新版本有資料庫 schema 變更，更新包需要包含／確認相同版本的 migration，並在測試主機實際套用後才交付。

## 交付前簽核

至少確認：

- 完整安裝與更新用途分開。
- release tag、commit、離線版本、目標 Ubuntu及架構正確。
- 交付檔可在乾淨目標環境重建。
- checksum 可由另一台 Windows／Ubuntu 驗證。
- 完整安裝的初始資料是核准 snapshot。
- 災難重建的完整 dump 與目標 schema／PostgreSQL major 相容。
- 更新來源版本與既有安裝版本一致。
- 更新包已在舊版本測試機套用成功。
- 備份、健康檔查、主要功能及失敗回復已驗證。
- USB／分享位置權限受限。

建議交付清單：

```text
檔案名稱：
用途：完整安裝／更新／災難重建
目標 Ubuntu：
架構：
CNHCAR release tag：
離線版本：
來源 commit：
資料快照／dump：
checksum：
是否需要停機：
已知限制：
驗證記錄：
聯絡窗口：
```

## 不要交給資訊室的內容

除非有另外核准，不要把以下內部資料放入交付 USB：

- 完整開發 repository／`.git`。
- 開發用密碼、SSH 金鑰、憑證。
- 未核准或未匿名化的 dump。
- 開發機暫存、build cache、node_modules。
- 內部打包工具的實作細節。

打包與簽核完成後，將核准交付檔及資訊室操作說明交給資訊室。
