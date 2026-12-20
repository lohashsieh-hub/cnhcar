# CNHCAR 資訊室離線安裝、更新及災難重建操作手冊

本手冊只描述資訊室收到家裡／系統負責人交付的 USB 或檔案後要做什麼。不需要知道家裡的程式建置、打包或 Docker 映像製作。

## 先確認交付物用途

請先查看交付清單，不要猜：

| 用途 | 使用的檔案／情境 | 是否保留既有資料 |
|---|---|---|
| 第一次安裝／重灌 | 完整安裝包 | 否；會建立乾淨資料庫 |
| 應用程式更新 | 更新包 | 是；保留既有資料庫 |
| 新建系統並保留目前資料 | 完整安裝包 + 完整資料庫 dump | 是；安裝後由系統管理頁面上傳並還原 |

完整安裝包已含核准的基礎資料快照。只有需要保留來源系統的所有資料（包括業務資料）時，才會另附完整資料庫 dump。若交付物沒有標示用途、版本、目標 Ubuntu／架構、核准日期或 dump checksum，先停止並聯絡交付者，不要自行嘗試。

## 從 USB 複製到 Ubuntu 主機

以下步驟適用一般可卸除 USB。若組織使用唯讀共享資料夾，請改用該共享位置；不要任意格式化 USB。

1. 插入核准 USB。
2. 查看裝置：

   ```bash
   lsblk -f
   ```

3. 以實際分割區名稱取代 `/dev/sdX1`，掛載唯讀：

   ```bash
   sudo mkdir -p /mnt/cnhcar-usb
   sudo mount -o ro /dev/sdX1 /mnt/cnhcar-usb
   ls -l /mnt/cnhcar-usb
   ```

4. 確認交付清單上的檔名、用途及版本，並在 USB 目錄中驗證 checksum：

   ```bash
   cd /mnt/cnhcar-usb
   sha256sum --check DELIVERY-SHA256.txt
   ```

   若檔名或 checksum 不符，停止並聯絡交付者。

5. 複製完整安裝包或更新包到家目錄：

   ```bash
   cp /mnt/cnhcar-usb/<交付檔名> ~/
   ```

   完整資料庫 dump 不必手動放入伺服器備份資料夾。稍後需由瀏覽器從 USB 選取上傳；請將 USB 接在執行 CNHCAR 管理頁面瀏覽器的電腦上。若只把 USB 接在 Ubuntu 主機，請用組織核准方式將 dump 移至瀏覽器電腦後再上傳。

6. 卸載並拿走 USB：

   ```bash
   sudo umount /mnt/cnhcar-usb
   ```

不要在主機上直接執行 USB 內的未知腳本。只執行交付清單指定的檔案。

## 解壓及驗證交付包

完整安裝包若檔名是：

```text
cnhcar-offline-<版本>-ubuntu-24.04-amd64.tar.gz
```

執行：

```bash
mkdir -p ~/cnhcar-offline-install
tar -xzf ~/cnhcar-offline-<版本>-ubuntu-24.04-amd64.tar.gz -C ~/cnhcar-offline-install
cd ~/cnhcar-offline-install/bundle
ls -l
```

更新包若檔名是：

```text
cnhcar-update-<來源版本>-to-<目標版本>.tar.gz
```

執行：

```bash
mkdir -p ~/cnhcar-update
tar -xzf ~/cnhcar-update-<來源版本>-to-<目標版本>.tar.gz -C ~/cnhcar-update
cd ~/cnhcar-update/bundle
ls -l
```

若已在 USB 根目錄執行 `sha256sum --check DELIVERY-SHA256.txt`，可繼續解壓。否則可先驗證：

```bash
sha256sum <交付檔名>
```

再與交付清單／檔案旁的 checksum 比對。安裝或更新腳本也會檢查 bundle 內的 `SHA256SUMS`；比對失敗應停止。

## 情境 A：第一次安裝／重灌

### 執行前先確認

- 主機是新機、重灌機或核准用於重灌的主機。
- 資料庫會建立乾淨的新 volume，不保留舊主機資料。
- 已記下主機的內部 IPv4 位址及可用 port。
- 安裝包目標 Ubuntu／架構與主機相符；若交付者標示未驗證組合，不要自行假定可用。
- 準備 Ubuntu 管理員權限。
- 若是災難重建，請改走下方情境 C，不要只執行第一次安裝。

### 執行完整安裝

在已解壓的 `bundle` 目錄執行：

```bash
sudo bash install.sh
```

依提示輸入：

1. 主機已設定且可連線的內部 IPv4。
2. 未被使用的 port：`80` 或 `1024-65535`。

若主機已有 Docker，daemon 必須正在執行且不要由安裝器自動啟動既有 Docker。若主機未安裝 Docker，而套件目標與主機 Ubuntu 不符，安裝器會停止。

若主機 Ubuntu／套件組合未列為完全驗證，安裝器會顯示警告。只有交付者核准此組合時才輸入要求的確認字串；若對方未核准，選擇取消並回報。

### 建立第一個 CNHCAR 管理員

健康檔查通過後，安裝器會要求建立第一個 CNHCAR 管理員。密碼輸入時不會顯示：

- CNHCAR 帐號。
- 電子郵件。
- 初始密碼，至少 8 個字元、最多 128 字元。
- 再輸入一次相同密碼。

若建立失敗或取消，重試下列互動式命令，不要刪除 volume 或重跑完整安裝：

