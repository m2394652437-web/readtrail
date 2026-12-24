package app.readtrail;

import org.json.JSONArray;
import org.json.JSONObject;

public final class VocabTest {
    private static void check(boolean ok, String msg) {
        if (!ok) throw new AssertionError(msg);
    }

    private static JSONObject entry(String id, String term, String updated, String def, boolean mastered) {
        JSONObject e = new JSONObject();
        Records.put(e, "id", id);
        Records.put(e, "bookId", "b1");
        Records.put(e, "bookTitle", "Book 1");
        Records.put(e, "term", term);
        Records.put(e, "definition", def);
        Records.put(e, "context", "");
        Records.put(e, "mastered", mastered);
        Records.put(e, "created", "2026-12-01T00:00:00.000Z");
        Records.put(e, "updated", updated);
        return e;
    }

    public static void main(String[] args) {
        JSONObject local = Vocab.empty();
        Records.put(local, "entries", new JSONArray()
            .put(entry("v1", "ephemeral", "2026-12-02T00:00:00.000Z", "old", false))
            .put(entry("v2", "lucid", "2026-12-01T00:00:00.000Z", "clear", false)));
        Records.put(local, "deleted", new JSONArray().put("v3"));

        JSONObject remote = Vocab.empty();
        Records.put(remote, "entries", new JSONArray()
            .put(entry("v1", "ephemeral", "2026-12-03T00:00:00.000Z", "new", true))
            .put(entry("v3", "gone", "2026-12-10T00:00:00.000Z", "nope", false))
            .put(entry("v4", "concise", "2026-12-04T00:00:00.000Z", "brief", false)));
        Records.put(remote, "deleted", new JSONArray().put("v2"));

        JSONObject merged = Vocab.merge(local, remote);
        JSONArray entries = merged.optJSONArray("entries");
        check(entries.length() == 2, "expected 2 entries");
        check("v4".equals(entries.optJSONObject(0).optString("id")), "v4 should sort first");
        check("v1".equals(entries.optJSONObject(1).optString("id")), "v1 should sort second");
        check("new".equals(entries.optJSONObject(1).optString("definition")), "newer definition wins");
        check(entries.optJSONObject(1).optBoolean("mastered"), "newer mastered wins");

        JSONArray deleted = merged.optJSONArray("deleted");
        check(deleted.length() == 2, "expected 2 tombstones");
        check("v2".equals(deleted.optString(0)) && "v3".equals(deleted.optString(1)), "tombstones sorted");

        String ctx = Vocab.extractContextSentence("First. The ephemeral spark faded! Last.", 11, 20, 280);
        check("The ephemeral spark faded!".equals(ctx), "context mismatch: " + ctx);

        JSONObject added = Vocab.addOrReplace(merged, entry("v2", "lucid", "", "re-added", false));
        check(added.optJSONArray("entries").length() == 3, "re-added entry should clear tombstone");

        JSONObject removed = Vocab.remove(added, "v4");
        check(removed.optJSONArray("entries").length() == 2, "removed entry should be gone");
        check(removed.optJSONArray("deleted").toString().contains("v4"), "removed entry should record tombstone");

        System.out.println("PASS VocabTest");
    }
}
