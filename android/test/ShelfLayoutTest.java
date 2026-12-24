package app.readtrail;

import java.util.List;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

public final class ShelfLayoutTest {
    private static void same(Object expected, Object actual) {
        if (!expected.equals(actual)) throw new AssertionError("expected " + expected + ", got " + actual);
    }

    public static void main(String[] args) throws Exception {
        ShelfLayout layout = new ShelfLayout(new JSONObject());
        layout.migrateOrder(new JSONArray("[{\"id\":\"b\"},{\"id\":\"a\"}]"));
        same(List.of("book:b", "book:a"), layout.order("", List.of("book:a", "book:b")));

        layout.saveGroup("a", "A", "b");
        layout.saveGroup("b", "B", "a");
        same("b", layout.parents().get("a"));
        same("", layout.parents().get("b"));
        layout.moveBook("book", "a");
        same("a", layout.placement("book", layout.parents()));
        layout.deleteGroup("a");
        same("b", layout.placement("book", layout.parents()));

        layout.reorder("", List.of("book:a", "book:new", "book:b"));
        layout.reorder("", List.of("book:b", "book:a"));
        same(List.of("book:b", "book:new", "book:a"),
            layout.order("", List.of("book:a", "book:new", "book:b")));
        layout.saveGroup("target", "Target", "");
        layout.moveBook("a", "target");
        layout.moveBook("a", "");
        same(List.of("book:b", "book:new", "book:a"),
            layout.order("", List.of("book:a", "book:new", "book:b")));
        same("", new ShelfLayout(new JSONObject(layout.data.toString())).placement("a", layout.parents()));
        downloadedFolders();
        batchMove();
    }

    private static void batchMove() {
        ShelfLayout layout = new ShelfLayout(new JSONObject());
        layout.saveGroup("target", "Target", "");
        layout.saveGroup("nested", "Nested", "target");
        layout.reorder("target", List.of("book:existing"));
        layout.moveBook("existing", "target");
        same(false, layout.moveBooks(List.of("a", "b"), "", "nested"));
        same(false, layout.moveBooks(List.of("a", "existing"), "", "target"));
        same("", layout.placement("a", layout.parents()));
        same(true, layout.moveBooks(List.of("a", "b"), "", "target"));
        same("target", layout.placement("a", layout.parents()));
        same("target", layout.placement("b", layout.parents()));
        same(layout.placements.optJSONObject("a").optLong("at"), layout.placements.optJSONObject("b").optLong("at"));
    }

    private static void downloadedFolders() throws Exception {
        ShelfLayout desktop = new ShelfLayout(new JSONObject());
        desktop.saveGroup("parent", "Parent", "");
        desktop.saveGroup("download", "Download", "parent");
        desktop.saveGroup("hidden", "Hidden", "parent");
        desktop.saveGroup("local-parent", "Local parent", "");
        desktop.moveBook("readable", "download");
        desktop.moveBook("remote-only", "hidden");
        desktop.reorder("parent", List.of("group:download", "group:hidden"));
        ShelfLayout phone = new ShelfLayout(new JSONObject()).receive(desktop.exchangeData());
        phone.createGroup("local", "Local", "local-parent");
        same(false, phone.exchangeData().has("localGroups"));
        same(true, phone.exchangeData().getJSONObject("groups").has("local"));
        phone = new ShelfLayout(new JSONObject(phone.data.toString()));
        phone = phone.receive(phone.exchangeData());
        same(Set.of("local", "local-parent"), phone.visibleParents(new JSONArray(), phone.parents()).keySet());
        JSONArray downloaded = new JSONArray("[{\"id\":\"readable\"}]");
        same(Set.of("parent", "download", "local", "local-parent"),
            phone.visibleParents(downloaded, phone.parents()).keySet());
        phone.reorder("parent", List.of("group:download"));
        same(List.of("group:download", "group:hidden"),
            phone.order("parent", List.of("group:hidden", "group:download")));
        phone.deleteGroup("local");
        same(Set.of("parent", "download"), phone.visibleParents(downloaded, phone.parents()).keySet());
    }
}
