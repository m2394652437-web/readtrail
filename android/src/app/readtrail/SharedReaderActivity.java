package app.readtrail;

import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import java.io.ByteArrayInputStream;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Hosts the bundled Web reader. The Android shelf and sync service own the phone's files. */
public class SharedReaderActivity extends Activity {
    private static final String ORIGIN = "https://reader.readtrail.invalid";
    private static final String PAGE = ORIGIN + "/index.html";
    private static final Map<String, String> ASSETS = new HashMap<>();
    static {
        ASSETS.put("/index.html", "text/html");
        ASSETS.put("/style.css", "text/css");
        for (String module : new String[] {
            "main", "reader-platform", "reading-blocks", "document", "pdf", "sync", "epub", "weread"
        }) {
            ASSETS.put("/" + module + ".js", "text/javascript");
        }
    }
    private static final String POLICY = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
        + "connect-src 'self'; worker-src 'self'; img-src 'self' blob: data:; frame-src 'none'; form-action 'none'; base-uri 'none'";

    private WebView view;
    private Store store;
    private Sync sync;
    private String id;
    private volatile JSONArray imageMetadata = new JSONArray();
    private boolean nativeFallback;
    private boolean ready;

    @Override
    protected void attachBaseContext(android.content.Context base) {
        super.attachBaseContext(Ui.themed(base));
    }

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        store = new Store(this);
        sync = new Sync(store);
        id = getIntent().getStringExtra("id");
        if (id == null || !id.matches("[A-Za-z0-9_-]+") || !store.book(id).isFile()) {
            finish();
            return;
        }

