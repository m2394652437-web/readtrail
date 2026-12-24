package app.readtrail;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;

// Vocabulary list format matching src/vocab-sync.ts and desktop/vocab_store.h.
final class Vocab {
    static JSONObject empty() {
        return payload(new ArrayList<>(), new TreeSet<>());
    }

    static JSONObject normalizeEntry(Object raw) {
        if (!(raw instanceof JSONObject)) return null;
        JSONObject input = (JSONObject) raw;
        String id = input.optString("id", "").trim();
        String term = input.optString("term", "");
        if (id.isEmpty() || term.trim().isEmpty()) return null;
        int startOffset = Math.max(0, input.optInt("startOffset", 0));
        int endOffset = Math.max(startOffset, input.optInt("endOffset", 0));
        int docStart = Math.max(0, input.optInt("docStart", 0));
        int docEnd = Math.max(docStart, input.optInt("docEnd", 0));
        JSONObject entry = new JSONObject();
        Records.put(entry, "id", id);
        Records.put(entry, "bookId", input.optString("bookId", ""));
        Records.put(entry, "bookTitle", input.optString("bookTitle", ""));
        Records.put(entry, "blockIndex", Math.max(0, input.optInt("blockIndex", 0)));
        Records.put(entry, "startOffset", startOffset);
        Records.put(entry, "endOffset", endOffset);
        Records.put(entry, "docStart", docStart);
        Records.put(entry, "docEnd", docEnd);
        Records.put(entry, "chapter", input.optInt("chapter", -1));
        Records.put(entry, "term", term);
        Records.put(entry, "definition", input.optString("definition", ""));
        Records.put(entry, "context", input.optString("context", ""));
        Records.put(entry, "mastered", input.optBoolean("mastered", false));
        Records.put(entry, "created", input.optString("created", ""));
        Records.put(entry, "updated", input.optString("updated", ""));
        return entry;
    }

    private static int compareVersion(JSONObject a, JSONObject b) {
        String au = a.optString("updated", "");
        String bu = b.optString("updated", "");
        if (!au.equals(bu)) return au.compareTo(bu);
        String ac = a.optString("created", "");
        String bc = b.optString("created", "");
        return ac.compareTo(bc);
    }

    static List<JSONObject> sortEntries(List<JSONObject> list) {
        List<JSONObject> out = new ArrayList<>(list);
        Collections.sort(out, (a, b) -> {
            int updated = b.optString("updated", "").compareTo(a.optString("updated", ""));
            if (updated != 0) return updated;
            int created = b.optString("created", "").compareTo(a.optString("created", ""));
            if (created != 0) return created;
            return b.optString("id", "").compareTo(a.optString("id", ""));
        });
        return out;
    }

    static JSONObject normalize(Object raw) {
        JSONObject input = raw instanceof JSONObject ? (JSONObject) raw : new JSONObject();
        Set<String> deleted = new TreeSet<>();
        JSONArray rawDeleted = input.optJSONArray("deleted");
        if (rawDeleted != null) {
            for (int i = 0; i < rawDeleted.length(); i++) {
                if (rawDeleted.opt(i) instanceof String) {
                    String id = rawDeleted.optString(i).trim();
                    if (!id.isEmpty()) deleted.add(id);
                }
            }
        }
        Map<String, JSONObject> byId = new LinkedHashMap<>();
        JSONArray rawEntries = input.optJSONArray("entries");
        if (rawEntries != null) {
            for (int i = 0; i < rawEntries.length(); i++) {
                JSONObject entry = normalizeEntry(rawEntries.opt(i));
                if (entry == null) continue;
                String id = entry.optString("id");
                if (deleted.contains(id)) continue;
                JSONObject existing = byId.get(id);
                if (existing == null || compareVersion(entry, existing) > 0) {
                    byId.put(id, entry);
                }
            }
        }
        return payload(sortEntries(new ArrayList<>(byId.values())), deleted);
    }

    static JSONObject merge(JSONObject local, JSONObject remote) {
        JSONObject a = normalize(local);
        JSONObject b = normalize(remote);
        Set<String> deleted = new TreeSet<>();
        JSONArray da = a.optJSONArray("deleted");
        JSONArray db = b.optJSONArray("deleted");
        for (int i = 0; da != null && i < da.length(); i++) deleted.add(da.optString(i));
        for (int i = 0; db != null && i < db.length(); i++) deleted.add(db.optString(i));
        Map<String, JSONObject> byId = new LinkedHashMap<>();
        for (JSONObject entry : concatEntries(a, b)) {
            String id = entry.optString("id");
            if (deleted.contains(id)) continue;
            JSONObject existing = byId.get(id);
            if (existing == null || compareVersion(entry, existing) > 0) {
                byId.put(id, entry);
            }
        }
        return payload(sortEntries(new ArrayList<>(byId.values())), deleted);
    }

