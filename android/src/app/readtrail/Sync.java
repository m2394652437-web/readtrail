package app.readtrail;

import android.util.Base64;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

// The phone side of the computer's /api (library.mjs). Every method blocks; call them off the main thread.
final class Sync {
    static final int CONNECT = 1, CODE = 2, OTHER = 3;

    static final class Failure extends Exception {
        final int kind;

        Failure(int kind, String message) {
            super(message);
            this.kind = kind;
        }
    }

    private final Store store;

    Sync(Store store) {
        this.store = store;
    }

    private HttpURLConnection connect(String path, String method, String body) throws Failure {
        return connect(path, method, body, store.prefs.getString("server", ""), store.prefs.getString("code", ""));
    }

    private HttpURLConnection connect(String path, String method, String body, String server, String code) throws Failure {
        if (server.isEmpty()) throw new Failure(CONNECT, "还没填电脑的地址。");
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL("http://" + server + path).openConnection();
            connection.setConnectTimeout(5000);
            connection.setReadTimeout(60000);
            connection.setRequestMethod(method);
            connection.setRequestProperty("X-Reader-Code", code);
            if (body != null) {
                connection.setDoOutput(true);
                try (OutputStream out = connection.getOutputStream()) {
                    out.write(body.getBytes(StandardCharsets.UTF_8));
                }
            }
            return connection;
        } catch (IOException | IllegalArgumentException offline) {
            if (connection != null) connection.disconnect();
            throw new Failure(CONNECT, "连不上电脑。请确认手机和电脑连着同一个 Wi-Fi，电脑上的阅迹开着。");
        }
    }

    private String call(String path, String method, String body) throws Failure {
        return readResponse(connect(path, method, body));
    }

    private String readResponse(HttpURLConnection connection) throws Failure {
        try {
            int status = connection.getResponseCode();
            if (status == 401) throw new Failure(CODE, "配对码不对。");
            InputStream in = status < 400 ? connection.getInputStream() : connection.getErrorStream();
            String text = in == null ? "" : readAll(in);
            if (status >= 400) {
                String message = "电脑上出错了。";
                try {
                    message = new JSONObject(text).optString("error", message);
                } catch (JSONException notJson) {
                    // Keep the general message.
                }
                throw new Failure(OTHER, message);
            }
            return text;
        } catch (IOException cut) {
            throw new Failure(CONNECT, "同步中断了，请再试一次。");
        } finally {
            connection.disconnect();
        }
    }

    private static String readAll(InputStream in) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buffer = new byte[1 << 16];
        for (int count; (count = in.read(buffer)) > 0;) out.write(buffer, 0, count);
        return out.toString("UTF-8");
    }

    private static String encode(String id) {
        try {
            return URLEncoder.encode(id, "UTF-8");
        } catch (IOException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    // [{id, name, updated}] on the computer.
    List<JSONObject> remoteBooks() throws Failure {
        return parseRemoteBooks(call("/api/library", "GET", null));
    }

    List<JSONObject> remoteBooks(String server, String code) throws Failure {
        HttpURLConnection connection = connect("/api/library", "GET", null, server, code);
        connection.setInstanceFollowRedirects(false);
        return parseRemoteBooks(readResponse(connection));
    }

    private List<JSONObject> parseRemoteBooks(String response) throws Failure {
        try {
            return Records.objects(new JSONObject(response).getJSONArray("books"));
        } catch (JSONException broken) {
            throw new Failure(OTHER, "电脑发来的书架看不懂。");
        }
    }

    // Snapshot after pending saves, then merge the response with the latest local record on WORK.
    void syncReading(String id, boolean includeLast, java.util.function.Consumer<JSONObject> onMerged) {
        Ui.WORK.execute(() -> {
            JSONObject local = store.readRecord(id);
            Ui.READER_SYNC.execute(() -> {
                try {
                    JSONObject remote = exchangeRecord(id, local);
                    Ui.WORK.execute(() -> {
                        if (!store.book(id).isFile()) return;
                        try {
                            store.mergeRecord(id, remote);
                            if (onMerged != null) {
                                JSONObject merged = store.readRecord(id);
                                Ui.MAIN.post(() -> onMerged.accept(merged));
                            }
                        } catch (IOException ignored) {}
                    });
                    if (includeLast) syncLast();
                } catch (Failure offline) {}
            });
        });
    }

    void syncRecord(String id) throws Failure, IOException {
        JSONObject remote = exchangeRecord(id, store.readRecord(id));
        store.mergeRecord(id, remote);
    }

    JSONObject exchangeRecord(String id, JSONObject local) throws Failure {
        try {
            return Records.normalize(new JSONObject(call("/api/records/" + encode(id), "POST", local.toString())));
        } catch (JSONException broken) {
            throw new Failure(OTHER, "电脑发来的记录看不懂。");
        }
    }

    void syncLast() throws Failure {
        JSONObject local = store.last();
        String text = local == null ? call("/api/last", "GET", null) : call("/api/last", "PUT", local.toString());
        JSONObject remote = null;
        try {
            if (!text.equals("null")) remote = new JSONObject(text);
        } catch (JSONException broken) {
            throw new Failure(OTHER, "电脑发来的记录看不懂。");
        }
        synchronized (Store.class) {
            store.saveLast(Records.newerLast(store.last(), remote));
        }
    }

    void syncShelf() throws Failure, IOException {
        try {
            ShelfLayout local = store.shelfLayout();
            JSONObject merged = new JSONObject(call("/api/shelf", "POST", local.exchangeData().toString()));
            store.saveShelfLayout(local.receive(merged));
        } catch (JSONException badResponse) {
            throw new Failure(OTHER, "电脑返回的书架数据无效。");
        }
    }

    // Keep network waits off WORK, where the reader opens books and saves edits.
    void syncVocabAsync(java.util.function.Consumer<JSONObject> onComplete) {
        Ui.READER_SYNC.execute(() -> {
            try {
                JSONObject remote = exchangeVocab();
                Ui.WORK.execute(() -> {
                    try {
                        store.mergeVocab(remote);
                        if (onComplete != null) {
                            JSONObject current = store.readVocab();
                            Ui.MAIN.post(() -> onComplete.accept(current));
                        }
                    } catch (IOException failure) {
                        if (onComplete != null) Ui.MAIN.post(() -> onComplete.accept(null));
                    }
                });
            } catch (Failure offline) {
                if (onComplete != null) Ui.MAIN.post(() -> onComplete.accept(null));
            }
        });
    }

    void syncVocab() throws Failure, IOException {
        store.mergeVocab(exchangeVocab());
    }

    private JSONObject exchangeVocab() throws Failure {
        try {
            JSONObject local = store.readVocab();
            JSONObject merged = new JSONObject(call("/api/vocab", "POST", local.toString()));
            return merged;
        } catch (JSONException badResponse) {
            throw new Failure(OTHER, "电脑返回的单词本数据无效。");
        }
    }

    void syncAll() throws Failure, IOException {
        JSONArray library = store.library();
        for (int index = 0; index < library.length(); index++) syncRecord(library.optJSONObject(index).optString("id"));
        syncLast();
    }

    // Saves the book with its images as separate files, so opening it later parses only the text.
    // The asset index of a book's cover, or -1, found as loadShelfCover in src/main.ts does.
    static int coverIndex(JSONObject epub) {
        if (epub == null) return -1;
        String names = "^(封面|cover)$";
        int chapter = -1;
        for (JSONObject entry : Records.objects(epub.optJSONArray("landmarks"))) {
            if (entry.optString("title").trim().matches("(?i)" + names) && entry.optJSONObject("target") != null) {
                chapter = entry.optJSONObject("target").optInt("chapter");
                break;
            }
        }
        if (chapter < 0) {
            List<JSONObject> chapters = Records.objects(epub.optJSONArray("chapters"));
            for (int index = 0; index < chapters.size() && chapter < 0; index++) {
                if (chapters.get(index).optString("title").trim().matches("(?i)" + names)) chapter = index;
            }
        }
        String key = epub.isNull("coverKey") ? null : epub.optString("coverKey");
        List<JSONObject> images = Records.objects(epub.optJSONArray("images"));
        for (JSONObject image : images) {
            if (key != null) break;
            if (image.optInt("chapter", -2) == chapter || Pattern.compile("(?:^| · )封面$|^cover$", Pattern.CASE_INSENSITIVE).matcher(image.optString("alt").trim()).find()) key = image.optString("key");
        }
        for (JSONObject image : images) {
            if (key != null) break;
            if (Pattern.compile("(?:^|/)cover\\.[^/]+$", Pattern.CASE_INSENSITIVE).matcher(image.optString("key")).find()) key = image.optString("key");
        }
        JSONArray assets = epub.optJSONArray("assets");
        for (int index = 0; key != null && assets != null && index < assets.length(); index++) {
            JSONArray asset = assets.optJSONArray(index);
            if (asset != null && key.equals(asset.optString(0))) return index;
        }
        return -1;
    }

    private JSONObject downloadPdf(JSONObject remote, String id) throws Failure, IOException {
        HttpURLConnection connection = connect("/api/books/" + encode(id) + "?format=pdf", "GET", null);
        File target = store.pdf(id);
        File temporary = new File(target.getPath() + ".tmp");
        try {
            int status = connection.getResponseCode();
            if (status == 401) throw new Failure(CODE, "配对码不对。");
            if (status == 404) throw new Failure(OTHER, "电脑上没有这本 PDF。");
            if (status != 200) throw new Failure(OTHER, "电脑返回了下载错误（" + status + "）。");
            if (!"application/pdf".equals(connection.getContentType())) {
                throw new Failure(OTHER, "请重启电脑上的阅迹服务后再试。");
            }
            long expected = connection.getContentLengthLong();
            target.getParentFile().mkdirs();
            try (InputStream in = connection.getInputStream();
                 FileOutputStream out = new FileOutputStream(temporary)) {
                byte[] buffer = new byte[64 * 1024];
                int header = 0;
                while (header < 1024) {
                    int count = in.read(buffer, header, 1024 - header);
                    if (count < 0) break;
                    header += count;
                }
                if (!new String(buffer, 0, header, StandardCharsets.US_ASCII).contains("%PDF-")) {
                    throw new Failure(OTHER, "电脑返回的文件不是有效的 PDF。");
                }
                out.write(buffer, 0, header);
                long received = header;
                for (int count; (count = in.read(buffer)) != -1;) {
                    out.write(buffer, 0, count);
                    received += count;
                }
                if (expected >= 0 && received != expected) throw new Failure(CONNECT, "PDF 下载中断，请再试一次。");
                out.getFD().sync();
            }
            if (!temporary.renameTo(target)) throw new IOException("Could not save the downloaded PDF");
            JSONObject book = new JSONObject();
            Records.put(book, "id", id);
            Records.put(book, "name", remote.optString("name"));
            Records.put(book, "blocks", new JSONArray());
            return book;
        } finally {
            connection.disconnect();
            temporary.delete();
        }
    }

    void download(JSONObject remote) throws Failure, IOException {
        String id = remote.optString("id");
        JSONObject book;
        try {
            if (!id.matches("[A-Za-z0-9_-]+")) throw new JSONException("Invalid book ID");
            boolean pdf = id.startsWith("pdf-");
            book = pdf ? downloadPdf(remote, id) : new JSONObject(call("/api/books/" + encode(id), "GET", null));
            if (!id.equals(book.optString("id"))) throw new JSONException("Unexpected book ID");
            JSONObject epub = book.optJSONObject("epub");
            File assets = store.assets(id);
            if (!pdf) Store.remove(assets);
            if (epub != null) {
                JSONArray list = epub.optJSONArray("assets");
                List<JSONArray> kept = new ArrayList<>();
                assets.mkdirs();
                for (int index = 0; list != null && index < list.length(); index++) {
                    JSONArray asset = list.getJSONArray(index);
                    try (FileOutputStream out = new FileOutputStream(new File(assets, String.valueOf(index)))) {
                        out.write(Base64.decode(asset.getString(1), Base64.DEFAULT));
                    }
                    kept.add(new JSONArray().put(asset.get(0)).put(asset.get(2)).put(asset.get(3)).put(asset.opt(4)));
                }
                // Each entry is now [key, width, height, type]; the image is books/<id>/<its index>.
                epub.put("assets", new JSONArray(kept));
            }
            Store.write(store.book(id), book.toString());
        } catch (JSONException | IllegalArgumentException broken) {
            throw new Failure(OTHER, "这本书的内容看不懂。");
        }
        JSONObject entry = new JSONObject();
        Records.put(entry, "id", id);
        Records.put(entry, "name", remote.optString("name"));
        Records.put(entry, "updated", remote.optString("updated"));
        Records.put(entry, "cover", coverIndex(book.optJSONObject("epub")));
        JSONArray library = store.library();
        int index = 0;
        while (index < library.length() && !library.optJSONObject(index).optString("id").equals(id)) index++;
        Records.put(library, index, entry);
        store.saveLibrary(library);
        syncRecord(id);
    }
}
