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
- 從目前正式伺服器資料庫產生的核准基礎資料 dump 放在 `deploy\offline\artifacts\master-data`，檔名符合 `cnhcar-master-data-*.dump`。

### 從目前伺服器建立最新核准基礎資料 dump

在正式 Ubuntu 伺服器執行以下命令。這個 dump 只包含五張核准基礎資料表及其序列值，不會包含派車、出勤等業務資料；請勿使用完整資料庫備份替代：

```bash
set -e
SNAPSHOT="/home/cnh/cnhcar-master-data-$(date -u +%Y%m%dT%H%M%SZ).dump"
sudo docker compose --project-name cnhcar \
  --env-file /var/lib/cnhcar-manager/app.env \
  -f /opt/cnhcar/releases/deploy/compose.yml \
  exec -T db pg_dump -U postgres -d cnhcar \
  --format=custom --data-only --no-owner --no-acl \
  --table=public.units \
  --table=public.persons \
  --table=public.vehicles \
  --table=public.medical_institutions \
  --table=public.daily_itinerary_templates \
  > "$SNAPSHOT"
test -s "$SNAPSHOT"
sudo docker compose --project-name cnhcar \
  --env-file /var/lib/cnhcar-manager/app.env \
  -f /opt/cnhcar/releases/deploy/compose.yml \
  exec -T db pg_restore --list < "$SNAPSHOT"
sha256sum "$SNAPSHOT"
printf 'Created: %s\n' "$SNAPSHOT"
```

先確認伺服器上的清單與 SHA-256，再把檔案複製到 Windows 開發電腦。以下以 SSH 帳號 `cnh`、伺服器 IP `192.0.2.10` 為例，請替換成實際值並在 repository 根目錄執行：

```powershell
New-Item -ItemType Directory -Force .\deploy\offline\artifacts\master-data | Out-Null
scp cnh@192.0.2.10:/home/cnh/cnhcar-master-data-<UTC時間>.dump .\deploy\offline\artifacts\master-data\
Get-FileHash .\deploy\offline\artifacts\master-data\cnhcar-master-data-<UTC時間>.dump -Algorithm SHA256
```

確認 Windows 顯示的 SHA-256 與 Ubuntu 輸出完全相同。將 `<UTC時間>` 換成實際檔名中的時間。此快照應在每次要更新離線包基礎資料時，重新從當時的正式資料庫建立；不要只沿用舊的 master-data dump。

執行完整安裝包產生器，或由 launcher 選擇完整安裝模式：

```powershell
powershell -ExecutionPolicy Bypass -File .\deploy\offline\Run-CNHCAR-Offline.ps1
```

產生器會：

- 驗證 Git tag、commit及本機映像環節。
- 建置 API／Web 映像。
- 使用 PostgreSQL 16 Alpine 映像。
- 嚴格驗證 dump 只包含五張核准基礎資料表及其序列值，再轉成安裝時使用的 `master-data.sql`；同時記錄快照 ID 及來源 SHA-256。
- 裝載 Ubuntu 24.04 amd64 Docker離線套件。
- 儲存三個 runtime images。
- 寫入 `METADATA`、`SHA256SUMS`及操作說明。
- 在 artifacts 的 packages／資料夾產生 tar.gz。

目前完整安裝包預設為 Ubuntu 24.04 amd64。未驗證 Ubuntu 組合仍需由家裡端實機驗證，不要將未測試結果直接交付。

`master-data.sql` 只供全新安裝初始化基礎資料使用，不含目前伺服器的完整業務資料。完整安裝包會帶入這份快照；不需要再把原始 master-data `.dump` 單獨交給資訊室。

### 交付 USB 檔案

- **只建全新系統、不保留目前業務資料：**交付完整安裝包 tar.gz、資訊室操作手冊及交付清單／checksum。
- **新建系統並保留目前所有資料：**除上述檔案外，另從正式系統管理頁面的「資料庫備份」建立或選取最新的完整資料庫備份並下載，將完整 `cnhcar-<時間>.dump` 一起放到 USB。不要把限定五張表的 `cnhcar-master-data-*.dump` 當成完整備份。

完整資料庫 dump 可能含個人及業務敏感資料，僅在核准時複製到 USB，並依組織規定保管。USB checksum 建議以 Windows PowerShell 在放入 USB 前產生，列出實際要交付的 tar.gz 與完整 dump：

```powershell
# 先把從伺服器下載的完整 .dump 放在 repository 根目錄；只交付新系統時不需要第二個 Get-Item。
$files = @(
  Get-Item .\deploy\offline\artifacts\packages\cnhcar-offline-<版本>-ubuntu-24.04-amd64.tar.gz
  Get-Item .\cnhcar-<完整資料庫備份時間>.dump
)
$lines = foreach ($file in $files) {
  $hash = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
  "$hash  $($file.Name)"
}
$lines | Set-Content -Encoding ascii .\DELIVERY-SHA256.txt
```

若只交付全新安裝包，從 `$files` 移除完整 dump 那一行。USB 根目錄建議包含 tar.gz、（若核准）完整資料庫 dump、`DELIVERY-SHA256.txt`、交付清單，以及本文件所連結的資訊室手冊。

若要取得目前伺服器的完整資料庫 dump，可在 CNHCAR「系統管理 > 資料庫備份與還原」按「建立資料庫備份」，等待完成後在資料庫備份清單下載該檔；已有最新備份時可直接下載。下載的 `cnhcar-<時間>.dump` 包含完整資料庫，與前述只作初始資料的 `cnhcar-master-data-*.dump` 不同。只有交付用途需要保留業務資料時，才將此完整 dump 加入 USB。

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
- 完整安裝包內的初始資料來自最新核准 snapshot，`METADATA` 中的 snapshot ID／來源 SHA-256 與簽核記錄相符。
- 如交付完整 dump，確認其來源、備份時間、SHA-256、完整資料用途及目標 PostgreSQL／程式版本相容。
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
