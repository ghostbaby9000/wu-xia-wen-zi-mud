# 武俠文字 MUD

受 zMUD／文字 MUD 啟發的單機武俠遊戲：十大門派、武功招式、房間地圖、怪物、任務、即時自動戰鬥、生活技能與隨機洞穴寶箱。長期方向是由武俠修煉到一定內力後轉修仙，同一大世界觀。

目前版本運行在 Muse 平台的 TypeScript Space 上；這個儲存庫是完整原始碼，供在電腦端繼續開發。

## 專案結構

```text
client/
  index.html            進入頁面
  build.mjs             前端建置（Muse SDK 的 Bun.build 設定）
  src/
    App.tsx             遊戲本體：門派、武功、地圖、怪物、任務、戰鬥與全部介面
    api.ts              呼叫後端存檔 actions 的型別化 client
    main.tsx            React 進入點
    theme.css           終端機風格配色（Tailwind CSS v4）
    globals.d.ts        CSS / ZIP 模組型別宣告
    assets/             原始碼 ZIP（由 scripts/package-source.py 產生，未進版控）
server/
  src/actions.ts        存檔讀寫 actions（getSave / putSave / resetSave）
  src/schema.ts         存檔資料表 schema（單一存檔槽，整份狀態存 JSON）
drizzle/                資料庫 migration
scripts/
  package-source.py     把原始碼與素材打包成遊戲內可下載的 ZIP
package.json / bun.lock / bunfig.toml / tsconfig.base.json / space.json
                        專案設定（space.json 是 Muse Space 的中繼資料）
AGENTS.md / DATA-PLAN.md
                        Muse 平台的建置說明與資料計畫
```

## 在電腦端開發前先知道

- 這是 Muse 平台的 TypeScript Space 專案，`package.json` 裡的 `@hatch/space-sdk` 指向 Muse 內部路徑（`file:/opt/hatch/...`），在一般電腦上無法直接 `bun install` 建置。
- 遊戲邏輯與資料全部在 `client/src/App.tsx`，完整可讀、可移植；`api.ts` 與 `server/` 只是存檔層。
- 要搬到一般網頁環境（例如 Vite + React），大致步驟：
  1. 用 Vite 建一個 React + TypeScript 專案，把 `client/src/` 的檔案搬過去（`theme.css` 需要 Tailwind CSS v4）。
  2. 把 `api.ts` 的 `getSave / putSave / resetSave` 換成自己的後端，或先用 `localStorage` 存整份 JSON。
  3. `App.tsx` 會 import `client/src/assets/wu-xia-wen-zi-mud-source.zip` 做「下載原始碼」按鈕；先跑一次 `python3 scripts/package-source.py` 產生它，或把該按鈕與 import 一併移除。
  4. 移除 `space.json`、`AGENTS.md`、`DATA-PLAN.md` 等 Muse 平台檔案（不影響遊戲本身，留著也無妨）。

## 未包含在儲存庫的檔案

- `node_modules`（依 `package.json` 重新安裝）
- 建置產物（`dist` 等）與遊戲存檔 `app.db`（角色進度不在原始碼裡）
- 二進位素材 `icon.webp`（遊戲圖示）與原始碼 ZIP 本身：上傳管道只支援 UTF-8 文字檔。這兩者都在遊戲畫面「⬇ 原始碼」下載的 ZIP 包裡，需要時從那邊取。

## 重新打包原始碼 ZIP

改版後執行：

```bash
python3 scripts/package-source.py
```

會重新產生 `client/src/assets/wu-xia-wen-zi-mud-source.zip`，遊戲內的下載按鈕就是下載這個檔案。
