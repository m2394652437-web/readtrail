package app.readtrail;

import android.content.Context;
import android.content.SharedPreferences;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

// Files on the phone: books/<id>.json, books/<id>/<n> for each image, records/<id>.json, library.json.
final class Store {
    final File dir;
    final SharedPreferences prefs;

    Store(Context context) {
        dir = context.getFilesDir();
        prefs = context.getSharedPreferences("readtrail", Context.MODE_PRIVATE);
    }

    File book(String id) {
        return new File(dir, "books/" + id + ".json");
    }

    File assets(String id) {
        return new File(dir, "books/" + id);
    }

    File record(String id) {
        return new File(dir, "records/" + id + ".json");
    }

    // [{id, name, updated}], in the order the books were downloaded.
    JSONArray library() {
        try {
            return new JSONArray(read(new File(dir, "library.json")));
        } catch (IOException | JSONException missing) {
            return new JSONArray();
        }
    }

    void saveLibrary(JSONArray library) throws IOException {
        write(new File(dir, "library.json"), library.toString());
    }

    JSONObject readRecord(String id) {
        try {
            return Records.normalize(new JSONObject(read(record(id))));
        } catch (IOException | JSONException missing) {
            return Records.normalize(null);
        }
    }

    void saveRecord(String id, JSONObject record) throws IOException {
        synchronized (Store.class) {
            write(record(id), record.toString());
        }
    }

    void mergeRecord(String id, JSONObject remote) throws IOException {
        synchronized (Store.class) {
            saveRecord(id, Records.merge(readRecord(id), remote));
        }
    }

    JSONObject last() {
        try {
            return new JSONObject(prefs.getString("last", ""));
        } catch (JSONException none) {
            return null;
        }
    }

    void saveLast(JSONObject last) {
        prefs.edit().putString("last", last == null ? "" : last.toString()).apply();
    }

    static String read(File file) throws IOException {
        return new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8);
    }

    static void write(File file, String text) throws IOException {
        file.getParentFile().mkdirs();
        File temporary = new File(file.getPath() + ".tmp");
        try (FileOutputStream out = new FileOutputStream(temporary)) {
            out.write(text.getBytes(StandardCharsets.UTF_8));
            out.getFD().sync();
        }
        if (!temporary.renameTo(file)) throw new IOException("rename failed: " + file);
    }

    static void remove(File file) {
        File[] children = file.listFiles();
        if (children != null) for (File child : children) remove(child);
        file.delete();
    }
}
