import AVFoundation
import SwiftUI
import UIKit
import WebKit

/// 資料助秘早餐店餐飲系統 — iPhone／iPad 版
/// WKWebView 開啟 App 內建的網頁（和線上版同一份程式），由 LocalServer 在 127.0.0.1 提供 → 不用網路也能用。
/// 菜單、訂單、會員存在網頁的 IndexedDB；備份檔經 LocalServer 傳回 App，再用分享選單存到檔案或傳出去；收據用 AirPrint 列印。
@main
struct ZMSBreakfastApp: App {
    init() {
        LocalServer.shared.start()
        // 叫號語音、教學語音：靜音開關打開時也要聽得到
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default, options: [])
        try? AVAudioSession.sharedInstance().setActive(true)
        LocalServer.shared.onSaved = { url in Web.shared.share(url) }
    }

    var body: some Scene {
        WindowGroup {
            WebContainer()
                .background(Color(red: 1.0, green: 0.97, blue: 0.93))
                .ignoresSafeArea()
        }
    }
}

struct WebContainer: UIViewRepresentable {
    func makeUIView(context: Context) -> WKWebView { Web.shared.view }
    func updateUIView(_ v: WKWebView, context: Context) {}
}

/// 網頁與 App 之間的橋：網頁呼叫 window.webkit.messageHandlers.zms.postMessage({cmd, args})，回傳 Promise
final class Web: NSObject, WKScriptMessageHandlerWithReply, WKNavigationDelegate, WKUIDelegate {
    static let shared = Web()
    let view: WKWebView

