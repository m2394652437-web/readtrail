// Run with desktop/test.sh
#include "../desktop/reading_calendar.h"
#include <cassert>

using namespace readtrail;

int main() {
    const auto utc = QTimeZone::utc();
    const auto now = CalendarBook::timestamp("2024-03-01T00:20:00Z");
    const QString live = "2024-02-29T23:50:00.000Z";
    const QJsonArray sessions{QJsonValue(QJsonObject{{"start", live}})};
    const auto current = CalendarBook::parse("Current", sessions, live, now);
    assert(CalendarBook::parse("Current", sessions, live, 0).sessions.empty());
    QHash<QString, CalendarBook> library;
    library.insert("a", current);
    library.insert("b", CalendarBook{"Other", {{now - 3600000, now + 3600000}}});
    auto month = [&](int m) { return calendarMonth({2024, m, 1}, now, library, "a", current, utc); };
    const auto feb = month(2);
    assert(feb.size() == 29 && feb[27].ms == 0);
    assert(feb.last().ms == 50 * 60000 && feb.last().level == 3);
    assert(feb.last().books.size() == 2 && feb.last().books.first().first == "Other");
    assert(month(3).first().ms == 40 * 60000);
    assert(month(4).first().ms == 0);
    assert(month(13).empty());

    const QTimeZone zone("America/New_York");
    if (zone.isValid()) {
        const auto start = CalendarBook::timestamp("2024-03-10T05:00:00Z");
        const auto end = CalendarBook::timestamp("2024-03-11T04:00:00Z");
        const auto days = calendarMonth({2024, 3, 1}, end, {}, "a", {"A", {{start, end}}}, zone);
        assert(days[9].ms == 23 * 3600000 && days[10].ms == 0);
    }
}
