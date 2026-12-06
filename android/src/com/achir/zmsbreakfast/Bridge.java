package com.achir.zmsbreakfast;

import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.print.PrintAttributes;
import android.print.PrintDocumentAdapter;
import android.print.PrintManager;
import android.provider.MediaStore;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

/**
 * 網頁呼叫的 Android 功能（window.ZMSAndroid）：
 * 備份檔存到「下載/早餐店餐飲系統」＋分享選單、收據用手機的列印服務印（也可以存 PDF）、開網址、版本資訊。
 * JavaScript 介面在背景執行緒執行；回傳值一律是 JSON 字串。
 */
final class Bridge {
    final MainActivity a;
    WebView printView;          // 列印用的隱藏 WebView（要留住參考，列印完成前不能被回收）

    Bridge(MainActivity a) { this.a = a; }

    static String ok(Object... kv) {
        JSONObject o = new JSONObject();
        try { o.put("status", "ok"); for (int i = 0; i + 1 < kv.length; i += 2) o.put((String) kv[i], kv[i + 1]); } catch (Exception ignored) { }
        return o.toString();
    }
    static String err(Exception e) {
        JSONObject o = new JSONObject();
        try { o.put("status", "error"); o.put("message", String.valueOf(e.getMessage())); } catch (Exception ignored) { }
        return o.toString();
    }

    static String version(Context c) {
        try { return c.getPackageManager().getPackageInfo(c.getPackageName(), 0).versionName; } catch (Exception e) { return "0"; }
    }

    @JavascriptInterface
    public String getVersion() { return version(a); }

    @JavascriptInterface
    public String appInfo() { return ok("name", a.getString(R.string.app_name), "version", version(a), "platform", "android", "sdk", Build.VERSION.SDK_INT, "model", Build.MODEL); }

    /** 備份檔（文字）：存到「下載/早餐店餐飲系統」再開分享選單（LINE、雲端硬碟、Email…） */
    @JavascriptInterface
    public String saveText(String name, String text) {
        try {
            name = name.replaceAll("[\\\\/:*?\"<>|]", "_");
            byte[] data = text.getBytes(StandardCharsets.UTF_8);
            Uri uri = null;
            if (Build.VERSION.SDK_INT >= 29) {
                ContentValues v = new ContentValues();
                v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
                v.put(MediaStore.MediaColumns.MIME_TYPE, "application/json");
                v.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/早餐店餐飲系統");
                v.put(MediaStore.MediaColumns.IS_PENDING, 1);
                ContentResolver cr = a.getContentResolver();
                uri = cr.insert(MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), v);
                try (OutputStream out = cr.openOutputStream(uri)) { out.write(data); }
                ContentValues done = new ContentValues();
                done.put(MediaStore.MediaColumns.IS_PENDING, 0);
                cr.update(uri, done, null, null);
            } else {
                File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), "早餐店餐飲系統");
                dir.mkdirs();
                try (OutputStream out = new FileOutputStream(new File(dir, name))) { out.write(data); }
            }
            final Uri u = uri;
            if (u != null) a.runOnUiThread(() -> {
                Intent send = new Intent(Intent.ACTION_SEND).setType("application/json").putExtra(Intent.EXTRA_STREAM, u)
                        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                try { a.startActivity(Intent.createChooser(send, "分享備份檔").addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)); } catch (Exception ignored) { }
            });
            return ok("path", "下載/早餐店餐飲系統/" + name);
        } catch (Exception e) { return err(e); }
    }

    /** 收據：用 Android 的列印服務（藍牙／Wi-Fi 印表機，或存成 PDF） */
    @JavascriptInterface
    public void printHtml(final String html) {
        a.runOnUiThread(() -> {
            WebView w = new WebView(a);
            printView = w;
            w.setWebViewClient(new WebViewClient() {
                @Override
                public void onPageFinished(WebView v, String url) {
                    PrintManager pm = (PrintManager) a.getSystemService(Context.PRINT_SERVICE);
                    PrintDocumentAdapter ad = v.createPrintDocumentAdapter("收據");
                    pm.print("早餐店收據", ad, new PrintAttributes.Builder().build());
                }
            });
            w.loadDataWithBaseURL(null, html, "text/html", "utf-8", null);
        });
    }

    /** 只允許開啟 https 網址（GitHub 下載新版） */
    @JavascriptInterface
    public boolean openUrl(String url) {
        if (!url.startsWith("https://")) return false;
        try { a.startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); return true; } catch (Exception e) { return false; }
    }
}