    override init() {
        let cfg = WKWebViewConfiguration()
        cfg.allowsInlineMediaPlayback = true
        cfg.mediaTypesRequiringUserActionForPlayback = []      // 朗讀、教學語音一步接一步自動播放
        cfg.websiteDataStore = .default()
        let ver = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0"
        // 讓網頁知道自己在 iPhone／iPad App 裡；網頁的錯誤訊息轉到 iOS 系統記錄
        let shim = WKUserScript(source: """
            window.ZMSIOS = { version: '\(ver)' };
            (function () {
              function send(k, a) { try { window.webkit.messageHandlers.zms.postMessage({ cmd: 'log', args: [k, Array.prototype.map.call(a, function (x) { return x && x.stack ? x.stack : String(x); }).join(' ')] }); } catch (e) {} }
              var ce = console.error.bind(console);
              console.error = function () { send('error', arguments); ce.apply(null, arguments); };
              window.addEventListener('error', function (e) { send('pageerror', [e.message + ' @' + e.filename + ':' + e.lineno]); });
              window.addEventListener('unhandledrejection', function (e) { send('rejection', [e.reason]); });
            })();
            """, injectionTime: .atDocumentStart, forMainFrameOnly: true)
        cfg.userContentController.addUserScript(shim)
        // 測試用：xcrun simctl launch … -autotest → 自動建立管理員（測試帳號）、載入範例並打開櫃台（給模擬器截圖驗證）
        if ProcessInfo.processInfo.arguments.contains("-autotest") {
            cfg.userContentController.addUserScript(WKUserScript(source: """
                setTimeout(async function () { try {
                  var st = await BF.get('state');
                  if (!st.has_users) { var r = await BF.api('setup', { uid: 'admin', name: '測試', pw: 'admin123' }); BF.setSession(r.session); await BF.api('demo_load', { history: true }); location.reload(); return; }
                  // 實機自我測試：結果與截圖寫到 App 的 Documents/selftest.*（xcrun devicectl device copy from 取回）
                  var R = { version: st.version, platform: st.platform, w: innerWidth, h: innerHeight }, t0 = Date.now();
                  try {
                    var m = await BF.api('menu', {});
                    var it = m.items.find(function (i) { return !(i.combo && i.combo.length) && !(i.optgroups && i.optgroups.length) && !i.sold_out; });
                    var o = await BF.api('order_create', { kind: '外帶', lines: [{ item_id: it.id, qty: 2 }] });
                    R.order = { ok: !!o, item: it.name, id: o.id || (o.order && o.order.id) };
                    var k = await BF.api('kds', {}); R.kds = Array.isArray(k) ? k.length : Object.keys(k || {}).length;
                    var rp = await BF.api('report', {}); R.report = !!rp;
                    var u = await BF.api('update_check', {}); R.update = u.none ? u.msg : ('new ' + u.version);
                  } catch (e) { R.error = String(e && e.message || e); }
                  R.ms = Date.now() - t0;
                  var nav = document.querySelector('nav'), nr = nav && nav.getBoundingClientRect();
                  R.nav = nr ? { top: Math.round(nr.top), h: Math.round(nr.height), hit: !!(document.elementFromPoint(40, nr.top + nr.height / 2) || {}).closest && !!document.elementFromPoint(40, nr.top + nr.height / 2).closest('nav') } : null;
                  var tb = document.querySelector('.topbar'); R.topbarPadTop = tb && getComputedStyle(tb).paddingTop;
                  await new Promise(function (ok) { setTimeout(ok, 800); });
                  await window.webkit.messageHandlers.zms.postMessage({ cmd: 'selftest', args: [JSON.stringify(R)] });
                  // 印收據：叫 AirPrint 後整個畫面截圖（看列印視窗有沒有出來）
                  if (R.order && R.order.id) {
                    try { R.receipt = await BF.api('receipt', { id: R.order.id }); } catch (e) { R.receipt = 'ERR ' + (e && e.message || e); }
                    await new Promise(function (ok) { setTimeout(ok, 3000); });
                    window.webkit.messageHandlers.zms.postMessage({ cmd: 'winshot', args: [JSON.stringify(R)] });
                  }
                } catch (e) { console.error(e); } }, 4000);
                """, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        }
        view = WKWebView(frame: .zero, configuration: cfg)
        super.init()
        cfg.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "zms")
        view.navigationDelegate = self
        view.uiDelegate = self
        view.isOpaque = false
        view.backgroundColor = UIColor(red: 1.0, green: 0.97, blue: 0.93, alpha: 1)
        view.scrollView.backgroundColor = view.backgroundColor
        view.scrollView.bounces = false
        view.scrollView.contentInsetAdjustmentBehavior = .never
        view.allowsBackForwardNavigationGestures = true        // 從顧客點餐頁、出單看板滑回櫃台
        if #available(iOS 16.4, *) { view.isInspectable = true }
        view.load(URLRequest(url: LocalServer.shared.url))
    }

    /// 備份檔：開分享選單（存到檔案、LINE、Email、AirDrop…）
    func share(_ url: URL) {
        let vc = UIActivityViewController(activityItems: [url], applicationActivities: nil)
        if let pop = vc.popoverPresentationController {         // iPad 一定要指定位置
            pop.sourceView = view
            pop.sourceRect = CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1)
            pop.permittedArrowDirections = []
        }
        present(vc) {}
    }

    // 網頁要用相機／麥克風時（目前沒用到）
    @available(iOS 15.0, *)
    func webView(_ w: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo,
                 type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(origin.host == "127.0.0.1" ? .grant : .prompt)
    }

