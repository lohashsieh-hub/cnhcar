# 公務車預約派遣管理系統

本專案提供公務車需求申請、派車調度、行程執行、行駛紀錄與營運管理功能。申請人可由公開的 `/booking` 頁面提交需求；登入後的管理人員依角色處理案件、安排車輛與駕駛，並追蹤行程。

## 目前功能

- **公開用車申請**：免登入填寫需求、查詢案件及提出資料補正；醫療、公差與日照類別依規則顯示對應欄位。
- **營運總覽與派車單**：查看案件狀態，進行派車安排、取消或重新指派，並檢查車輛和駕駛的排程衝突。
- **執行單與行駛紀錄**：登錄出車、還車及里程，檢視行程並列印行駛紀錄表。
- **駕駛差勤**：管理駕駛請假、加班與差勤資料。
- **營運報表與異動歷程**：篩選案件和派車資料，追蹤派車取消、重排及其他稽核資訊。
- **基礎資料**：管理單位、人員、車輛、帳號與角色，以及常用醫療院所；停用採保留歷史資料的方式。
- **系統管理**：使用本機帳號登入，依系統管理員、行政管理員、調度人員及駕駛角色限制可用功能和資料範圍。

公開申請人不需建立登入帳號。駕駛資格依關聯人員的有效駕駛角色帳號判斷；自駕駕駛姓名依申請流程記錄。車輛種類與表單細節以目前系統畫面及程式規則為準。

## 技術與部署方式

- 前端：React、JavaScript、Vite、Bootstrap 5
- 後端：Node.js、Express、PostgreSQL
- 正式執行：Docker Compose
- 開發環境：可在 Windows 本機開發，使用 Docker PostgreSQL；部署主機為 Ubuntu VM 或安裝 Ubuntu 的獨立主機。
- 部署管理中心：瀏覽器介面，可設定 GitHub SSH repository、建立初始系統管理員、部署主系統、更新管理中心本身、設定主系統網址和 port、檢查狀態、檢視記錄與管理備份。

Windows 本機負責開發、測試、提交並發布 GitHub 版本；本機管理中心可選擇版本，透過受限 SSH 部署到 Ubuntu。Ubuntu 只執行正式系統與資料庫。詳見[部署操作說明](deploy/README.md)與[本機管理中心操作說明](deploy/LOCAL-MANAGER.md)。

目前版本的部署更新來源為 GitHub 標籤（tag）。因此正式使用前，需先將本機 Git repository 推送到可供伺服器透過 SSH 讀取的 GitHub repository，並為欲部署版本建立標籤。只有本機 Git、尚未推送遠端時，網頁管理中心無法取得伺服器所需的版本。

## 本機開發

需求：Node.js、npm、Docker 與 Docker Compose。

先啟動開發資料庫：

```bash
docker compose up -d db
```

啟動後端（另開終端機）：

```bash
cd backend
npm install
npm run create-admin
npm start
```

首次使用需在資料庫啟動後建立系統管理員。啟動前端（另開終端機）：

```bash
cd frontend
npm install
npm run dev
```

瀏覽器開啟 Vite 顯示的網址，預設為 `http://localhost:5173`。本機前端會將 `/api` 請求轉送至 `http://localhost:4000`。

如需重設帳號密碼，在 `backend` 目錄執行：

```bash
npm run reset-password
```

## 資料庫測試環境

專用測試資料庫需先啟動：

```bash
docker compose up -d db-test
```

再於 `backend` 目錄執行 `npm test`。測試程式固定使用 `cnhcar_test` 資料庫。

## 建置歷程

目前功能與歷次重要調整依日期記錄於 [BUILD_HISTORY.md](BUILD_HISTORY.md)。早期以「模組 1、模組 2」命名的規劃屬於建置階段記錄；目前系統功能請以本 README 的功能分類為準。

## Git 工作流程

本專案目前使用本機 Git repository；分支、commit、worktree 與測試資料庫隔離方式請見 [GIT_WORKFLOW.md](GIT_WORKFLOW.md)。部署用 GitHub repository 與本機 repository 是不同位置，推送及標籤建立流程需依部署文件操作。
