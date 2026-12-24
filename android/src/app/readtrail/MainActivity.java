package app.readtrail;

import android.app.AlertDialog;
import android.view.Gravity;
import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Rect;
import android.graphics.pdf.PdfRenderer;
import android.icu.text.Collator;
import android.icu.text.RuleBasedCollator;
import android.net.Uri;
import android.os.Bundle;
import android.text.InputType;
import android.view.View;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.io.File;
import java.io.IOException;
import java.text.DateFormat;
import java.time.DateTimeException;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Date;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.HashSet;
import java.util.Set;
import java.util.Map;
import java.util.function.Consumer;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

// The bookshelf: sync with the computer, download its books, open or delete the ones on the phone.
public class MainActivity extends Activity {
    private static final int SCAN_PAIRING = 51, CAMERA_PERMISSION = 52;
    private static final String[] SHELF_SORT_OPTIONS = {"手动排序", "按名称", "最近阅读"};
    private static final int SORT_MANUAL = 0;
    private static final int SORT_NAME = 1;
    private static final int SORT_RECENT = 2;
    private static Boolean webReaderSupported;
    private WebView webReaderProbe;
    private String pendingBook;
    private final Runnable webReaderProbeTimeout = () -> finishWebReaderProbe(false);

    private Ui ui;
    private Store store;
    private Sync sync;
    private TextView status;
    private Button syncButton, remoteButton, remoteUp, downloadButton;
    private LinearLayout remoteList, localList;
    private LinearLayout remotePage;
    private ScrollView phonePage, remoteScroll;
    private TextView remoteTitle, remoteStatus;
    private String remoteFolder = "";
    private Map<String, String> remoteParents = Collections.emptyMap();
    private final Set<String> remoteSelection = new HashSet<>();
    private final List<JSONObject> downloadable = new ArrayList<>();
    private Shelf shelf;
    private Button folderUp, selectBooks;
    private boolean selecting;
    private final Set<String> selectedBooks = new HashSet<>();
    private TextView folderTitle;
    private String folder = "";
    private final Map<String, Bitmap> covers = new HashMap<>();
    private List<JSONObject> remoteBooks = new ArrayList<>();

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
        address.setOnClickListener(view -> {
            if (syncButton.isEnabled()) askAddress(value -> {});
        });
        actions.addView(address, spaced());
        Button scan = ui.button("扫码连接", false);
        scan.setOnClickListener(view -> {
            if (!syncButton.isEnabled()) return;
            if (checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) {
                openPairScanner();
            } else {
                requestPermissions(new String[] { Manifest.permission.CAMERA }, CAMERA_PERMISSION);
            }
        });
        actions.addView(scan, spaced());
        page.addView(actions);
        status = ui.text("", 14, ui.ink2);
        page.addView(status);

        LinearLayout topTools = new LinearLayout(this);
        remoteButton = ui.button("电脑书库", false);
        remoteButton.setOnClickListener(view -> showRemote(""));
        topTools.addView(remoteButton);
        Button vocabButton = ui.button("单词本", false);
        vocabButton.setOnClickListener(view -> showVocab(""));
        topTools.addView(vocabButton, spaced());
        page.addView(topTools, wrap());

        TextView localTitle = ui.text("手机上的书", 17, ui.ink);
        localTitle.setPadding(0, ui.dp(24), 0, ui.dp(4));
        page.addView(localTitle);
        folderTitle = ui.text("", 16, ui.ink);
        page.addView(folderTitle);
        LinearLayout folders = new LinearLayout(this);
        folderUp = ui.button("上一级", false);
        folderUp.setOnClickListener(view -> goUp());
        Button addFolder = ui.button("新建文件夹", false);
        addFolder.setOnClickListener(view -> editFolder(null));
        selectBooks = ui.button("多选", false);
        selectBooks.setOnClickListener(view -> setSelection(!selecting));
        Button sortShelf = ui.button("排序", false);
        sortShelf.setOnClickListener(view -> chooseShelfSort());
        addShelfAction(folders, folderUp);
        addShelfAction(folders, addFolder);
        addShelfAction(folders, selectBooks);
        addShelfAction(folders, sortShelf);
        page.addView(folders);
        localList = column();
        page.addView(localList);
        shelf = new Shelf(this, ui, new Shelf.Books() {
            @Override
            public void open(JSONObject info) {
                if (info.optBoolean("folder")) {
                    String id = info.optString("id");
                    Rect origin = shelf.tileBounds("group:" + id);
                    setSelection(false);
                    folder = id;
                    paintLocal(origin);
                } else if (selecting) {
                    String id = info.optString("id");
                    if (!selectedBooks.add(id)) selectedBooks.remove(id);
                    updateSelection();
                } else MainActivity.this.open(info.optString("id"));
            }

            @Override
            public void remove(JSONObject info) {
                tileActions(info);
            }

            @Override
            public void moved(List<String> ids) {
                saveOrder(ids);
            }

            @Override
            public void drop(List<String> ids, String destination, Consumer<Boolean> finish) {
                String source = folder;
                Ui.WORK.execute(() -> {
                    ShelfLayout layout = store.shelfLayout();
                    boolean saved = false;
                    if (layout.moveBooks(ids, source, destination)) {
                        try {
                            store.saveShelfLayout(layout);
                            saved = true;
                        } catch (IOException full) {
                            Ui.MAIN.post(() -> ui.toast("手机上保存失败。"));
                        }
                    }
                    boolean moved = saved;
                    Ui.MAIN.post(() -> finish.accept(moved));
                });
            }

            @Override
            public void dropped(List<String> ids) {
                selectedBooks.removeAll(ids);
                ui.toast("已移动 " + ids.size() + " 本书");
                paintLocal();
            }
        });
        LinearLayout.LayoutParams shelfParams = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        shelfParams.topMargin = ui.dp(16);
        page.addView(shelf, shelfParams);