        view = new WebView(this);
        WebSettings settings = view.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setBlockNetworkLoads(true);
        view.setWebViewClient(new ReaderClient());
        view.setWebChromeClient(new WebChromeClient());
        view.addJavascriptInterface(new ReaderBridge(), "ReadtrailAndroid");
        setContentView(view);
        view.loadUrl(PAGE);
    }

    private class ReaderClient extends WebViewClient {
        @Override public WebResourceResponse shouldInterceptRequest(WebView source, WebResourceRequest request) {
            Uri url = request.getUrl();
            if (!"GET".equals(request.getMethod()) || !local(url)) return unavailable();
            String path = url.getEncodedPath();
            try {
                String mime = ASSETS.get(path);
                if (mime != null) {
                    return response(mime, getAssets().open("reader" + path));
                }
                if ("/reader-data/book".equals(path)) {
                    String text = Store.read(store.book(id));
                    JSONObject epub = new JSONObject(text).optJSONObject("epub");
                    JSONArray images = epub == null ? null : epub.optJSONArray("assets");
                    imageMetadata = images == null ? new JSONArray() : images;
                    return response("application/json", new ByteArrayInputStream(text.getBytes(StandardCharsets.UTF_8)));
                }
                if (path != null && path.matches("/reader-data/image/[0-9]{1,9}")) {
                    String index = path.substring(path.lastIndexOf('/') + 1);
                    JSONArray image = imageMetadata.optJSONArray(Integer.parseInt(index));
                    if (image == null) return unavailable();
                    String imageMime = image.optString(3);
                    // The original payload's type is book metadata. Only serve it as an image.
                    if (!imageMime.matches("image/[a-zA-Z0-9.+-]+")) imageMime = "application/octet-stream";
                    return response(imageMime, new FileInputStream(new java.io.File(store.assets(id), index)));
                }
            } catch (IOException | JSONException ignored) {
                return unavailable();
            }
            return unavailable();
        }

        @Override public boolean shouldOverrideUrlLoading(WebView source, WebResourceRequest request) {
            Uri url = request.getUrl();
            if (request.isForMainFrame() && local(url) && "/index.html".equals(url.getEncodedPath())) return false;
            if (request.isForMainFrame() && request.hasGesture() && !local(url)
                    && ("https".equals(url.getScheme()) || "http".equals(url.getScheme()))) {
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, url));
                } catch (android.content.ActivityNotFoundException ignored) {}
            }
            return true;
        }

        @Override public void onReceivedError(WebView source, WebResourceRequest request, WebResourceError error) {
            if (request.isForMainFrame()) openNativeReader();
        }

        @Override public void onPageFinished(WebView source, String url) {
            if (!PAGE.equals(url)) return;
            source.evaluateJavascript("typeof HTMLElement.prototype.showPopover === 'function'"
                + " && typeof HTMLDialogElement.prototype.showModal === 'function'", supported -> {
                if (!"true".equals(supported)) openNativeReader();
            });
        }
    }

    private static boolean local(Uri uri) {
        return "https".equals(uri.getScheme()) && "reader.readtrail.invalid".equals(uri.getEncodedAuthority());
    }

    private static WebResourceResponse response(String mime, InputStream data) {
        String charset = mime.startsWith("text/") || "application/json".equals(mime) ? "UTF-8" : null;
        Map<String, String> headers = new HashMap<>();
        headers.put("Content-Security-Policy", POLICY);
        headers.put("X-Content-Type-Options", "nosniff");
        return new WebResourceResponse(mime, charset, 200, "OK", headers, data);
    }

    private static WebResourceResponse unavailable() {
        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", Collections.emptyMap(),
            new ByteArrayInputStream(new byte[0]));
    }

    private void dispatch(String event, String detail) {
        if (view != null && !isDestroyed()) {
            view.evaluateJavascript("window.dispatchEvent(new CustomEvent(" + JSONObject.quote(event)
                + ", { detail: " + detail + " }));", null);
        }
    }

    private void openNativeReader() {
        if (nativeFallback || isFinishing() || isDestroyed()) return;
        nativeFallback = true;
        startActivity(new Intent(this, ReaderActivity.class).putExtra("id", id));
        finish();
    }

    public final class ReaderBridge {
        @JavascriptInterface public String bookId() { return id; }

        @JavascriptInterface public String readValue(String key) {
            SharedPreferences prefs = store.prefs;
            switch (key) {
                case "lastBook":
                    JSONObject last = store.last();
                    return last == null ? null : last.toString();
                case "fontSize": return String.valueOf(prefs.getInt(key, 20));
                case "lineSpacing":
                    return JSONObject.quote(String.valueOf((double) Math.round(prefs.getFloat(key, 1.85f) * 100) / 100));
                case "theme": return JSONObject.quote(prefs.getString(key, ""));
                case "readingWidth": return JSONObject.quote(prefs.getInt(key, 70) + "rem");
                case "readingFont":
                    String font = prefs.getString(key, "serif");
                    if ("system".equals(font) || "sans".equals(font)) return JSONObject.quote("var(--ui-font)");
                    if ("kai".equals(font)) return JSONObject.quote(
                        "'LXGW WenKai', 'LXGW WenKai Mono', 'Kaiti SC', STKaiti, KaiTi, serif");
                    return JSONObject.quote("var(--serif)");
                case "underlineColor":
                    int color = prefs.getInt(key, 0);
                    return color == 0 ? null : JSONObject.quote(String.format(Locale.ROOT, "#%06x", color & 0xffffff));
                default:
                    if (key.equals("record." + id)) return store.readRecord(id).toString();
                    return prefs.getString("sharedReader." + key, null);
            }
        }

        @JavascriptInterface public boolean writeValue(String key, String json) {
            try {
                SharedPreferences.Editor editor = store.prefs.edit();
                switch (key) {
                    case "lastBook":
                        JSONObject last = new JSONObject(json);
                        if (!id.equals(last.optString("id"))) return false;
                        store.saveLast(last);
                        return true;
                    case "fontSize": editor.putInt(key, Integer.parseInt(json)); break;
                    case "lineSpacing": editor.putFloat(key, Float.parseFloat(jsonString(json))); break;
                    case "theme": editor.putString(key, jsonString(json)); break;
                    case "readingWidth": editor.putInt(key, Integer.parseInt(jsonString(json).replace("rem", ""))); break;
                    case "readingFont":
                        String value = jsonString(json);
                        editor.putString(key, value.equals("var(--ui-font)") ? "sans" : value.contains("KaiTi") ? "kai" : "serif");
                        break;
                    case "underlineColor": editor.putInt(key, 0xff000000 | Integer.parseInt(jsonString(json).substring(1), 16)); break;
                    default:
                        if (key.equals("record." + id)) {
                            store.saveRecord(id, new JSONObject(json));
                            return true;
                        }
                        editor.putString("sharedReader." + key, json);
                }
                editor.apply();
                return true;
            } catch (IOException | JSONException | IllegalArgumentException missing) {
                return false;
            }
        }

        @JavascriptInterface public void syncRecord(int request, String json) {
            Ui.WORK.execute(() -> {
                JSONObject remote = null;
                try {
                    remote = sync.exchangeRecord(id, Records.normalize(new JSONObject(json)));
                } catch (Sync.Failure | JSONException offline) {}
                JSONObject detail = new JSONObject();
                Records.put(detail, "id", request);
                Records.put(detail, "record", remote == null ? JSONObject.NULL : remote);
                Ui.MAIN.post(() -> dispatch("reader:android-record", detail.toString()));
            });
        }

        @JavascriptInterface public void syncLast() {
            Ui.WORK.execute(() -> {
                try {
                    sync.syncLast();
                } catch (Sync.Failure offline) {}
            });
        }

        @JavascriptInterface public void close() {
            Ui.WORK.execute(() -> {
                try {
                    sync.syncRecord(id);
                    sync.syncLast();
                } catch (Sync.Failure | IOException offline) {}
            });
            Ui.MAIN.post(SharedReaderActivity.this::finish);
        }
        @JavascriptInterface public void ready() { Ui.MAIN.post(() -> ready = true); }
        @JavascriptInterface public void failed() { Ui.MAIN.post(SharedReaderActivity.this::openNativeReader); }
    }

    private static String jsonString(String json) throws JSONException {
        return new JSONArray("[" + json + "]").getString(0);
    }

    @Override public void onBackPressed() {
        if (!ready || view == null) super.onBackPressed();
        else dispatch("reader:android-back", "null");
    }

    @Override protected void onPause() {
        if (ready) dispatch("reader:android-pause", "null");
        super.onPause();
    }

    @Override protected void onDestroy() {
        if (view != null) {
            view.removeJavascriptInterface("ReadtrailAndroid");
            view.destroy();
            view = null;
        }
        super.onDestroy();
    }
}