    // 外部連結（GitHub、安裝頁）用 Safari 開
    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if let u = a.request.url, u.host != "127.0.0.1", ["http", "https", "itms-services"].contains(u.scheme ?? ""), a.targetFrame?.isMainFrame != false {
            UIApplication.shared.open(u); decisionHandler(.cancel); return
        }
        decisionHandler(.allow)
    }
    func webView(_ w: WKWebView, createWebViewWith c: WKWebViewConfiguration, for a: WKNavigationAction, windowFeatures f: WKWindowFeatures) -> WKWebView? {
        // 「在新分頁開啟」（出單看板、叫號螢幕、顧客點餐頁）：App 只有一個畫面 → 在同一個畫面打開，左緣滑回來
        if let u = a.request.url {
            if u.host == "127.0.0.1" { w.load(URLRequest(url: u)) } else { UIApplication.shared.open(u) }
        }
        return nil
    }

    func webView(_ w: WKWebView, runJavaScriptConfirmPanelWithMessage m: String, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let ac = UIAlertController(title: nil, message: m, preferredStyle: .alert)
        ac.addAction(UIAlertAction(title: "取消", style: .cancel) { _ in completionHandler(false) })
        ac.addAction(UIAlertAction(title: "確定", style: .default) { _ in completionHandler(true) })
        present(ac) { completionHandler(false) }
    }
    func webView(_ w: WKWebView, runJavaScriptAlertPanelWithMessage m: String, initiatedByFrame f: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let ac = UIAlertController(title: nil, message: m, preferredStyle: .alert)
        ac.addAction(UIAlertAction(title: "確定", style: .default) { _ in completionHandler() })
        present(ac) { completionHandler() }
    }

    // 網頁被系統回收時（記憶體不足）自動重新載入
    func webViewWebContentProcessDidTerminate(_ w: WKWebView) { w.reload() }

    func userContentController(_ u: WKUserContentController, didReceive m: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        guard let body = m.body as? [String: Any], let cmd = body["cmd"] as? String else { replyHandler(nil, "bad message"); return }
        let args = body["args"] as? [Any] ?? []
        let s = { (i: Int) -> String in args.count > i ? "\(args[i])" : "" }
        let ver = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0"
        switch cmd {
        case "app_info":
            replyHandler(["status": "ok", "name": "資料助秘早餐店餐飲系統", "version": ver, "platform": "ios", "model": UIDevice.current.model], nil)
        case "log":
            NSLog("[web %@] %@", s(0), s(1))
            replyHandler(true, nil)
        case "print":                                       // 收據：AirPrint（也可以存成 PDF）
            let pc = UIPrintInteractionController.shared
            let info = UIPrintInfo(dictionary: nil)
            info.outputType = .general
            info.jobName = "收據"
            pc.printInfo = info
            pc.printFormatter = UIMarkupTextPrintFormatter(markupText: s(0))
            if UIDevice.current.userInterfaceIdiom == .pad {
                pc.present(from: CGRect(x: view.bounds.midX, y: view.bounds.midY, width: 1, height: 1), in: view, animated: true, completionHandler: nil)
            } else { pc.present(animated: true, completionHandler: nil) }
            replyHandler(true, nil)
        case "open_url":
            if let u = URL(string: s(0)), u.scheme == "https" { UIApplication.shared.open(u) }
            replyHandler(true, nil)
        case "selftest" where ProcessInfo.processInfo.arguments.contains("-autotest"):
            let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
            try? s(0).write(to: docs.appendingPathComponent("selftest.json"), atomically: true, encoding: .utf8)
            view.takeSnapshot(with: nil) { img, _ in
                try? img?.pngData()?.write(to: docs.appendingPathComponent("selftest.png"))
            }
            replyHandler(true, nil)
        case "winshot" where ProcessInfo.processInfo.arguments.contains("-autotest"):
            let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask)[0]
            try? s(0).write(to: docs.appendingPathComponent("selftest2.json"), atomically: true, encoding: .utf8)
            let wins = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap { $0.windows }
            if let first = wins.first {
                let img = UIGraphicsImageRenderer(bounds: first.bounds).image { _ in
                    for w in wins where !w.isHidden { w.drawHierarchy(in: w.frame, afterScreenUpdates: true) }
                }
                try? img.pngData()?.write(to: docs.appendingPathComponent("selftest-print.png"))
            }
            replyHandler(true, nil)
        default:
            replyHandler(nil, "unknown command \(cmd)")
        }
    }

    private func present(_ vc: UIViewController, fail: () -> Void) {
        let scene = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first
        var top = scene?.windows.first(where: { $0.isKeyWindow })?.rootViewController
        while let p = top?.presentedViewController { top = p }
        if let top { top.present(vc, animated: true) } else { fail() }
    }
}
