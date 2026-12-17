#!/usr/bin/env python3
"""把武俠文字 MUD 的所有原始碼與素材打包成 ZIP。

產出：client/src/assets/wu-xia-wen-zi-mud-source.zip
遊戲畫面上的「下載原始碼」按鈕就是下載這個檔案。
改版後重新執行本腳本即可更新下載包：
    python3 scripts/package-source.py

不打包：node_modules、建置產物（dist 等）、遊戲存檔 app.db、
以及 ZIP 檔本身（避免自我包含）。
"""
import datetime
import pathlib
import zipfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "client" / "src" / "assets" / "wu-xia-wen-zi-mud-source.zip"
TOP = "wu-xia-wen-zi-mud"

# 要打包的目錄（遞迴）與根目錄檔案
DIRS = ["client", "server", "drizzle", "scripts"]
ROOT_FILES = [
    "README.md",
    ".gitignore",
    "package.json",
    "bun.lock",
    "bunfig.toml",
    "tsconfig.base.json",
    "space.json",
    "AGENTS.md",
    "DATA-PLAN.md",
    "icon.webp",
]
EXCLUDE_DIRS = {"node_modules", "dist", "dist-cvm", ".space-build", ".space-build-cvm", "audits", ".harness"}


def included(path: pathlib.Path) -> bool:
    rel = path.relative_to(ROOT)
    if any(part in EXCLUDE_DIRS for part in rel.parts):
        return False
    if path.name.startswith(".tsbuildinfo"):
        return False
    if path.resolve() == OUT.resolve():
        return False  # ZIP 本身不包進自己
    return True


def readme() -> str:
    today = datetime.date.today().isoformat()
    return f"""武俠文字 MUD — 原始碼與素材包
打包日期：{today}

內容
----
client/    前端原始碼（React + TypeScript）
           - client/src/App.tsx 是整個遊戲本體：十大門派、武功、房間地圖、
             怪物、任務、戰鬥與全部介面都在這一支檔案裡
           - client/src/theme.css 終端機風格配色
           - client/src/api.ts、main.tsx 進入點與伺服器呼叫
server/    後端原始碼（存檔讀寫 actions 與資料表 schema）
drizzle/   資料庫 migration（存檔表）
scripts/   本打包腳本（package-source.py），改版後重跑可更新下載包
icon.webp  遊戲圖示素材
package.json / bun.lock / bunfig.toml / tsconfig.base.json / space.json
           專案設定

未包含
------
- node_modules（套件，依 package.json 重新安裝即可）
- 建置產物（dist 等）
- 遊戲存檔 app.db（角色進度不在原始碼包裡）
- ZIP 檔本身（client/src/assets/wu-xia-wen-zi-mud-source.zip，
  避免自我包含；App.tsx 會 import 它做下載按鈕，
  若要自行建置，先跑一次 scripts/package-source.py 產生它）

注意
----
這是 Muse 平台上的 TypeScript Space 專案，package.json 裡的
@hatch/space-sdk 指向 Muse 內部路徑，在一般電腦上無法直接
bun install 建置；原始碼本身（遊戲邏輯與資料）完整可讀、可移植，
要搬到一般網頁環境需把存檔 actions 換成自己的後端或 localStorage。
"""


def main() -> None:
    OUT.parent.mkdir(parents=True, exist_ok=True)
    files: list[pathlib.Path] = []
    for d in DIRS:
        for p in sorted((ROOT / d).rglob("*")):
            if p.is_file() and included(p):
                files.append(p)
    for name in ROOT_FILES:
        p = ROOT / name
        if p.is_file():
            files.append(p)

    with zipfile.ZipFile(OUT, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        z.writestr(f"{TOP}/原始碼說明.txt", readme())
        for p in files:
            z.write(p, f"{TOP}/{p.relative_to(ROOT).as_posix()}")

    size_kb = OUT.stat().st_size / 1024
    print(f"已打包 {len(files) + 1} 個檔案 -> {OUT.relative_to(ROOT)}（{size_kb:.0f} KB）")
    for p in files:
        print(" ", p.relative_to(ROOT).as_posix())


if __name__ == "__main__":
    main()
