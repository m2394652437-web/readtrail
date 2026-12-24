package app.readtrail;

import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

final class ShelfLayout {
    final JSONObject data;
    final JSONObject groups, placements, orders;
    private final JSONObject localGroups;

    ShelfLayout(JSONObject data) {
        this.data = data;
        groups = section("groups");
        placements = section("placements");
        orders = section("orders");
        localGroups = section("localGroups");
    }

    JSONObject exchangeData() {
        JSONObject shared = new JSONObject();
        Records.put(shared, "groups", groups);
        Records.put(shared, "placements", placements);
        Records.put(shared, "orders", orders);
        return shared;
    }

    ShelfLayout receive(JSONObject merged) {
        Records.put(merged, "localGroups", localGroups);
        return new ShelfLayout(merged);
    }

    private JSONObject section(String key) {
        JSONObject section = data.optJSONObject(key);
        if (section == null) {
            section = new JSONObject();
            Records.put(data, key, section);
        }
        return section;
    }

    void migrateOrder(JSONArray library) {
        if (library.length() == 0) return;
        JSONArray keys = new JSONArray();
        for (int i = 0; i < library.length(); i++) {
            JSONObject book = library.optJSONObject(i);
            if (book != null) keys.put("book:" + book.optString("id"));
        }
        change(orders, "", keys, 0);
    }

    private long nextTime() {
        long time = System.currentTimeMillis();
        for (JSONObject section : new JSONObject[]{groups, placements, orders}) {
            for (Iterator<String> keys = section.keys(); keys.hasNext();) {
                String key = keys.next();
                JSONObject entry = section.optJSONObject(key);
                if (entry != null) time = Math.max(time, entry.optLong("at") + 1);
            }
        }
        return time;
    }

    private static void change(JSONObject section, String key, Object value, long time) {
        JSONObject entry = new JSONObject();
        Records.put(entry, "at", time);
        Records.put(entry, "value", value);
        Records.put(section, key, entry);
    }

    private JSONObject group(String id) {
        JSONObject entry = groups.optJSONObject(id);
        return entry == null ? null : entry.optJSONObject("value");
    }

    String name(String id) {
        JSONObject group = group(id);
        return group == null ? "" : group.optString("name");
    }

    Map<String, String> parents() {
        Map<String, String> parents = new LinkedHashMap<>();
        List<String> ids = new ArrayList<>();
        groups.keys().forEachRemaining(ids::add);
        Collections.sort(ids);
        for (String id : ids) {
            JSONObject group = group(id);
            if (group == null) continue;
            String parent = group.isNull("parentId") ? "" : group.optString("parentId");
            parents.put(id, group(parent) == null ? "" : parent);
        }
        for (String id : ids) {
            Map<String, Integer> seen = new HashMap<>();
            List<String> path = new ArrayList<>();
            for (String current = id; parents.containsKey(current); current = parents.get(current)) {
                Integer from = seen.put(current, path.size());
                if (from != null) {
                    parents.put(Collections.max(path.subList(from, path.size())), "");
                    break;
                }
                path.add(current);
            }
        }
        return parents;
    }

    String placement(String id, Map<String, String> parents) {
        JSONObject entry = placements.optJSONObject(id);
        String folder = entry == null || entry.isNull("value") ? "" : entry.optString("value");
        return parents.containsKey(folder) ? folder : "";
    }

    Map<String, String> visibleParents(JSONArray library, Map<String, String> parents) {
        Set<String> visible = new HashSet<>();
        for (Iterator<String> keys = localGroups.keys(); keys.hasNext();) {
            includeParents(keys.next(), parents, visible);
        }
        for (int i = 0; i < library.length(); i++) {
            JSONObject book = library.optJSONObject(i);
            if (book != null) includeParents(placement(book.optString("id"), parents), parents, visible);
        }
        Map<String, String> filtered = new LinkedHashMap<>(parents);
        filtered.keySet().retainAll(visible);
        return filtered;
    }

