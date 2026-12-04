package app.readtrail;

import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

// The reading record format of src/sync.ts. Records stay JSONObjects, so fields this app does not use
// (free notes, for one) go back to the computer unchanged.
final class Records {
    // Always three fraction digits, like Date.toISOString(): the merge compares these as strings.
    private static final DateTimeFormatter ISO =
        DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC);
    static final String EPOCH = "1970-01-01T00:00:00.000Z";

    static String time(long millis) {
        return ISO.format(Instant.ofEpochMilli(millis));
    }

    static String now() {
        return time(System.currentTimeMillis());
    }

    static long millis(String time) {
        return Instant.parse(time).toEpochMilli();
    }

    static JSONObject position(int block, int offset) {
        JSONObject position = new JSONObject();
        put(position, "block", block);
        put(position, "offset", offset);
        return position;
    }

    static boolean precedes(JSONObject left, JSONObject right) {
        int a = left.optInt("block"), b = right.optInt("block");
        return a < b || a == b && left.optInt("offset") < right.optInt("offset");
    }

    // Also validates records from the computer, so no field is trusted.
    static JSONObject normalize(Object value) {
        JSONObject input = value instanceof JSONObject ? (JSONObject) value : new JSONObject();
        JSONObject position = input.optJSONObject("position");
        if (position == null || !(position.opt("block") instanceof Number) || !(position.opt("offset") instanceof Number)) {
            position = position(0, 0);
        }
        List<JSONObject> sessions = new ArrayList<>();
        for (JSONObject item : objects(input.optJSONArray("sessions"))) {
            if (item.opt("start") instanceof String) sessions.add(item);
        }
        List<JSONObject> notes = new ArrayList<>();
        List<JSONObject> raw = objects(input.optJSONArray("notes"));
        for (int index = 0; index < raw.size(); index++) {
            JSONObject item = raw.get(index);
            // Old notes get ids from their place in the list, so reading the same old record twice gives the same ids.
            if (!(item.opt("id") instanceof String)) put(item, "id", "old-" + index);
            if (!(item.opt("updated") instanceof String)) put(item, "updated", EPOCH);
            notes.add(item);
        }
        List<String> deleted = new ArrayList<>();
        JSONArray gone = input.optJSONArray("deleted");
        for (int index = 0; gone != null && index < gone.length(); index++) {
            if (gone.opt(index) instanceof String) deleted.add(gone.optString(index));
        }
        Object at = input.opt("positionAt");
        return record(position, at instanceof String ? (String) at : EPOCH, sessions, notes, deleted);
    }

    static JSONObject merge(JSONObject a, JSONObject b) {
        Set<String> gone = new LinkedHashSet<>(strings(a.optJSONArray("deleted")));
        gone.addAll(strings(b.optJSONArray("deleted")));
        Map<String, JSONObject> sessions = new LinkedHashMap<>();
        for (JSONObject item : concat(a, b, "sessions")) {
            String start = item.optString("start");
            JSONObject kept = sessions.get(start);
            String end = end(item);
            if (kept == null || end != null && (end(kept) == null || end.compareTo(end(kept)) > 0)) sessions.put(start, item);
        }
        List<JSONObject> keptSessions = new ArrayList<>();
        for (JSONObject item : sessions.values()) if (!gone.contains(item.optString("start"))) keptSessions.add(item);
        keptSessions.sort((x, y) -> x.optString("start").compareTo(y.optString("start")));
        Map<String, JSONObject> notes = new LinkedHashMap<>();
        for (JSONObject item : concat(a, b, "notes")) {
            JSONObject kept = notes.get(item.optString("id"));
            if (kept == null || item.optString("updated").compareTo(kept.optString("updated")) > 0) notes.put(item.optString("id"), item);
        }
        List<JSONObject> keptNotes = new ArrayList<>();
        for (JSONObject item : notes.values()) if (!gone.contains(item.optString("id"))) keptNotes.add(item);
        // On a tie, as with two old records, the further position wins so an empty record never erases one.
        int at = b.optString("positionAt").compareTo(a.optString("positionAt"));
        JSONObject newer = at > 0 || at == 0 && precedes(a.optJSONObject("position"), b.optJSONObject("position")) ? b : a;
        return record(newer.optJSONObject("position"), newer.optString("positionAt"), keptSessions, keptNotes, new ArrayList<>(gone));
    }

    // The last book read on any device: {id, at}, or null.
    static JSONObject newerLast(JSONObject a, JSONObject b) {
        return a == null || b != null && b.optString("at").compareTo(a.optString("at")) > 0 ? b : a;
    }

    static String end(JSONObject session) {
        return session.isNull("end") ? null : session.optString("end");
    }

    static List<JSONObject> objects(JSONArray array) {
        List<JSONObject> list = new ArrayList<>();
        for (int index = 0; array != null && index < array.length(); index++) {
            JSONObject item = array.optJSONObject(index);
            if (item != null) list.add(item);
        }
        return list;
    }

    static void put(JSONObject object, String key, Object value) {
        try {
            object.put(key, value);
        } catch (JSONException impossible) {
            throw new IllegalArgumentException(impossible);
        }
    }

    static void put(JSONArray array, int index, Object value) {
        try {
            array.put(index, value);
        } catch (JSONException impossible) {
            throw new IllegalArgumentException(impossible);
        }
    }

    private static List<String> strings(JSONArray array) {
        List<String> list = new ArrayList<>();
        for (int index = 0; array != null && index < array.length(); index++) list.add(array.optString(index));
        return list;
    }

    private static List<JSONObject> concat(JSONObject a, JSONObject b, String key) {
        List<JSONObject> list = objects(a.optJSONArray(key));
        list.addAll(objects(b.optJSONArray(key)));
        return list;
    }

    private static JSONObject record(JSONObject position, String positionAt, List<JSONObject> sessions, List<JSONObject> notes, List<String> deleted) {
        JSONObject record = new JSONObject();
        put(record, "position", position);
        put(record, "positionAt", positionAt);
        put(record, "sessions", new JSONArray(sessions));
        put(record, "notes", new JSONArray(notes));
        put(record, "deleted", new JSONArray(deleted));
        return record;
    }
}