```bash
sudo docker compose --project-name cnhcar_offline \
  --env-file /opt/cnhcar-offline/.env \
  -f /opt/cnhcar-offline/compose.yml \
  exec -it api npm run create-admin
```

安裝成功後記錄終端機顯示的 CNHCAR 網址、主機 IP、port及安裝版本。

### 完成確認

至少確認：

- 網站可開啟。
- 管理員可登入。
- 健康檔查正常。
- 網址／port符合交付清單。
- 沒有修改或刪除既有資料，除非是核准的重灌。

完整安裝包會匯入核准的五張基礎資料表快照，不是來源系統的完整資料庫還原。若只要乾淨新系統，到此完成，不要上傳或還原完整資料庫 dump。

## 情境 B：已有系統套用應用程式更新

### 執行前先確認

- 主機已有正常運作的 CNHCAR 離線安裝。
- 更新包交付清單中的來源版本與目前安裝版本一致。
- 已安排維護視窗及資料庫備份下載位置。
- 不要刪除 `cnhcar_offline_pgdata`。

在已解壓的 `bundle` 目錄執行：

```bash
sudo bash update.sh
```

更新器會顯示目前／目標版本、主機 Ubuntu／架構及資料風險。若主機組合未列為完全驗證，只有交付者核准時才繼續。

更新器正常流程包括：

1. 驗證 bundle checksum。
2. 確認來源版本與目前安裝一致。
3. 建立資料庫 dump。
4. 儲存目前映像及設定作回復用。
5. 載入更新映像並啟動。
6. 執行健康檔查。

成功時保留終端機紀錄及備份位置。失敗或逾時時更新器會嘗試回復舊映像；無論回復是否成功，都保留：

- 終端機輸出。
- `/var/backups/cnhcar-offline/cnhcar-*.dump`。
- 主機 Ubuntu／Docker狀態。

不要自行刪除舊映像、資料庫 volume 或備份來「處理失敗」。

## 情境 C：新建系統並還原完整資料

只有交付清單明確指定此用途才執行。此流程會以來源完整資料庫取代剛安裝的資料庫：

1. 使用相容的完整安裝包建立乾淨目標系統。
2. 建立第一個 CNHCAR 管理員並登入。
3. 使用「系統管理」的資料庫備份與還原頁面上傳、驗證並明確還原完整資料庫 dump。
4. 使用來源系統的帳號登入並驗證。

執行前先確認：

- 完整安裝包、程式版本、資料庫 dump、PostgreSQL major及目標 schema 相容。
- dump 是交付清單指定的完整業務資料庫 custom-format `.dump`，不是 `cnhcar-master-data-*.dump` 或安裝包內的 `master-data.sql`。
- 已核准的停機與備份窗口。
- dump 的備份日期／來源主機。
- 交付者提供的 SHA-256 與 dump 相符。
- 已從交付者安全取得來源系統的 CNHCAR 管理員帳號及密碼。完整 dump 會取代新系統資料庫中的使用者帳號；安裝時建立的第一個管理員帳號不會保留。

先依情境 A 完成安裝、建立第一位管理員並登入。插入含完整資料庫 dump 的 USB，在「系統管理 > 資料庫備份與還原」操作：

1. 在「從 USB 上傳資料庫 dump」選擇交付的完整 `cnhcar-<時間>.dump`，按「上傳並驗證」。檔案上限為 10 GB。
2. 等待上傳與格式驗證完成。系統會驗證 PostgreSQL custom-format，並拒絕只有基礎資料表內容的 seed dump；上傳只加入備份清單，不會自動還原。
3. 將頁面顯示的 SHA-256 與 `DELIVERY-SHA256.txt` 比對。兩者不符時不要還原，聯絡交付者。
4. 在「資料庫還原」選取剛上傳的完整 dump，閱讀取代資料的警告，輸入「還原資料庫」並再次確認。
5. 還原前系統會自動建立目前資料庫的安全備份。還原時服務會短暫重新啟動；等待操作完成，再查看「備份與還原紀錄」。
6. 登入時使用來源系統原有的 CNHCAR 帳號及密碼，確認基礎資料與業務資料。新安裝時建立的帳號在還原後已被來源帳號取代。

完整資料庫還原會將來源 dump 的資料（包含當時的基礎資料）整體寫回，取代安裝包內的初始基礎資料快照。不要再另行匯入 `master-data.sql` 或基礎資料 dump。若操作紀錄顯示「失敗，已復原」，系統已嘗試還原操作前安全備份；若顯示「失敗，需檢查」，停止操作並立即聯絡系統負責人，保留安全備份。

## 安裝／更新／還原失敗時

請停止並保留：

- 完整終端機輸出。
- 交付檔名與 checksum。
- 主機實際 Ubuntu、架構及 Docker 狀態。
- `/opt/cnhcar-offline/.env` 位置及不含密碼的設定摘要。
- 日誌及備份檔名。

不要：

- 重跑完整安裝並希望覆蓋既有安裝。
- 刪除 `cnhcar_offline_pgdata`。
- 手動清空資料庫或匯入其他 dump。
- 使用不是交付清單指定的更新／還原檔。

聯絡家裡／系統負責人時提供上述非密碼內容。

## 資料與安全注意事項

- 離線包及 dump可能包含受控人員、車輛及其他資料。
- 限制 USB、解壓目錄及備份目錄存取。
- 不要上傳、公開或寄送未核准檔案。
- 不要刪除資料庫 volume 或備份，除非交付者及組織核准。
- `Ubuntu` 主機管理員帳密與 CNHCAR 管理員帳密是不同帳號系統，請勿混用。