    static JSONObject addOrReplace(JSONObject vocab, JSONObject entry) {
        JSONObject current = normalize(vocab);
        String now = Records.now();
        JSONObject clean = new JSONObject();
        String id = entry.optString("id", "").trim();
        if (id.isEmpty()) id = "vocab-" + UUID.randomUUID().toString().replace("-", "");
        Records.put(clean, "id", id);
        Records.put(clean, "bookId", entry.optString("bookId", ""));
        Records.put(clean, "bookTitle", entry.optString("bookTitle", ""));
        Records.put(clean, "blockIndex", Math.max(0, entry.optInt("blockIndex", 0)));
        int startOffset = Math.max(0, entry.optInt("startOffset", 0));
        int endOffset = Math.max(startOffset, entry.optInt("endOffset", 0));
        int docStart = Math.max(0, entry.optInt("docStart", 0));
        int docEnd = Math.max(docStart, entry.optInt("docEnd", 0));
        Records.put(clean, "startOffset", startOffset);
        Records.put(clean, "endOffset", endOffset);
        Records.put(clean, "docStart", docStart);
        Records.put(clean, "docEnd", docEnd);
        Records.put(clean, "chapter", entry.optInt("chapter", -1));
        Records.put(clean, "term", entry.optString("term", "").trim());
        Records.put(clean, "definition", entry.optString("definition", "").trim());
        Records.put(clean, "context", entry.optString("context", "").trim());
        Records.put(clean, "mastered", entry.optBoolean("mastered", false));
        String created = entry.optString("created", "");
        Records.put(clean, "created", created.isEmpty() ? now : created);
        Records.put(clean, "updated", now);

        Set<String> deleted = deletedSet(current);
        deleted.remove(id);
        List<JSONObject> entries = new ArrayList<>();
        for (JSONObject existing : Records.objects(current.optJSONArray("entries"))) {
            if (!id.equals(existing.optString("id"))) entries.add(existing);
        }
        entries.add(clean);
        return payload(sortEntries(entries), deleted);
    }

    static JSONObject update(JSONObject vocab, String id, String term, String definition, String context, boolean mastered) {
        JSONObject current = normalize(vocab);
        List<JSONObject> entries = new ArrayList<>();
        String now = Records.now();
        for (JSONObject existing : Records.objects(current.optJSONArray("entries"))) {
            if (id.equals(existing.optString("id"))) {
                Records.put(existing, "term", term.trim());
                Records.put(existing, "definition", definition.trim());
                Records.put(existing, "context", context.trim());
                Records.put(existing, "mastered", mastered);
                Records.put(existing, "updated", now);
            }
            entries.add(existing);
        }
        return payload(sortEntries(entries), deletedSet(current));
    }

    static JSONObject remove(JSONObject vocab, String id) {
        JSONObject current = normalize(vocab);
        Set<String> deleted = deletedSet(current);
        List<JSONObject> entries = new ArrayList<>();
        boolean found = false;
        for (JSONObject existing : Records.objects(current.optJSONArray("entries"))) {
            if (id.equals(existing.optString("id"))) {
                found = true;
            } else {
                entries.add(existing);
            }
        }
        if (found) deleted.add(id);
        return payload(sortEntries(entries), deleted);
    }

    static String extractContextSentence(String paragraph, int selStart, int selEnd, int maxLen) {
        if (paragraph == null || paragraph.isEmpty()) return "";
        int len = paragraph.length();
        int s = Math.max(0, Math.min(Math.min(selStart, selEnd), len));
        int e = Math.max(s, Math.min(Math.max(selStart, selEnd), len));
        int left = s;
        while (left > 0 && !isBoundary(paragraph.charAt(left - 1))) left--;
        int right = e;
        while (right < len) {
            if (isBoundary(paragraph.charAt(right))) {
                right++;
                break;
            }
            right++;
        }
        String sentence = paragraph.substring(left, right).replaceAll("\\s+", " ").trim();
        if (sentence.length() > maxLen) {
            int winLeft = Math.max(0, s - maxLen / 2);
            int winRight = Math.min(len, winLeft + maxLen);
            sentence = paragraph.substring(winLeft, winRight).replaceAll("\\s+", " ").trim();
            if (winLeft > 0) sentence = "…" + sentence;
            if (winRight < len) sentence = sentence + "…";
        }
        return sentence;
    }

    private static boolean isBoundary(char ch) {
        return ch == '.' || ch == '!' || ch == '?' || ch == ';' ||
               ch == '\u3002' || ch == '\uff01' || ch == '\uff1f' || ch == '\uff1b' ||
               ch == '\n';
    }

    private static Set<String> deletedSet(JSONObject vocab) {
        Set<String> deleted = new TreeSet<>();
        JSONArray arr = vocab.optJSONArray("deleted");
        if (arr != null) {
            for (int i = 0; i < arr.length(); i++) {
                String id = arr.optString(i, "").trim();
                if (!id.isEmpty()) deleted.add(id);
            }
        }
        return deleted;
    }

    private static List<JSONObject> concatEntries(JSONObject a, JSONObject b) {
        List<JSONObject> out = Records.objects(a.optJSONArray("entries"));
        out.addAll(Records.objects(b.optJSONArray("entries")));
        return out;
    }

    private static JSONObject payload(List<JSONObject> entries, Set<String> deleted) {
        JSONObject root = new JSONObject();
        Records.put(root, "version", 1);
        Records.put(root, "entries", new JSONArray(entries));
        Records.put(root, "deleted", new JSONArray(new ArrayList<>(deleted)));
        return root;
    }
}
