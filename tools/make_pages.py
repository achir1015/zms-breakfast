"""產生線上版（GitHub Pages）與手機 App 用的網頁：web/ → docs/

- 加入 js/local.js（瀏覽器內的核心：照 bf/shop.py 移植的業務規則，資料存在 IndexedDB）
- 顧客點餐頁 order/ 也載入 local.js（同一台裝置試用），路徑改成相對路徑（Pages 在 /zms-breakfast/ 底下）
- PWA：manifest.webmanifest、sw.js（離線可用；改版時快取名稱跟著版本與內容雜湊改變）

用法：python tools/make_pages.py
"""
import hashlib
import json
import os
import re
import shutil
import sys

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, HERE)
from bf import APP_NAME, APP_VERSION  # noqa: E402

WEB = os.path.join(HERE, "web")
OUT = os.path.join(HERE, "docs")
SKIP = shutil.ignore_patterns("manifest.json", "__pycache__", "test-*.html")


def main():
    keep = {"ios"}                                   # docs/ios 安裝頁另外維護，不要刪
    if os.path.isdir(OUT):
        for n in os.listdir(OUT):
            if n in keep:
                continue
            p = os.path.join(OUT, n)
            shutil.rmtree(p) if os.path.isdir(p) else os.remove(p)
    os.makedirs(OUT, exist_ok=True)
    for n in os.listdir(WEB):
        if n.startswith("test-"):
            continue
        s, d = os.path.join(WEB, n), os.path.join(OUT, n)
        if os.path.isdir(s):
            shutil.copytree(s, d, ignore=SKIP)
        else:
            shutil.copy2(s, d)
    ver = json.dumps(APP_VERSION)

    # 店家畫面
    p = os.path.join(OUT, "index.html")
    html = open(p, encoding="utf-8").read()
    html = html.replace('<script src="js/api.js"></script>',
                        '<script>window.BF_WEB_VERSION = %s;</script>\n<script src="js/api.js"></script>\n'
                        '<script src="js/local.js"></script>' % ver, 1)
    head = ('<link rel="manifest" href="manifest.webmanifest">\n'
            '<meta name="theme-color" content="#d6481a">\n'
            '<meta name="apple-mobile-web-app-capable" content="yes">\n'
            '<meta name="mobile-web-app-capable" content="yes">\n'
            '<meta name="description" content="早餐店 POS：出單分流（鐵板／煎台／飲料吧）、尖峰快速點餐、預約自取、熟客會員、叫號、報表；免安裝、資料只存在這台裝置。">\n')
    html = html.replace("<title>資料助秘早餐店餐飲系統</title>", "<title>資料助秘早餐店餐飲系統（線上版）</title>", 1)
    html = html.replace("</head>", head + "</head>", 1)
    html = html.replace("<script>BF.boot();</script>",
                        "<script>BF.boot();\nif ('serviceWorker' in navigator && location.protocol === 'https:' && !window.ZMSIOS && !window.ZMSAndroid)"
                        " navigator.serviceWorker.register('sw.js');</script>", 1)
    assert "js/local.js" in html and "sw.js" in html, "index.html 結構改了，請更新 make_pages.py"
    open(p, "w", encoding="utf-8", newline="\n").write(html)

    # 顧客點餐頁：絕對路徑 → 相對路徑，並載入 local.js
    p = os.path.join(OUT, "order", "index.html")
    html = open(p, encoding="utf-8").read()
    html = re.sub(r'(href|src)="/(assets|css)/', r'\1="../\2/', html)
    html = html.replace('<script src="/order/order.js"></script>',
                        '<script>window.BF_WEB_VERSION = %s;</script>\n<script src="../js/local.js"></script>\n'
                        '<script src="order.js"></script>' % ver, 1)
    assert "../js/local.js" in html and '="/' not in html, "order/index.html 結構改了，請更新 make_pages.py"
    open(p, "w", encoding="utf-8", newline="\n").write(html)

    json.dump({"name": APP_NAME, "short_name": "早餐店POS", "start_url": "./", "scope": "./", "display": "standalone",
               "background_color": "#fff7ed", "theme_color": "#d6481a", "lang": "zh-TW",
               "icons": [{"src": "assets/icon-192.png", "sizes": "192x192", "type": "image/png"},
                         {"src": "assets/icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any"}]},
              open(os.path.join(OUT, "manifest.webmanifest"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)

    # Service worker：程式檔 network-first（有網路就拿最新）、其他（圖示、語音）cache-first
    h = hashlib.sha1()
    for root, _, files in os.walk(OUT):
        if os.sep + "ios" in root:
            continue
        for f in sorted(files):
            if f.endswith((".js", ".css", ".html")):
                h.update(open(os.path.join(root, f), "rb").read())
    cache = "zms-breakfast-%s-%s" % (APP_VERSION, h.hexdigest()[:8])
    sw = """const CACHE = %s;
self.addEventListener('install', (e) => { self.skipWaiting(); e.waitUntil(caches.open(CACHE).then((c) => c.addAll(['./', 'index.html', 'order/', 'order/index.html']))); });
self.addEventListener('activate', (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.includes('/ios/')) return;
  const code = /\\.(html|js|css|webmanifest)$|\\/$/.test(u.pathname);
  e.respondWith(code
    ? fetch(e.request).then((r) => { const c = r.clone(); caches.open(CACHE).then((x) => x.put(e.request, c)); return r; }).catch(() => caches.match(e.request, { ignoreSearch: true }))
    : caches.match(e.request).then((m) => m || fetch(e.request).then((r) => { if (r.ok) { const c = r.clone(); caches.open(CACHE).then((x) => x.put(e.request, c)); } return r; })));
});
""" % json.dumps(cache)
    open(os.path.join(OUT, "sw.js"), "w", encoding="utf-8", newline="\n").write(sw)
    open(os.path.join(OUT, ".nojekyll"), "w").close()
    print("docs/ 完成", cache)


if __name__ == "__main__":
    main()
