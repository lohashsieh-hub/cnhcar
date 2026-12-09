# 公務車預約派遣管理系統

本系統處理公務車需求申請、派車安排、行程執行、行駛紀錄及營運管理。申請人從公開的 `/booking` 頁面提交或查詢派車單；登入後的管理人員依角色處理派車及相關作業。

## 系統功能

- **公開申請與派車單**：免登入申請用車、查詢案件及提交補正；查詢可使用派車單號，或以申請日期、單位、申請人資料組合搜尋。表單依申請類別顯示所需欄位，並可列印紙本派車單。
- **派車調度**：查看營運總覽與待安排案件，指派、取消或重新安排車輛和駕駛；以日、週、月行事曆依車輛或駕駛查看派車，並檢查時段衝突。
- **執行單與行駛紀錄**：建立執行單、處理共乘及去回程路段，回填紙本執行資料，記錄出車／還車里程、交通費、油料及加班資料，並檢視或列印行駛紀錄表。
- **駕駛差勤**：登記及審核請假和加班，管理特休與補休額度，查看年度差勤統計。
- **營運報表與異動歷程**：依日期、單位、車輛及關鍵字篩選資料；查看執行、交通費、加班及駕駛報表，並匯出 Excel。派車取消和重新安排等操作會留下異動紀錄。
- **基礎資料與帳號**：管理單位、人員、車輛、帳號、角色及常用醫療院所。停用資料會保留供歷史案件檢視；權限依帳號角色限制可用功能與資料範圍。
- **系統管理**：使用本機帳號登入、變更密碼及執行受權限控管的系統管理作業。

公開申請人不需建立登入帳號。駕駛資格依關聯人員的有效駕駛角色帳號判定；自駕駕駛姓名依申請流程記錄。

## 技術與部署

- 前端：React、JavaScript、Vite、Bootstrap 5、ExcelJS
- 後端：Node.js、Express、PostgreSQL
- 正式系統：Docker Compose，部署於 Ubuntu VM 或獨立主機
- 發布與管理：Windows 開發電腦上的本機管理中心負責檢視工作樹、提交並推送版本、建立標籤及選擇部署版本；透過受限 SSH 命令閘道管理 Ubuntu。Ubuntu 執行正式系統與資料庫，不安裝舊版網頁管理中心。

部署版本取自已推送到 GitHub 的標籤。Ubuntu 系統網址與連接埠可由本機管理中心設定。初次安裝、既有主機遷移、發布及復原步驟請見[部署操作說明](deploy/README.md)與[本機管理中心操作說明](deploy/LOCAL-MANAGER.md)。

## 本機開發

需求：Node.js、npm、Docker 與 Docker Compose。

先啟動開發資料庫：

```bash
docker compose up -d db
```

啟動後端（在 `backend` 目錄，另開終端機）：

```bash
npm install
npm run create-admin
npm start
```

首次使用需在資料庫啟動後建立系統管理員。啟動前端（在 `frontend` 目錄，另開終端機）：

```bash
npm install
npm run dev
```

瀏覽器開啟 Vite 顯示的網址，預設為 `http://localhost:5173`；前端會將 `/api` 請求轉送至 `http://localhost:4000`。重設帳號密碼時，在 `backend` 目錄執行 `npm run reset-password`。

## 測試

後端測試使用獨立的 `cnhcar_test` 資料庫。先啟動測試資料庫，再執行測試：

```bash
docker compose up -d db-test
cd backend
npm test
```

前端行事曆邏輯測試不需資料庫：

```bash
cd frontend
npm test
```

## 建置歷程

主要功能與重要調整依日期記錄於 [BUILD_HISTORY.md](BUILD_HISTORY.md)。早期「模組」編號是建置階段的歷史標記；目前功能分類以本 README 為準。

## Git 工作流程

本專案使用本機 Git repository；分支、commit、worktree 與測試資料庫隔離方式請見 [GIT_WORKFLOW.md](GIT_WORKFLOW.md)。發布用 GitHub repository 與本機 repository 分開管理，推送和建立部署標籤的流程依本機管理中心文件操作。
