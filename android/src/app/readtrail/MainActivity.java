package app.readtrail;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Bitmap;
import android.os.Bundle;
import android.text.InputType;
import android.view.View;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.io.File;
import java.io.IOException;
import java.text.DateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Consumer;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

// The bookshelf: sync with the computer, download its books, open or delete the ones on the phone.
public class MainActivity extends Activity {
    private Ui ui;
    private Store store;
    private Sync sync;
    private TextView status;
    private Button syncButton, downloadButton;
    private LinearLayout remoteList, localList;
    private Shelf shelf;
    private final Map<String, Bitmap> covers = new HashMap<>();
    private View remoteSection;
    private List<JSONObject> remoteBooks = new ArrayList<>();
    private final List<CheckBox> boxes = new ArrayList<>();

    @Override
    protected void attachBaseContext(android.content.Context base) {
        super.attachBaseContext(Ui.themed(base));
    }

    @Override
    protected void onRestart() {
        super.onRestart();
        if (Ui.wantsDark(this) != ui.dark) recreate();
    }

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        ui = new Ui(this);
        store = new Store(this);
        sync = new Sync(store);

        LinearLayout page = column();
        page.setPadding(ui.dp(20), ui.dp(24), ui.dp(20), ui.dp(24));
        page.addView(ui.text("阅迹", 26, ui.ink));

        LinearLayout actions = new LinearLayout(this);
        actions.setPadding(0, ui.dp(16), 0, ui.dp(8));
        syncButton = ui.button("同步", true);
        syncButton.setOnClickListener(view -> sync(0));
        actions.addView(syncButton);
        Button address = ui.button("电脑地址", false);
        address.setOnClickListener(view -> askAddress(value -> {}));
        actions.addView(address, spaced());
        page.addView(actions);
        status = ui.text("", 14, ui.ink2);
        page.addView(status);

        LinearLayout remote = column();
        remote.setPadding(0, ui.dp(20), 0, 0);
        remote.addView(ui.text("电脑上的书", 17, ui.ink));
        remoteList = column();
        remote.addView(remoteList);
        downloadButton = ui.button("下载所选", true);
        downloadButton.setOnClickListener(view -> download());
        remote.addView(downloadButton, wrap());
        remoteSection = remote;
        page.addView(remote);

        TextView localTitle = ui.text("手机上的书", 17, ui.ink);
        localTitle.setPadding(0, ui.dp(24), 0, ui.dp(4));
        page.addView(localTitle);
        localList = column();
        page.addView(localList);
        shelf = new Shelf(this, ui, new Shelf.Books() {
            @Override
            public void open(JSONObject info) {
                MainActivity.this.open(info.optString("id"));
            }

            @Override
            public void remove(JSONObject info) {
                confirmRemove(info);
            }

            @Override
            public void moved(List<String> ids) {
                saveOrder(ids);
            }
        });
        LinearLayout.LayoutParams shelfParams = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        shelfParams.topMargin = ui.dp(16);
        page.addView(shelf, shelfParams);

        ScrollView scroll = new ScrollView(this);
        scroll.addView(page);
        ui.frame(scroll, ui.bg);
        paintStatus();
        paintRemote();