    private static void includeParents(String folder, Map<String, String> parents, Set<String> visible) {
        while (parents.containsKey(folder) && visible.add(folder)) {
            folder = parents.get(folder);
        }
    }

    void createGroup(String id, String name, String parent) {
        saveGroup(id, name, parent);
        Records.put(localGroups, id, true);
    }

    void saveGroup(String id, String name, String parent) {
        saveGroup(id, name, parent, nextTime());
    }

    private void saveGroup(String id, String name, String parent, long time) {
        JSONObject value = new JSONObject();
        Records.put(value, "name", name);
        Records.put(value, "parentId", parent.isEmpty() ? JSONObject.NULL : parent);
        change(groups, id, value, time);
    }

    boolean nameTaken(String name, String parent, String except) {
        for (Map.Entry<String, String> group : parents().entrySet()) {
            if (parent.equals(group.getValue()) && !group.getKey().equals(except)
                && name.equals(name(group.getKey()))) return true;
        }
        return false;
    }

    void deleteGroup(String id) {
        Map<String, String> parents = parents();
        if (!parents.containsKey(id)) return;
        String parent = parents.get(id);
        long time = nextTime();
        for (Map.Entry<String, String> child : parents.entrySet()) {
            if (!id.equals(child.getValue())) continue;
            String base = name(child.getKey()), name = base;
            for (int suffix = 2; nameTaken(name, parent, child.getKey()); suffix++) {
                name = base + " (" + suffix + ")";
            }
            saveGroup(child.getKey(), name, parent, time);
        }
        if (!parent.isEmpty()) {
            for (Iterator<String> keys = placements.keys(); keys.hasNext();) {
                String bookId = keys.next();
                if (id.equals(placement(bookId, parents))) change(placements, bookId, parent, time);
            }
        }
        change(groups, id, JSONObject.NULL, time);
        localGroups.remove(id);
    }

    boolean moveBooks(List<String> ids, String source, String destination) {
        Map<String, String> parents = parents();
        if (ids.isEmpty() || !source.equals(parents.get(destination))) return false;
        for (String id : ids) {
            if (!source.equals(placement(id, parents))) return false;
        }
        long time = nextTime();
        for (String id : ids) change(placements, id, destination, time);
        return true;
    }

    void moveBook(String id, String folder) {
        change(placements, id, folder.isEmpty() ? JSONObject.NULL : folder, nextTime());
    }

    List<String> order(String folder, List<String> keys) {
        List<String> remaining = new ArrayList<>(keys), ordered = new ArrayList<>();
        JSONObject entry = orders.optJSONObject(folder);
        JSONArray saved = entry == null ? null : entry.optJSONArray("value");
        for (int i = 0; saved != null && i < saved.length(); i++) {
            String key = saved.optString(i);
            JSONObject placement = key.startsWith("book:") ? placements.optJSONObject(key.substring(5)) : null;
            if (placement != null && placement.optLong("at") > entry.optLong("at")) continue;
            if (remaining.remove(key)) ordered.add(key);
        }
        ordered.addAll(remaining);
        return ordered;
    }

    void reorder(String folder, List<String> visible) {
        JSONObject entry = orders.optJSONObject(folder);
        JSONArray previous = entry == null ? null : entry.optJSONArray("value");
        JSONArray updated = new JSONArray();
        int index = 0;
        Map<String, String> parents = parents();
        for (int i = 0; previous != null && i < previous.length(); i++) {
            String key = previous.optString(i);
            if (key.startsWith("group:")) {
                if (!folder.equals(parents.get(key.substring(6)))) continue;
            } else {
                String id = key.substring(5);
                JSONObject placement = placements.optJSONObject(id);
                if (placement != null && (placement.optLong("at") > entry.optLong("at") ||
                    !folder.equals(placement(id, parents)))) continue;
            }
            if (visible.contains(key)) updated.put(visible.get(index++));
            else updated.put(key);
        }
        while (index < visible.size()) updated.put(visible.get(index++));
        change(orders, folder, updated, nextTime());
    }
}
