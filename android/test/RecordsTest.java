package app.readtrail;

import org.json.JSONObject;

// Records.merge must agree with mergeRecord in src/sync.ts, or the phone and the computer disagree.
// Run: android/test.sh
public class RecordsTest {
    public static void main(String[] args) {
        JSONObject a = Records.normalize(new JSONObject("""
            {"position": {"block": 3, "offset": 30}, "positionAt": "2026-01-01T00:00:00.000Z",
             "sessions": [{"start": "2026-01-01T00:00:00.000Z", "end": null, "from": {}, "to": {}},
                          {"start": "2026-01-02T00:00:00.000Z", "end": "2026-01-02T01:00:00.000Z"}],
             "notes": [{"id": "n1", "updated": "2026-01-01T00:00:00.000Z", "text": "old"},
                       {"id": "n2", "updated": "2026-01-01T00:00:00.000Z", "text": "gone"}],
             "deleted": []}"""));
        JSONObject b = Records.normalize(new JSONObject("""
            {"position": {"block": 9, "offset": 90}, "positionAt": "2026-01-03T00:00:00.000Z",
             "sessions": [{"start": "2026-01-01T00:00:00.000Z", "end": "2026-01-01T00:20:00.000Z"},
                          {"start": "2026-01-02T00:00:00.000Z", "end": null}],
             "notes": [{"id": "n1", "updated": "2026-01-02T00:00:00.000Z", "text": "new"}],
             "deleted": ["n2"]}"""));
        for (JSONObject merged : new JSONObject[] {Records.merge(a, b), Records.merge(b, a)}) {
            check(merged.getJSONObject("position").getInt("block") == 9, "newer position wins");
            check(merged.getJSONArray("notes").length() == 1, "deleted note stays deleted");
            check(merged.getJSONArray("notes").getJSONObject(0).getString("text").equals("new"), "newer note wins");
            check(merged.getJSONArray("sessions").getJSONObject(0).getString("end").equals("2026-01-01T00:20:00.000Z"), "ended session wins");
            check(!merged.getJSONArray("sessions").getJSONObject(1).isNull("end"), "an end beats no end");
        }
        // Two records that never moved: the further one wins, so an empty record never erases a position.
        JSONObject old = Records.normalize(new JSONObject("{\"position\": {\"block\": 5, \"offset\": 50}}"));
        check(Records.merge(old, Records.normalize(null)).getJSONObject("position").getInt("block") == 5, "tie keeps further");
        check(Records.merge(Records.normalize(null), old).getJSONObject("position").getInt("block") == 5, "tie keeps further");
        check(Records.time(0).equals(Records.EPOCH), "times look like Date.toISOString()");
        System.out.println("RecordsTest: ok");
    }

    private static void check(boolean ok, String what) {
        if (!ok) throw new AssertionError(what);
    }
}