        // Like the web app: start where the last reading left off, on whichever device that was.
        JSONObject last = store.last();
        if (state == null && last != null && store.book(last.optString("id")).exists()) open(last.optString("id"));
    }

    @Override
    protected void onResume() {
        super.onResume();
        paintLocal();
    }

    private LinearLayout column() {
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        return layout;
    }

    private LinearLayout.LayoutParams wrap() {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        params.topMargin = ui.dp(8);
        return params;
    }

    private LinearLayout.LayoutParams spaced() {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        params.leftMargin = ui.dp(8);
        return params;
    }

    private void paintStatus() {
        long last = store.prefs.getLong("lastSync", 0);
        status.setText(last == 0 ? "还没同步过" : "上次同步：" + DateFormat.getDateTimeInstance().format(new Date(last)));
    }

    private void paintLocal() {
        localList.removeAllViews();
        shelf.clear();
        JSONArray library = store.library();
        if (library.length() == 0) localList.addView(ui.text("还没有书。点「同步」，再勾选要下载的书。", 13, ui.ink2));
        JSONObject last = store.last();
        for (int index = 0; index < library.length(); index++) {
            JSONObject info = library.optJSONObject(index);
            LinearLayout book = column();
            Shelf.Cover cover = new Shelf.Cover(this, ui);
            LinearLayout.LayoutParams coverParams = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            coverParams.bottomMargin = ui.dp(8);
            book.addView(cover, coverParams);
            String name = info.optString("name").replaceAll("\\s+$", "").replaceFirst("(?i)\\.(?:txt|md|markdown|epub)$", "");
            if (name.isEmpty()) name = info.optString("name");
            boolean reading = last != null && last.optString("id").equals(info.optString("id"));
            TextView title = ui.text(reading ? "在读 · " + name : name, 14, reading ? ui.accent : ui.ink);
            title.setMaxLines(2);
            title.setEllipsize(android.text.TextUtils.TruncateAt.END);
            title.setLineSpacing(0, 1.2f);
            book.addView(title);
            book.setContentDescription(name);
            shelf.add(info, book);
            loadCover(info, cover);
        }
    }

    // Covers come from the downloaded images; books downloaded before covers were shown get theirs found once.
    private void loadCover(JSONObject info, Shelf.Cover cover) {
        String id = info.optString("id");
        if (covers.containsKey(id)) {
            cover.show(covers.get(id));
            return;
        }
        int width = getResources().getDisplayMetrics().widthPixels / 2;
        Ui.WORK.execute(() -> {
            int index = info.has("cover") ? info.optInt("cover") : findCover(id);
            Bitmap bitmap = index < 0 ? null : Shelf.Cover.load(new File(store.assets(id), String.valueOf(index)), width);
            Ui.MAIN.post(() -> {
                covers.put(id, bitmap);
                cover.show(bitmap);
            });
        });
    }

    // Runs on WORK, which every library write goes through.
    private int findCover(String id) {
        int index;
        try {
            index = Sync.coverIndex(new JSONObject(Store.read(store.book(id))).optJSONObject("epub"));
        } catch (IOException | JSONException | OutOfMemoryError broken) {
            return -1;
        }
        JSONArray library = store.library();
        for (int at = 0; at < library.length(); at++) {
            if (library.optJSONObject(at).optString("id").equals(id)) Records.put(library.optJSONObject(at), "cover", index);
        }
        try {
            store.saveLibrary(library);
        } catch (IOException full) {
            // Found again next time.
        }
        return index;
    }

    private void saveOrder(List<String> ids) {
        Ui.WORK.execute(() -> {
            JSONArray library = store.library(), ordered = new JSONArray();
            for (String id : ids) {
                for (int index = 0; index < library.length(); index++) {
                    if (library.optJSONObject(index).optString("id").equals(id)) ordered.put(library.optJSONObject(index));
                }
            }
            // Books the shelf did not show, if a download landed meanwhile, keep their place at the end.
            for (int index = 0; index < library.length(); index++) {
                if (!ids.contains(library.optJSONObject(index).optString("id"))) ordered.put(library.optJSONObject(index));
            }
            try {
                store.saveLibrary(ordered);
            } catch (IOException full) {
                Ui.MAIN.post(() -> {
                    ui.toast("手机上保存失败。");
                    paintLocal();
                });
            }
        });
    }

    private void paintRemote() {
        remoteList.removeAllViews();
        boxes.clear();
        JSONArray library = store.library();
        for (JSONObject remote : remoteBooks) {
            String id = remote.optString("id");
            if (id.startsWith("pdf-")) {
                remoteList.addView(ui.text(remote.optString("name") + "（PDF，请在网页版阅读）", 15, ui.ink));
                continue;
            }
            JSONObject local = null;
            for (int index = 0; index < library.length(); index++) {
                if (library.optJSONObject(index).optString("id").equals(id)) local = library.optJSONObject(index);
            }
            if (local != null && local.optString("updated").compareTo(remote.optString("updated")) >= 0) continue;
            CheckBox box = new CheckBox(this);
            box.setText(remote.optString("name") + (local != null ? "（电脑上有新版本）" : ""));
            box.setTextColor(ui.ink);
            box.setTextSize(15);
            box.setTag(remote);
            box.setOnCheckedChangeListener((view, checked) -> paintDownload());
            boxes.add(box);
            remoteList.addView(box);
        }
        remoteSection.setVisibility(remoteList.getChildCount() == 0 ? View.GONE : View.VISIBLE);
        paintDownload();
    }

    private void paintDownload() {
        boolean any = false;
        for (CheckBox box : boxes) any |= box.isChecked();
        downloadButton.setEnabled(any && syncButton.isEnabled());
        downloadButton.setAlpha(downloadButton.isEnabled() ? 1 : .5f);
    }

    private void busy(boolean busy) {
        syncButton.setEnabled(!busy);
        syncButton.setAlpha(busy ? .5f : 1);
        paintDownload();
    }

    private void open(String id) {
        startActivity(new Intent(this, id.startsWith("pdf-") ? ReaderActivity.class : SharedReaderActivity.class)
            .putExtra("id", id));
    }

    // A new phone asks for the address, then the code; each wrong answer gets one more try.
    private void sync(int attempt) {
        busy(true);
        status.setText("正在同步…");
        JSONObject before = store.last();
        Ui.WORK.execute(() -> {
            try {
                sync.syncAll();
                List<JSONObject> remote = sync.remoteBooks();
                Ui.MAIN.post(() -> synced(remote, before));
            } catch (Sync.Failure failure) {
                Ui.MAIN.post(() -> {
                    status.setText(failure.getMessage());
                    if (attempt < 2 && failure.kind == Sync.CODE) askCode(value -> sync(attempt + 1));
                    else if (attempt < 2 && failure.kind == Sync.CONNECT) askAddress(value -> sync(attempt + 1));
                    busy(false);
                });
            } catch (IOException full) {
                Ui.MAIN.post(() -> {
                    status.setText("手机上保存失败。");
                    busy(false);
                });
            }
        });
    }

    private void synced(List<JSONObject> remote, JSONObject before) {
        remoteBooks = remote;
        store.prefs.edit().putLong("lastSync", System.currentTimeMillis()).apply();
        busy(false);
        paintStatus();
        paintRemote();
        paintLocal();
        // A manual sync means "take me to where I last read", on whichever device that was.
        JSONObject last = store.last();
        if (last != null && (before == null || !last.optString("at").equals(before.optString("at"))) &&
            store.book(last.optString("id")).exists()) open(last.optString("id"));
    }

    private void download() {
        List<JSONObject> chosen = new ArrayList<>();
        for (CheckBox box : boxes) if (box.isChecked()) chosen.add((JSONObject) box.getTag());
        busy(true);
        Ui.WORK.execute(() -> {
            int failed = 0;
            for (int index = 0; index < chosen.size(); index++) {
                String progress = "正在下载 " + (index + 1) + " / " + chosen.size() + "…";
                Ui.MAIN.post(() -> status.setText(progress));
                try {
                    sync.download(chosen.get(index));
                } catch (Sync.Failure | IOException | OutOfMemoryError error) {
                    failed++;
                }
            }
            String done = failed > 0 ? "有 " + failed + " 本没下载成功。" : "已下载 " + chosen.size() + " 本。";
            Ui.MAIN.post(() -> {
                status.setText(done);
                busy(false);
                covers.clear();
                paintRemote();
                paintLocal();
            });
        });
    }

    // The record goes back to the computer first; if that fails the book stays.
    private void confirmRemove(JSONObject info) {
        String id = info.optString("id");
        ui.show(ui.dialog()
            .setMessage("从手机上删除《" + info.optString("name") + "》？进度和笔记会先同步回电脑。")
            .setNegativeButton("取消", null)
            .setPositiveButton("删除", (dialog, which) -> {
                busy(true);
                status.setText("正在同步…");
                Ui.WORK.execute(() -> {
                    String result;
                    try {
                        sync.syncRecord(id);
                        JSONArray library = store.library(), kept = new JSONArray();
                        for (int index = 0; index < library.length(); index++) {
                            if (!library.optJSONObject(index).optString("id").equals(id)) kept.put(library.optJSONObject(index));
                        }
                        store.saveLibrary(kept);
                        Store.remove(store.book(id));
                        Store.remove(store.assets(id));
                        Store.remove(store.record(id));
                        result = "已删除。";
                    } catch (Sync.Failure failure) {
                        result = "没同步成功，书没删。" + failure.getMessage();
                    } catch (IOException full) {
                        result = "手机上保存失败，书没删。";
                    }
                    String message = result;
                    Ui.MAIN.post(() -> {
                        status.setText(message);
                        busy(false);
                        paintRemote();
                        paintLocal();
                    });
                });
            }));
    }

    private void askCode(Consumer<String> then) {
        ask("输入电脑终端里显示的配对码", store.prefs.getString("code", ""), InputType.TYPE_CLASS_TEXT, value -> {
            store.prefs.edit().putString("code", value).apply();
            then.accept(value);
        });
    }

    private void askAddress(Consumer<String> then) {
        ask("输入电脑终端里「手机访问」后面的地址，例如 192.168.1.5:4173", store.prefs.getString("server", "192.168."), InputType.TYPE_TEXT_VARIATION_URI | InputType.TYPE_CLASS_TEXT, value -> {
            store.prefs.edit().putString("server", value.replaceFirst("^https?://", "").replaceFirst("/+$", "")).apply();
            then.accept(value);
        });
    }

    private void ask(String message, String initial, int type, Consumer<String> then) {
        EditText input = new EditText(this);
        input.setInputType(type);
        input.setText(initial);
        input.setSelection(initial.length());
        input.setSingleLine();
        LinearLayout box = column();
        box.setPadding(ui.dp(20), ui.dp(8), ui.dp(20), 0);
        box.addView(input);
        ui.show(ui.dialog()
            .setMessage(message)
            .setView(box)
            .setNegativeButton("取消", null)
            .setPositiveButton("好", (dialog, which) -> {
                String value = input.getText().toString().trim();
                if (!value.isEmpty()) then.accept(value);
            }));
    }
}