        phonePage = new ScrollView(this);
        phonePage.addView(page);
        LinearLayout root = column();
        root.addView(phonePage, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1));
        remotePage = createRemotePage();
        root.addView(remotePage, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1));
        remotePage.setVisibility(View.GONE);
        ui.frame(root, ui.bg);
        paintStatus();
        paintDownload();

        checkWebReader();

        // Like the web app: start where the last reading left off, on whichever device that was.
        JSONObject last = store.last();
        if (handlePairing(getIntent())) return;
        if (state == null && last != null && store.book(last.optString("id")).exists()) open(last.optString("id"));
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handlePairing(intent);
    }

    private void openPairScanner() {
        startActivityForResult(new Intent(this, PairScannerActivity.class), SCAN_PAIRING);
    }

    @Override
    public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        if (request != CAMERA_PERMISSION) return;
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) openPairScanner();
        else showDownloadStatus("扫码需要相机权限。也可以手动输入电脑地址和配对码。");
    }

    @Override
    protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != SCAN_PAIRING || result != RESULT_OK || data == null) return;
        confirmPairing(data.getStringExtra("server"), data.getStringExtra("code"));
    }

    private boolean handlePairing(Intent intent) {
        Uri link = intent.getData();
        if (!Intent.ACTION_VIEW.equals(intent.getAction()) || link == null
            || !"readtrail".equals(link.getScheme()) || !"pair".equals(link.getEncodedAuthority())) return false;
        if (intent == getIntent()) setIntent(new Intent(Intent.ACTION_MAIN));
        confirmPairing(link.getQueryParameter("server"), link.getQueryParameter("code"));
        return true;
    }

    private void confirmPairing(String server, String code) {
        if (!validPairing(server, code)) {
            showDownloadStatus("配对链接无效，请重新扫码。");
            return;
        }
        ui.show(ui.dialog()
            .setMessage("连接到电脑 " + server + "？")
            .setNegativeButton("取消", null)
            .setPositiveButton("连接", (dialog, which) -> pair(server, code)));
    }

    static boolean validPairing(String server, String code) {
        if (code == null || code.isEmpty() || code.length() > 256
            || code.chars().anyMatch(value -> value < 32 || value == 127)) return false;
        if (server == null || !server.matches("[0-9]{1,3}(\\.[0-9]{1,3}){3}:[0-9]{1,5}")) return false;
        String[] parts = server.split(":");
        int port = Integer.parseInt(parts[1]);
        if (port == 0 || port > 65535) return false;
        for (String octet : parts[0].split("\\.")) {
            if (Integer.parseInt(octet) > 255) return false;
        }
        return true;
    }

    private void pair(String server, String code) {
        if (!syncButton.isEnabled()) {
            showDownloadStatus("请等当前操作完成后重新扫码。");
            return;
        }
        busy(true);
        showDownloadStatus("正在验证配对信息…");
        Ui.WORK.execute(() -> {
            try {
                List<JSONObject> remote = sync.remoteBooks(server, code);
                store.prefs.edit().putString("server", server).putString("code", code).apply();
                sync.syncVocabAsync(null);
                Ui.MAIN.post(() -> {
                    if (isDestroyed() || isFinishing()) return;
                    remoteBooks = remote;
                    remoteSelection.clear();
                    busy(false);
                    showDownloadStatus("已连接电脑。");
                    showRemote("");
                });
            } catch (Sync.Failure failure) {
                Ui.MAIN.post(() -> {
                    if (isDestroyed() || isFinishing()) return;
                    busy(false);
                    showDownloadStatus(failure.getMessage());
                });
            }
        });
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

    private void addShelfAction(LinearLayout toolbar, Button button) {
        button.setPadding(ui.dp(4), 0, ui.dp(4), 0);
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.MATCH_PARENT, 1);
        params.leftMargin = button == folderUp || toolbar.getChildCount() == 1 ? 0 : ui.dp(8);
        if (button == folderUp) params.rightMargin = ui.dp(8);
        toolbar.addView(button, params);
    }

    private void paintStatus() {
        long last = store.prefs.getLong("lastSync", 0);
        status.setText(last == 0 ? "还没同步过" : "上次同步：" + DateFormat.getDateTimeInstance().format(new Date(last)));
    }

    private void setSelection(boolean active) {
        selecting = active;
        if (!active) selectedBooks.clear();
        updateSelection();
    }

    private void updateSelection() {
        selectBooks.setText(selecting ? "完成 (" + selectedBooks.size() + ")" : "多选");
        shelf.showSelection(selecting, selectedBooks);
    }

    private void paintLocal() {
        paintLocal(null);
    }

    private String shelfSortKey(String directory) {
        return directory.isEmpty() ? "shelfSort" : "shelfSort." + directory;
    }

    private int defaultShelfSort(String directory) {
        return directory.isEmpty() ? SORT_MANUAL : SORT_NAME;
    }

    private void chooseShelfSort() {
        String key = shelfSortKey(folder);
        int currentSort = store.prefs.getInt(key, defaultShelfSort(folder));
        ui.show(ui.dialog().setTitle("书架排序")
            .setSingleChoiceItems(SHELF_SORT_OPTIONS, currentSort, (dialog, choice) -> {
                dialog.dismiss();
                if (choice == currentSort) return;
                store.prefs.edit().putInt(key, choice).apply();
                paintLocal();
            }));
    }

    private static String bookDisplayName(JSONObject info) {
        String name = info.optString("name");
        String title = name.replaceAll("\\s+$", "")
            .replaceFirst("(?i)\\.(?:txt|md|markdown|epub|pdf)$", "")
            .replaceFirst("(?i)\\s+\\(z-library\\.sk,\\s*1lib\\.sk,\\s*z-lib\\.sk\\)(?:\\s+\\([0-9]+\\))?$", "")
            .replaceAll("\\s+$", "");
        return title.isEmpty() ? name : title;
    }

    private List<String> displayOrder(ShelfLayout layout, String directory, List<String> keys,
                                      Map<String, JSONObject> books, int shelfSort) {
        if (shelfSort == SORT_MANUAL) return layout.order(directory, keys);
        RuleBasedCollator names = (RuleBasedCollator) Collator.getInstance(Locale.SIMPLIFIED_CHINESE);
        names.setNumericCollation(true);
        Map<String, String> titles = new HashMap<>();
        Map<String, Long> readTimes = new HashMap<>();
        for (String key : keys) {
            if (key.startsWith("group:")) {
                titles.put(key, layout.name(key.substring(6)));
            } else {
                String id = key.substring(5);
                titles.put(key, bookDisplayName(books.get(id)));
                if (shelfSort == SORT_RECENT) {
                    String positionAt = store.readRecord(id).optString("positionAt");
                    try {
                        readTimes.put(key, Records.millis(positionAt));
                    } catch (DateTimeException | ArithmeticException invalid) {
                        // A missing or malformed reading position sorts with unread books.
                    }
                }
            }
        }
        List<String> sorted = new ArrayList<>(keys);
        sorted.sort((one, two) -> {
            boolean oneFolder = one.startsWith("group:");
            boolean twoFolder = two.startsWith("group:");
            if (oneFolder != twoFolder) return oneFolder ? -1 : 1;
            int recent = Long.compare(readTimes.getOrDefault(two, 0L), readTimes.getOrDefault(one, 0L));
            if (recent != 0) return recent;
            int title = names.compare(titles.get(one), titles.get(two));
            return title == 0 ? one.compareTo(two) : title;
        });
        return sorted;
    }

    private void paintLocal(Rect origin) {
        shelf.prepareUpdate(origin);
        localList.removeAllViews();
        shelf.clear();
        JSONArray library = store.library();
        ShelfLayout layout = store.shelfLayout();
        Map<String, String> allParents = layout.parents();
        Map<String, String> parents = layout.visibleParents(library, allParents);
        while (!folder.isEmpty() && !parents.containsKey(folder)) folder = allParents.getOrDefault(folder, "");
        int shelfSort = store.prefs.getInt(shelfSortKey(folder), defaultShelfSort(folder));
        shelf.allowReordering(true);
        folderTitle.setText("书架" + folderPath(layout, parents, folder));
        folderUp.setVisibility(folder.isEmpty() ? View.GONE : View.VISIBLE);
        Map<String, List<String>> contents = new HashMap<>();
        Map<String, JSONObject> books = new HashMap<>();
        for (Map.Entry<String, String> group : parents.entrySet()) {
            contents.computeIfAbsent(group.getValue(), key -> new ArrayList<>()).add("group:" + group.getKey());
        }
        for (int index = 0; index < library.length(); index++) {
            JSONObject info = library.optJSONObject(index);
            String id = info.optString("id");
            books.put(id, info);
            contents.computeIfAbsent(layout.placement(id, parents), key -> new ArrayList<>()).add("book:" + id);
        }
        List<String> keys = contents.getOrDefault(folder, Collections.emptyList());
        selectedBooks.removeIf(id -> !books.containsKey(id) || !folder.equals(layout.placement(id, parents)));
        if (keys.isEmpty()) localList.addView(ui.text(folder.isEmpty()
            ? "还没有书。点「同步」，再到「电脑书库」选书。" : "文件夹为空。", 13, ui.ink2));
        JSONObject last = store.last();
        for (String key : displayOrder(layout, folder, keys, books, shelfSort)) {
            String id = key.substring(key.indexOf(':') + 1);
            if (key.startsWith("group:")) {
                JSONObject info = new JSONObject();
                Records.put(info, "id", id);
                Records.put(info, "folder", true);
                String name = layout.name(id);
                LinearLayout tile = column();
                tile.setClipChildren(false);
                int previewSort = store.prefs.getInt(shelfSortKey(id), defaultShelfSort(id));
                List<String> previews = displayOrder(layout, id, contents.getOrDefault(id, Collections.emptyList()), books, previewSort);
                if (previews.size() > 3) previews = previews.subList(0, 3);
                Shelf.FolderCover stack = new Shelf.FolderCover(this, ui, id, previews);
                LinearLayout.LayoutParams stackParams = new LinearLayout.LayoutParams(
                    LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
                stackParams.bottomMargin = ui.dp(8);
                tile.addView(stack, stackParams);
                TextView title = ui.text(name, 14, ui.ink);
                title.setMaxLines(2);
                title.setEllipsize(android.text.TextUtils.TruncateAt.END);
                tile.addView(title);
                tile.setContentDescription("文件夹 · " + name);
                shelf.add(key, info, tile);
                for (int i = 0; i < previews.size(); i++) {
                    String entry = previews.get(i);
                    String bookId = entry.startsWith("book:") ? entry.substring(5) :
                        firstFolderBook(entry.substring(6), layout, contents);
                    if (bookId != null) loadCover(books.get(bookId), stack.cover(i));
                }
                continue;
            }
            JSONObject info = books.get(id);
            LinearLayout book = column();
            Shelf.Cover cover = new Shelf.Cover(this, ui);
            LinearLayout.LayoutParams coverParams = new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
            coverParams.bottomMargin = ui.dp(8);
            book.addView(cover, coverParams);
            String name = bookDisplayName(info);
            boolean reading = last != null && last.optString("id").equals(info.optString("id"));
            TextView title = ui.text(reading ? "在读 · " + name : name, 14, reading ? ui.accent : ui.ink);
            title.setMaxLines(2);
            title.setEllipsize(android.text.TextUtils.TruncateAt.END);
            title.setLineSpacing(0, 1.2f);
            book.addView(title);
            book.setContentDescription(name);
            shelf.add(key, info, book);
            loadCover(info, cover);
        }
        updateSelection();
    }

    private String firstFolderBook(String id, ShelfLayout layout, Map<String, List<String>> contents) {
        ArrayDeque<String> pending = new ArrayDeque<>();
        pending.push("group:" + id);
        while (!pending.isEmpty()) {
            String next = pending.pop();
            if (next.startsWith("book:")) return next.substring(5);
            String current = next.substring(6);
            List<String> children = layout.order(current, contents.getOrDefault(current, Collections.emptyList()));
            for (int i = children.size() - 1; i >= 0; i--) pending.push(children.get(i));
        }
        return null;
    }

    // EPUB covers use downloaded images. A PDF cover comes from its first page.
    private void loadCover(JSONObject info, Shelf.Cover cover) {
        String id = info.optString("id");
        if (covers.containsKey(id)) {
            cover.show(covers.get(id));
            return;
        }
        int width = getResources().getDisplayMetrics().widthPixels / 2;
        Ui.WORK.execute(() -> {
            Bitmap bitmap = bookCover(info, id, width);
            Ui.MAIN.post(() -> {
                covers.put(id, bitmap);
                cover.show(bitmap);
            });
        });
    }

    private Bitmap bookCover(JSONObject info, String id, int width) {
        if (id.startsWith("pdf-")) {
            int size = Math.max(1, Math.min(width, 512));
            try (PdfRenderer pdf = PdfReaderActivity.open(store.pdf(id))) {
                return pdf.getPageCount() == 0 ? null : PdfReaderActivity.renderPage(pdf, 0, size, size * 3 / 2);
            } catch (IOException | RuntimeException | OutOfMemoryError broken) {
                return null;
            }
        }
        int index = info.has("cover") ? info.optInt("cover") : findCover(id);
        return index < 0 ? null : Shelf.Cover.load(new File(store.assets(id), String.valueOf(index)), width);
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

    private String folderPath(ShelfLayout layout, Map<String, String> parents, String id) {
        String path = "";
        while (!id.isEmpty() && parents.containsKey(id)) {
            path = " / " + layout.name(id) + path;
            id = parents.get(id);
        }
        return path;
    }

    private void goUp() {
        setSelection(false);
        folder = store.shelfLayout().parents().getOrDefault(folder, "");
        paintLocal();
    }

    @Override
    public void onBackPressed() {
        if (remotePage.getVisibility() == View.VISIBLE) goUpRemote();
        else if (selecting) setSelection(false);
        else if (folder.isEmpty()) super.onBackPressed();
        else goUp();
    }

    private void changeLayout(Consumer<ShelfLayout> edit, boolean repaint) {
        changeLayout(edit, repaint ? this::paintLocal : null);
    }

    private void changeLayout(Consumer<ShelfLayout> edit, Runnable afterSave) {
        Ui.WORK.execute(() -> {
            ShelfLayout layout = store.shelfLayout();
            edit.accept(layout);
            try {
                store.saveShelfLayout(layout);
                if (afterSave != null) Ui.MAIN.post(afterSave);
            } catch (IOException full) {
                Ui.MAIN.post(() -> {
                    ui.toast("手机上保存失败。");
                    paintLocal();
                });
            }
        });
    }

    private void saveOrder(List<String> keys) {
        String parent = folder;
        String sortKey = shelfSortKey(parent);
        int previousSort = store.prefs.getInt(sortKey, defaultShelfSort(parent));
        changeLayout(layout -> layout.reorder(parent, keys), () -> {
            if (previousSort != SORT_MANUAL) {
                store.prefs.edit().putInt(sortKey, SORT_MANUAL).apply();
            }
        });
    }

    private void editFolder(String id) {
        ShelfLayout layout = store.shelfLayout();
        String parent = id == null ? folder : layout.parents().getOrDefault(id, "");
        EditText input = new EditText(this);
        input.setSingleLine();
        if (id != null) input.setText(layout.name(id));
        ui.show(ui.dialog().setTitle(id == null ? "新建文件夹" : "重命名文件夹").setView(input)
            .setNegativeButton("取消", null).setPositiveButton("保存", (dialog, which) -> {
                String name = input.getText().toString().trim();
                if (name.isEmpty()) {
                    ui.toast("请输入文件夹名称。");
                    return;
                }
                String key = id == null ? java.util.UUID.randomUUID().toString() : id;
                changeLayout(current -> {
                    Map<String, String> parents = current.parents();
                    if (id == null || parents.containsKey(id)) {
                        String destination = id == null ? parent : parents.get(id);
                        if (current.nameTaken(name, destination, id)) {
                            Ui.MAIN.post(() -> ui.toast("已存在同名文件夹。"));
                        } else if (id == null) current.createGroup(key, name, destination);
                        else current.saveGroup(key, name, destination);
                    }
                }, true);
            }));
    }

    private void chooseFolder(String id, boolean isFolder) {
        ShelfLayout layout = store.shelfLayout();
        Map<String, String> parents = layout.visibleParents(store.library(), layout.parents());
        List<String> destinations = new ArrayList<>(), labels = new ArrayList<>();
        destinations.add("");
        labels.add("书架");
        for (String candidate : parents.keySet()) {
            String ancestor = candidate;
            while (!ancestor.isEmpty() && !ancestor.equals(id)) ancestor = parents.getOrDefault(ancestor, "");
            if (isFolder && ancestor.equals(id)) continue;
            destinations.add(candidate);
            labels.add("书架" + folderPath(layout, parents, candidate));
        }
        ui.show(ui.dialog().setTitle("移到文件夹").setItems(labels.toArray(new String[0]), (dialog, which) -> {
            String destination = destinations.get(which);
            String originFolder = folder;
            String tileKey = (isFolder ? "group:" : "book:") + id;
            changeLayout(current -> {
                if (isFolder) {
                    Map<String, String> currentParents = current.parents();
                    if (currentParents.containsKey(id) && !destination.equals(currentParents.get(id))) {
                        String name = current.name(id);
                        if (current.nameTaken(name, destination, id)) {
                            Ui.MAIN.post(() -> ui.toast("已存在同名文件夹。"));
                        } else current.saveGroup(id, name, destination);
                    }
                } else if (!destination.equals(current.placement(id, current.parents()))) {
                    current.moveBook(id, destination);
                }
            }, () -> {
                ShelfLayout current = store.shelfLayout();
                Map<String, String> updatedParents = current.parents();
                String parent = isFolder ? updatedParents.get(id) : current.placement(id, updatedParents);
                if (originFolder.equals(folder) && !destination.equals(folder) && destination.equals(parent)) {
                    shelf.flyInto(tileKey, "group:" + destination);
                }
                paintLocal();
            });
        }).setNegativeButton("取消", null));
    }

    private void tileActions(JSONObject info) {
        String id = info.optString("id");
        boolean isFolder = info.optBoolean("folder");
        if (isFolder) {
            ui.show(ui.dialog().setTitle(store.shelfLayout().name(id))
                .setItems(new String[]{"重命名", "移到文件夹", "删除文件夹"}, (dialog, which) -> {
                    if (which == 0) editFolder(id);
                    else if (which == 1) chooseFolder(id, true);
                    else ui.show(ui.dialog().setMessage("删除这个文件夹？其中的书和子文件夹将移到上一级。")
                        .setNegativeButton("取消", null)
                        .setPositiveButton("删除", (confirm, button) -> changeLayout(layout -> layout.deleteGroup(id), true)));
                }).setNegativeButton("取消", null));
        } else {
            ui.show(ui.dialog().setTitle(info.optString("name"))
                .setItems(new String[]{"移到文件夹", "从手机删除"}, (dialog, which) -> {
                    if (which == 0) chooseFolder(id, false);
                    else confirmRemove(info);
                }).setNegativeButton("取消", null));
        }
    }

    private LinearLayout createRemotePage() {
        LinearLayout page = column();
        page.setPadding(ui.dp(20), ui.dp(24), ui.dp(20), ui.dp(24));
        page.addView(ui.text("电脑书库", 26, ui.ink));
        remoteUp = ui.button("返回手机书架", false);
        remoteUp.setOnClickListener(view -> goUpRemote());
        page.addView(remoteUp, wrap());
        remoteTitle = ui.text("", 16, ui.ink);
        page.addView(remoteTitle);

        remoteList = column();
        remoteScroll = new ScrollView(this);
        remoteScroll.addView(remoteList);
        page.addView(remoteScroll, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1));

        remoteStatus = ui.text("", 14, ui.ink2);
        remoteStatus.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        page.addView(remoteStatus);
        downloadButton = ui.button("下载所选", true);
        downloadButton.setOnClickListener(view -> download());
        page.addView(downloadButton, wrap());
        return page;
    }

    private void showRemote(String destination) {
        remoteFolder = destination;
        phonePage.setVisibility(View.GONE);
        remotePage.setVisibility(View.VISIBLE);
        paintRemote();
        remoteScroll.scrollTo(0, 0);
    }

    private void goUpRemote() {
        if (remoteFolder.isEmpty()) {
            remotePage.setVisibility(View.GONE);
            phonePage.setVisibility(View.VISIBLE);
        } else {
            showRemote(remoteParents.getOrDefault(remoteFolder, ""));
        }
    }

    private void paintRemote() {
        if (remotePage.getVisibility() != View.VISIBLE) return;
        remoteList.removeAllViews();
        downloadable.clear();
        Map<String, JSONObject> localBooks = new HashMap<>();
        for (JSONObject book : Records.objects(store.library())) localBooks.put(book.optString("id"), book);

        ShelfLayout layout = store.shelfLayout();
        remoteParents = layout.parents();
        Set<String> visibleFolders = new HashSet<>();
        Set<String> availableIds = new HashSet<>();
        Map<String, String> locations = new HashMap<>();
        for (JSONObject remote : remoteBooks) {
            String id = remote.optString("id");
            JSONObject local = localBooks.get(id);
            if (local != null && local.optString("updated").compareTo(remote.optString("updated")) >= 0) continue;
            downloadable.add(remote);
            availableIds.add(id);
            String location = layout.placement(id, remoteParents);
            locations.put(id, location);
            while (!location.isEmpty() && visibleFolders.add(location)) location = remoteParents.get(location);
        }
        remoteSelection.retainAll(availableIds);
        while (!remoteFolder.isEmpty() && !visibleFolders.contains(remoteFolder)) {
            remoteFolder = remoteParents.getOrDefault(remoteFolder, "");
        }

        remoteUp.setText(remoteFolder.isEmpty() ? "返回手机书架" : "上一级");
        remoteTitle.setText("电脑书库" + folderPath(layout, remoteParents, remoteFolder));
        remoteTitle.setVisibility(remoteFolder.isEmpty() ? View.GONE : View.VISIBLE);
        for (Map.Entry<String, String> group : remoteParents.entrySet()) {
            String id = group.getKey();
            if (!remoteFolder.equals(group.getValue()) || !visibleFolders.contains(id)) continue;
            Button row = ui.button(layout.name(id) + " ›", false);
            row.setOnClickListener(view -> showRemote(id));
            LinearLayout.LayoutParams params = wrap();
            params.width = LinearLayout.LayoutParams.MATCH_PARENT;
            remoteList.addView(row, params);
        }

        for (JSONObject remote : downloadable) {
            String id = remote.optString("id");
            if (!remoteFolder.equals(locations.get(id))) continue;
            CheckBox box = new CheckBox(this);
            box.setText(remote.optString("name") + (localBooks.containsKey(id) ? "（电脑上有新版本）" : ""));
            box.setTextColor(ui.ink);
            box.setTextSize(15);
            box.setChecked(remoteSelection.contains(id));
            box.setEnabled(syncButton.isEnabled());
            box.setOnCheckedChangeListener((view, checked) -> {
                if (checked) remoteSelection.add(id);
                else remoteSelection.remove(id);
                paintDownload();
            });
            remoteList.addView(box);
        }
        if (remoteList.getChildCount() == 0) {
            remoteList.addView(ui.text(remoteBooks.isEmpty()
                ? "这里还没有可下载的书。可返回手机书架同步。" : "没有可下载或更新的书。", 14, ui.ink2));
        }
        paintDownload();
    }

    private void paintDownload() {
        downloadButton.setText("下载所选（" + remoteSelection.size() + " 本）");
        downloadButton.setEnabled(!remoteSelection.isEmpty() && syncButton.isEnabled());
        downloadButton.setAlpha(downloadButton.isEnabled() ? 1 : .5f);
    }

    private void busy(boolean busy) {
        syncButton.setEnabled(!busy);
        syncButton.setAlpha(busy ? .5f : 1);
        remoteButton.setEnabled(!busy);
        for (int index = 0; index < remoteList.getChildCount(); index++) {
            View row = remoteList.getChildAt(index);
            if (row instanceof CheckBox) row.setEnabled(!busy);
        }
        paintDownload();
    }

    private void checkWebReader() {
        if (webReaderSupported != null) return;
        try {
            webReaderProbe = new WebView(this);
            webReaderProbe.getSettings().setJavaScriptEnabled(true);
            webReaderProbe.setWebViewClient(new WebViewClient() {
                @Override public void onPageFinished(WebView source, String url) {
                    if (source != webReaderProbe) return;
                    source.evaluateJavascript("typeof HTMLElement.prototype.showPopover === 'function'"
                        + " && typeof HTMLDialogElement.prototype.showModal === 'function'", supported -> {
                        if (source == webReaderProbe) finishWebReaderProbe("true".equals(supported));
                    });
                }

                @Override public boolean onRenderProcessGone(WebView source, RenderProcessGoneDetail detail) {
                    if (source == webReaderProbe) finishWebReaderProbe(false);
                    return true;
                }
            });
            Ui.MAIN.postDelayed(webReaderProbeTimeout, 3000);
            webReaderProbe.loadUrl("about:blank");
        } catch (RuntimeException unavailable) {
            finishWebReaderProbe(false);
        }
    }

    private void finishWebReaderProbe(boolean supported) {
        disposeWebReaderProbe();
        webReaderSupported = supported;
        String id = pendingBook;
        pendingBook = null;
        if (id != null && !isFinishing() && !isDestroyed()) open(id);
    }

    private void disposeWebReaderProbe() {
        Ui.MAIN.removeCallbacks(webReaderProbeTimeout);
        WebView probe = webReaderProbe;
        webReaderProbe = null;
        if (probe != null) probe.destroy();
    }

    @Override protected void onDestroy() {
        disposeWebReaderProbe();
        super.onDestroy();
    }

    private void open(String id) {
        if (webReaderSupported == null) {
            pendingBook = id;
            return;
        }
        Class<? extends Activity> reader = webReaderSupported ? SharedReaderActivity.class : SharedReaderActivity.nativeReader(id);
        startActivity(new Intent(this, reader).putExtra("id", id));
    }

    // A new phone asks for the address, then the code; each wrong answer gets one more try.
    private void sync(int attempt) {
        busy(true);
        status.setText("正在同步…");
        Ui.WORK.execute(() -> {
            try {
                sync.syncAll();
                sync.syncShelf();
                sync.syncVocab();
                List<JSONObject> remote = sync.remoteBooks();
                Ui.MAIN.post(() -> synced(remote));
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

    private void showVocab(String initialQuery) {
        JSONObject vocab = store.readVocab();
        List<JSONObject> all = Records.objects(vocab.optJSONArray("entries"));
        LinearLayout content = column();
        content.setPadding(ui.dp(16), ui.dp(8), ui.dp(16), ui.dp(8));
        EditText search = new EditText(this);
        search.setHint("搜索单词、释义、例句或书名…");
        search.setSingleLine(true);
        search.setText(initialQuery);
        content.addView(search);
        boolean paired = !store.prefs.getString("server", "").isEmpty();
        TextView syncStatus = ui.text(paired ? "正在同步…" : "配对电脑后可同步单词本", 12, ui.ink2);
        content.addView(syncStatus);
        LinearLayout listBox = column();
        ScrollView scroller = new ScrollView(this);
        scroller.addView(listBox);
        content.addView(scroller, new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, ui.dp(360)));
        AlertDialog[] holder = new AlertDialog[1];
        Runnable render = () -> {
            listBox.removeAllViews();
            String q = search.getText().toString().trim().toLowerCase();
            int shown = 0;
            for (JSONObject entry : all) {
                String term = entry.optString("term");
                String def = entry.optString("definition");
                String ctx = entry.optString("context");
                String book = entry.optString("bookTitle");
                if (!q.isEmpty() &&
                    !term.toLowerCase().contains(q) &&
                    !def.toLowerCase().contains(q) &&
                    !ctx.toLowerCase().contains(q) &&
                    !book.toLowerCase().contains(q)) continue;
                shown++;
                boolean mastered = entry.optBoolean("mastered");
                LinearLayout row = column();
                row.setPadding(0, ui.dp(10), 0, ui.dp(10));
                String header = (mastered ? "[已掌握] " : "") + term;
                row.addView(ui.text(header, 16, mastered ? ui.ink2 : ui.ink));
                if (!def.isEmpty()) row.addView(ui.text(def, 14, ui.ink2));
                if (!book.isEmpty()) row.addView(ui.text(book, 12, ui.ink2));
                row.setOnClickListener(view -> {
                    if (holder[0] != null) holder[0].dismiss();
                    editVocabEntry(entry, search.getText().toString());
                });
                listBox.addView(row);
            }
            if (shown == 0) {
                TextView empty = ui.text(all.isEmpty() ? "单词本还是空的。" : "没有匹配的词条。", 14, ui.ink2);
                empty.setPadding(0, ui.dp(16), 0, ui.dp(16));
                listBox.addView(empty);
            }
        };
        search.addTextChangedListener(new android.text.TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
            @Override public void onTextChanged(CharSequence s, int start, int before, int count) { render.run(); }
            @Override public void afterTextChanged(android.text.Editable s) {}
        });
        render.run();
        holder[0] = ui.dialog()
            .setTitle("单词本（" + all.size() + "）")
            .setView(content)
            .setPositiveButton("关闭", null)
            .show();
        if (paired) sync.syncVocabAsync(current -> {
            if (isDestroyed() || isFinishing() || !holder[0].isShowing()) return;
            syncStatus.setText(current == null ? "同步未完成，显示本地词条" : "已与电脑同步");
            if (current == null || current.toString().equals(vocab.toString())) return;
            all.clear();
            all.addAll(Records.objects(current.optJSONArray("entries")));
            holder[0].setTitle("单词本（" + all.size() + "）");
            render.run();
        });
    }

    private void editVocabEntry(JSONObject entry, String query) {
        String entryId = entry.optString("id");
        LinearLayout form = column();
        form.setPadding(ui.dp(20), ui.dp(8), ui.dp(20), 0);
        EditText termInput = new EditText(this);
        termInput.setHint("词条");
        termInput.setText(entry.optString("term"));
        EditText defInput = new EditText(this);
        defInput.setHint("释义");
        defInput.setMinLines(2);
        defInput.setGravity(Gravity.TOP | Gravity.START);
        defInput.setText(entry.optString("definition"));
        EditText ctxInput = new EditText(this);
        ctxInput.setHint("上下文例句");
        ctxInput.setMinLines(2);
        ctxInput.setGravity(Gravity.TOP | Gravity.START);
        ctxInput.setText(entry.optString("context"));
        android.widget.CheckBox masteredBox = new android.widget.CheckBox(this);
        masteredBox.setText("已掌握");
        masteredBox.setTextColor(ui.ink);
        masteredBox.setChecked(entry.optBoolean("mastered"));
        form.addView(termInput);
        form.addView(defInput);
        form.addView(ctxInput);
        form.addView(masteredBox);
        ui.dialog()
            .setTitle("编辑词条")
            .setView(form)
            .setPositiveButton("保存", (dialog, which) -> {
                String term = termInput.getText().toString().trim();
                if (term.isEmpty()) return;
                String definition = defInput.getText().toString();
                String context = ctxInput.getText().toString();
                boolean mastered = masteredBox.isChecked();
                Ui.WORK.execute(() -> {
                    try {
                        store.saveVocab(Vocab.update(
                            store.readVocab(), entryId, term,
                            definition, context, mastered));
                    } catch (Exception ignored) {}
                    Ui.MAIN.post(() -> showVocab(query));
                });
            })
            .setNeutralButton("删除", (dialog, which) -> Ui.WORK.execute(() -> {
                try {
                    store.saveVocab(Vocab.remove(store.readVocab(), entryId));
                } catch (Exception ignored) {}
                Ui.MAIN.post(() -> showVocab(query));
            }))
            .setNegativeButton("取消", (dialog, which) -> showVocab(query))
            .show();
    }

    private void synced(List<JSONObject> remote) {
        remoteBooks = remote;
        store.prefs.edit().putLong("lastSync", System.currentTimeMillis()).apply();
        busy(false);
        paintStatus();
        paintRemote();
        paintLocal();
    }

    private void download() {
        List<JSONObject> chosen = new ArrayList<>();
        for (JSONObject remote : downloadable) {
            if (remoteSelection.contains(remote.optString("id"))) chosen.add(remote);
        }
        if (chosen.isEmpty() || !syncButton.isEnabled()) return;
        busy(true);
        Ui.WORK.execute(() -> {
            int failed = 0;
            String failure = "";
            for (int index = 0; index < chosen.size(); index++) {
                String progress = "正在下载 " + (index + 1) + " / " + chosen.size() + "…";
                Ui.MAIN.post(() -> showDownloadStatus(progress));
                try {
                    sync.download(chosen.get(index));
                } catch (Sync.Failure error) {
                    failed++;
                    failure = error.getMessage();
                } catch (IOException error) {
                    failed++;
                    failure = "下载中断或手机上保存失败。";
                } catch (OutOfMemoryError error) {
                    failed++;
                    failure = "手机内存不足。";
                }
            }
            String done = failed > 0 ? "有 " + failed + " 本没下载成功。" + failure : "已下载 " + chosen.size() + " 本。";
            Ui.MAIN.post(() -> {
                showDownloadStatus(done);
                busy(false);
                covers.clear();
                paintRemote();
                paintLocal();
            });
        });
    }

    private void showDownloadStatus(String message) {
        status.setText(message);
        remoteStatus.setText(message);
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
