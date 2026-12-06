# 資料助秘早餐店餐飲系統

尖峰接單更順、自取預約不塞車、櫃台收銀與出單整合、熟客回購更好做——給早餐店用的 POS。

## 四大重點

1. **出單分流**：一張訂單自動拆成「煎台／鐵板／飲料吧」各自的出單（套餐也會拆），每站只看自己要做的東西；可接網路出單機（含 4G／Wi-Fi 出單機，ESC/POS 9100 埠）或 USB 出單機。
2. **尖峰速度**：套餐組合鍵、品項快速鍵（鍵盤數字）、Enter 結帳、現金快速找零、外帶／內用／自取／外送一鍵切換；備餐彙總告訴廚房現在總共要做幾份。
3. **線上預點與外送整合**：顧客用手機掃 QR 碼預點自取（取餐時段有容量上限、取餐前自動出單、可看製作進度），店內 Wi-Fi 或 Cloudflare 加密通道開放到外面；外送平台抽成自動記錄，報表統計來源、時段、品項排行、平均出餐時間、預約準時率。
4. **硬體與網路穩定**：出單機沒回應會自動改印到「備援站」，失敗的出單每分鐘重試並在畫面上閃紅提醒；店內網路不需要網際網路也能運作。

其他：熟客會員（手機帶出常點、「再來一份上次的」、點數、沉睡會員）、叫號螢幕（真人語音叫號，可另開視窗放第二螢幕）、售完管理、使用者與權限（系統管理員、老闆／店長、櫃台、廚房、外場）、操作紀錄、備份還原、程式內更新、桌面捷徑、真人語音動態教學、「晨光早餐店」範例資料與尖峰模擬（練習單不算進報表）。

## 平台

| 平台 | 狀態 |
|---|---|
| Windows 11 | ✅ [下載安裝檔](https://github.com/achir1015/zms-breakfast/releases/latest/download/ZMSBreakfast-Setup-1.0.1.exe) |
| macOS（MacBook Pro） | ✅ [下載 DMG](https://github.com/achir1015/zms-breakfast/releases/latest/download/ZMSBreakfast-1.0.1-mac.dmg)（已簽章公證；USB 出單機走 CUPS） |
| 線上版（HTML） | ✅ https://achir1015.github.io/zms-breakfast/ （免安裝；資料只存在這台裝置的瀏覽器，不能連出單機與別的手機） |
| iPhone／iPad（線上安裝） | ✅ https://achir1015.github.io/zms-breakfast/ios/ （Safari 打開安裝；資料存在本機，AirPrint 印收據） |
| Android | ✅ [下載 APK](https://github.com/achir1015/zms-breakfast/releases/latest/download/ZMSBreakfast-1.0.1-android.apk)（手機瀏覽器點開即可下載安裝；資料存在本機，可接系統列印、備份分享）・程式在 [android/](android/) |

## 開發

```powershell
python -m venv .venv
.venv\Scripts\pip install pywebview==6.2.1 pythonnet PyMySQL certifi pyinstaller pillow qrcode pywin32 pytest
.venv\Scripts\python main.py              # 桌面版
.venv\Scripts\python main.py --web 8780   # 網頁測試：http://127.0.0.1:8780/?k=dev
.venv\Scripts\python -m pytest -q tests   # 測試
.venv\Scripts\python tools\make_voice.py  # 真人語音（需要 data\hf_token.txt）
.venv\Scripts\python tools\build_windows.py   # 安裝檔 → dist-installer\
.venv\Scripts\python tools\make_pages.py      # 線上版 → docs\（推送到 main 後 GitHub Actions 自動部署）
.venv\Scripts\python android\build.py          # Android APK → dist-android\（需要 android\local.properties 與金鑰 zmsbreakfast.jks）
```

- iPhone／iPad：在 Mac 上 `ios/sync.sh` 複製 docs/ 進 App，`ios/build-ipa.sh` 產生 Ad Hoc .ipa（XcodeGen）。

- 資料庫：內建 MariaDB（埠 3678，資料庫 zms_breakfast），資料在 `%LOCALAPPDATA%\ZMSBreakfast`。
- 畫面：純 JavaScript（`web/`）；顧客線上預點頁在 `web/order/`。
- 線上版：`web/js/local.js` 把 `bf/shop.py` 的業務規則移植成 JavaScript，資料存在瀏覽器 IndexedDB（同一台裝置的多個分頁共用）。
- 店內網路：平板開 `http://店裡電腦IP:8686/`（出單看板 `?view=kds`、叫號螢幕 `?view=board`、顧客點餐 `/order/`）。
- 語音：IndexTTS-2.5（Hugging Face 免費 Space）照真人樣本聲音產生，不是機器人語音。
- 第三方：MariaDB（GPL）、pywebview（BSD）、qrcode（BSD）、思源黑體（OFL，只用於圖示）。
- 介面概念參考 JohnsonWang1015/BreakfastOrderSystemUI、william9150/onlineOrder（未使用其程式碼）。

---
開發：吳玉柱 先生 與 Claude AI Opus 5.5
