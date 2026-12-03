# Ubuntu 網頁部署管理中心

本部署工具提供瀏覽器管理介面。Ubuntu 主機只需完成一次 bootstrap；安裝、更新、啟停、狀態、記錄、備份和還原等日常工作可在網頁管理中心執行。

## 架構與需求

- 支援 Ubuntu Server 22.04、24.04 或 26.04 LTS，架構為 `amd64` 或 `arm64`。
- 可部署在 Ubuntu VM 或安裝 Ubuntu 的獨立主機。網頁管理中心和應用程式預設只綁定此主機的 LAN IPv4 位址。
- 伺服器初始不需安裝 Docker、Docker Compose、Node.js 或 PostgreSQL；bootstrap 會安裝 Docker Engine、Compose plugin 及必要工具。
- 需要網路連線，以及可透過 SSH 讀取 GitHub repository 的部署金鑰。
- 版本從 GitHub repository 的 tag 部署。本機 Git 不會自動出現在伺服器；先在本機提交並推送 `main`，再於管理中心建立 GitHub release tag，最後選擇該 tag 部署。

管理中心預設網址格式為 `http://主機區域網路IP:9090`，主系統預設使用 HTTP 80 port，網址格式為 `http://主機IP`，不需輸入 `:80`。初始安裝時可修改連接埠及主要網址，也可新增其他允許的網址來源。

## 一、準備 GitHub repository 與部署金鑰

在 GitHub 建立或選定部署用 repository，將本機專案推送上去。建立要部署的 tag，例如：

```bash
git tag v1.0.0
git push origin v1.0.0
```

在 GitHub repository 設定具備讀取權限的 SSH deploy key。將對應私密金鑰安全地放到 Ubuntu 主機的 `/root/.ssh/`，並限制檔案權限：

```bash
sudo install -d -m 700 /root/.ssh
sudo chmod 600 /root/.ssh/id_ed25519
```

私密金鑰不要提交到 Git，也不要貼在管理中心或共用文件中。bootstrap 會在主機上檢查金鑰並驗證 repository SSH 連線。

## 二、在 Ubuntu 執行一次性 bootstrap

從專案的 `deploy/bootstrap.sh` 取得腳本並放到 Ubuntu 主機。可從本機複製檔案，或在 GitHub 已有 repository 後，以管理者確認過的 raw 檔案網址下載。然後在 Ubuntu 執行：

```bash
sudo bash /path/to/bootstrap.sh
```

bootstrap 會互動詢問 SSH 私密金鑰路徑、GitHub SSH repository、管理中心綁定的主機區域網路 IPv4，以及管理中心連接埠。接著安裝 Docker、取得控制程式碼、建立必要的容器網路與狀態目錄，並啟動管理中心。

最後終端機會顯示管理中心網址及一次性啟用代碼。請立即在瀏覽器開啟網址並輸入代碼，設定應用程式網址和連接埠、選擇初始部署 tag，以及建立第一個系統管理員帳號。密碼需為 8 至 128 個字元；可以使用容易記住的長短語，不強制大小寫或特殊符號。系統管理員建立後，一次性代碼即失效；日後使用該帳號登入。

bootstrap 目前只支援新主機：若 `/opt/cnhcar` 已存在，腳本會停止以避免覆寫既有安裝。Ubuntu 套件安裝會使用 Docker 官方 Ubuntu 套件庫。

## 三、在瀏覽器操作

登入管理中心後，可使用下列功能：

- **安裝**：選擇 GitHub 上存在的 tag，建立應用程式與資料庫服務。
- **更新**：建立資料庫備份後更新至選定 tag；更新失敗時會嘗試回復程式碼與資料庫。
- **更新管理中心**：按下「更新管理中心」後，系統從 GitHub `main` 取得控制程式碼、以獨立更新容器重建管理中心，並等待健康檢查完成。管理中心會短暫重新啟動，頁面會自動重新連線；一般版本更新不需再登入 Ubuntu 執行命令。
- **網站連線設定**：設定主要網址、主機 port 和其他允許來源；套用時會重建 API 與網站服務。要從公網 IP 以 80 port 連線，路由器需設定 WAN TCP 80 轉送至 Ubuntu 區域網路 IP 的 TCP 80。
- **狀態**：檢視服務狀態與目前部署版本。
- **服務操作**：啟動、停止或重新啟動應用程式。
- **記錄**：選擇資料庫、資料庫遷移、API 或網頁服務查看近期記錄。
- **備份**：建立資料庫備份、下載備份，或選擇既有備份還原。主機預設保留最近 7 份備份。
- **repository 設定**：更新日後讀取版本所使用的 GitHub SSH repository。

若無法登入，可在管理中心的伺服器端主機透過 `cnhcar-recovery` 執行狀態、啟停、記錄或備份還原等緊急維護；正常操作不需要 SSH 進主機執行指令。

## 網路與安全

- 管理中心連接埠（預設 `9090`）及主系統 port（預設 `80`）需允許使用者所在網路連線。
- 例如公網 IP 為 `175.183.34.91`、Ubuntu 區域網路 IP 為 `192.168.1.86`：管理中心「網站連線設定」填入主要網址 `http://175.183.34.91`、主機連接埠 `80`、其他允許網址 `http://192.168.1.86`。路由器設定外部 TCP `80` 轉送到 `192.168.1.86` 的 TCP `80`；之後使用 `http://175.183.34.91` 或 `http://192.168.1.86` 開啟主系統。
- 主系統連接埠可設為 `80` 或 `1024` 至 `65535`；使用公網 IP 且不想在網址輸入連接埠時，請設為 `80`。
- 公網 HTTP 不會加密登入密碼與 session cookie；目前設定僅適合短期測試或受信任網路。正式遠端使用應再配置 HTTPS 或 VPN。
- 管理中心需要控制 Docker Engine，會掛載 Docker socket；能登入管理中心的使用者因此具有高度主機操作能力。僅建立並授權可信任的系統管理員帳號。
- 管理中心自我更新會短暫啟動獨立更新容器，以免管理中心重建時一併中斷更新作業。
- SSH 私密金鑰、管理中心 session secret、啟用狀態和應用程式環境設定存於主機 `/var/lib/cnhcar-manager`，權限受限；資料庫備份存於 `/var/backups/cnhcar`。
- 一次性啟用代碼僅在 bootstrap 結束時顯示；請在首次設定後妥善保管系統管理員帳密。

## 主機路徑與緊急指令

| 路徑 | 用途 |
| --- | --- |
| `/opt/cnhcar/control` | 管理中心控制程式碼 |
| `/opt/cnhcar/releases` | 應用程式版本工作目錄 |
| `/var/lib/cnhcar-manager` | 管理中心狀態與環境設定 |
| `/var/backups/cnhcar` | 資料庫備份 |

僅在瀏覽器管理中心不可用時，才透過 SSH 使用主機上的復原命令：

```bash
sudo cnhcar-recovery status
sudo cnhcar-recovery start
sudo cnhcar-recovery stop
sudo cnhcar-recovery restart
sudo cnhcar-recovery logs api
sudo cnhcar-recovery backup
sudo cnhcar-recovery restore cnhcar-<時間戳記>.dump
```

還原會覆蓋目前資料庫內容。還原前請確認選取正確的備份檔；更新流程建立的備份也會列在網頁管理中心。
