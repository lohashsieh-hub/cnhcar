# CNHCAR 離線安裝操作手冊（資訊室）

本手冊供資訊室在全新 Ubuntu 24.04 amd64 主機安裝 CNHCAR。安裝主機不需要連接外網、GitHub 或開發電腦。離線包已包含核准的 CNHCAR 初始設定資料，資訊室不需另外取得或手動還原資料庫備份。

> 安裝會建立全新的 CNHCAR 資料庫，並只匯入離線包內標示的初始設定資料；不會還原整個來源資料庫或匯入業務紀錄。

## 1. 將離線包複製到 Ubuntu 主機

使用核准的 USB 或共享資料夾，將資訊室收到的單一 `.tar.gz` 離線包複製到 Ubuntu 主機。以下以 USB 為例。

先插入 USB，查看裝置與分割區：

```bash
lsblk -f
```

依 `lsblk -f` 的輸出辨認 USB 分割區，再以實際分割區名稱取代下方的 `/dev/sdX1`。不要直接照抄範例裝置名稱。

```bash
sudo mkdir -p /mnt/cnhcar-usb
sudo mount -o ro /dev/sdX1 /mnt/cnhcar-usb
```

複製離線包。下方以 v1.0.0 檔名為例；請改成 USB 上實際收到的檔名。

```bash
cp /mnt/cnhcar-usb/cnhcar-offline-1.0.0-ubuntu-24.04-amd64.tar.gz ~/
sudo umount /mnt/cnhcar-usb
```

若使用共享資料夾，請將收到的 `.tar.gz` 複製到 Ubuntu 使用者的家目錄，後續解壓步驟相同。

## 2. 解壓並執行安裝

將下方檔名改成實際收到的離線包檔名：

```bash
mkdir -p ~/cnhcar-offline-install
tar -xzf ~/cnhcar-offline-1.0.0-ubuntu-24.04-amd64.tar.gz -C ~/cnhcar-offline-install
cd ~/cnhcar-offline-install/bundle
sudo bash install.sh
```

安裝程式會檢查 Ubuntu 版本、amd64 架構和檔案校驗碼。若主機沒有 Docker，會使用離線包內的 Ubuntu 套件安裝，不會連線下載。

依終端機提示輸入：

1. **Internal IPv4 address**：這台 Ubuntu 主機已設定的內部 IPv4 位址。
2. **Application port**：輸入 `80`，或輸入 `1024` 至 `65535` 之間未被使用的連接埠。

安裝程式會先初始化資料庫，再匯入離線包中的初始設定資料，之後啟動 API 和前端並等待健康檢查通過。資料匯入完成後才會啟動應用程式。完成時會顯示 CNHCAR 網址，例如 `http://192.168.1.20`；若使用非 `80` 的連接埠，網址會包含 `:<PORT>`。

若主機已安裝 Docker，Docker daemon 必須已在執行；安裝程式不會自動啟動既有 Docker，以免影響主機上其他服務。

## 3. 確認初始設定資料並建立 CNHCAR 管理員

離線包會預先載入以下設定資料：

- 基礎資料設定 1：單位、人員、車輛。
- 基礎資料設定 2：常用醫療院所、每日固定行程模板。

此資料不包含既有 CNHCAR 帳號／角色、按日期產生的行程或派車紀錄。安裝程式會顯示資料快照 ID，並在初始資料匯入成功後才啟動應用程式。資訊室不需手動執行 `pg_restore`。

離線包版本與資料快照版本分開記錄；`METADATA` 會列出程式 Git 標籤／commit、資料快照 ID 與來源檔案校驗碼。

若安裝程式因初始資料匯入錯誤而停止，請保留主機及資料庫 volume，不要刪除資料或重跑整個安裝。記下終端機顯示的錯誤，交由 CNHCAR 系統負責人處理。

健康檢查通過後，安裝程式會在同一個終端機直接提示建立第一個 **CNHCAR 系統管理員**。請依提示輸入：

- CNHCAR 管理員帳號
- 電子郵件
- 初始密碼及再次確認（至少 8 個字元；輸入時不會顯示）

這些是 CNHCAR 應用程式的登入資料，不是 Ubuntu 帳號或密碼。執行 `sudo bash install.sh` 時若系統要求密碼，那才是 Ubuntu 主機管理員密碼。建立成功時，終端機會顯示「已建立管理者帳號」及帳號名稱。

若管理員建立過程取消或失敗，安裝程式不會移除已啟動的服務或清除資料。請在互動式終端機重新執行以下命令，不要重新執行整個安裝程式：

```bash
sudo docker compose --project-name cnhcar_offline \
  --env-file /opt/cnhcar-offline/.env \
  -f /opt/cnhcar-offline/compose.yml \
  exec api npm run create-admin
```

## 4. 建立並交接駕駛室的系統管理員帳號

1. 使用剛建立的 CNHCAR 管理員帳號登入安裝程式顯示的網址。
2. 前往「基礎資料設定 1」→「帳號與角色」。
3. 新增駕駛室接手使用的帳號（例如 `zhe`），指定「系統管理者」角色並儲存。
4. 將 CNHCAR 網址、該帳號及其初始密碼交給駕駛室系統管理員。請勿交付 Ubuntu 主機管理員帳密。
5. 駕駛室系統管理員以自己的 CNHCAR 帳號登入，後續維護 CNHCAR 並完成所需的「基礎資料設定 1、2」。

Ubuntu 主機管理員帳號由資訊室自行管理，僅用於 Ubuntu 主機維運；CNHCAR 系統管理員帳號只管理 CNHCAR，兩者彼此獨立。

## 資料與安全注意事項

- 安裝會建立專屬、持久化的 Docker volume：`cnhcar_offline_pgdata`。
- 資料庫由全新結構及離線包內核准的設定資料建立；不是整庫備份還原。
- 初始資料包含人員與車輛資料。離線包未加密，請限制檔案、USB 與分享資料夾的存取，勿提交或公開離線包。
- 安裝程式遇到既有安裝路徑、資料庫 volume 或相關 Docker 資源時會停止，不會覆寫或連接既有資料。
- 初始資料匯入採交易方式執行；失敗時不會提交部分匯入資料。不要刪除 `cnhcar_offline_pgdata`，也不要手動清空資料庫或還原其他資料庫備份。
