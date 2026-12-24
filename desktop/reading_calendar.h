#pragma once

#include <QDateTime>
#include <QHash>
#include <QJsonArray>
#include <QJsonObject>
#include <QTimeZone>
#include <algorithm>

namespace readtrail {

struct CalendarDay {
    QDate date;
    qint64 ms = 0;
    int level = 0;
    QVector<QPair<QString, qint64>> books;
};

struct CalendarBook {
    QString title;
    struct Session { qint64 start, end; };
    QVector<Session> sessions;

    static qint64 timestamp(const QString &iso) {
        auto dt = QDateTime::fromString(iso, Qt::ISODateWithMs);
        if (!dt.isValid()) dt = QDateTime::fromString(iso, Qt::ISODate);
        return dt.isValid() ? dt.toMSecsSinceEpoch() : 0;
    }

    static CalendarBook parse(const QString &title, const QJsonArray &records,
                              const QString &liveStart = {}, qint64 liveEnd = 0) {
        CalendarBook book{title, {}};
        book.sessions.reserve(records.size());
        for (const auto &value : records) {
            const auto session = value.toObject();
            const auto iso = session.value(QStringLiteral("start")).toString();
            const auto start = timestamp(iso);
            const auto endIso = session.value(QStringLiteral("end")).toString();
            const auto end = endIso.isEmpty() && iso == liveStart ? liveEnd : timestamp(endIso);
            if (start > 0 && end > start) book.sessions.append(Session{start, end});
        }
        return book;
    }
};

inline QVector<CalendarDay> calendarMonth(QDate first, qint64 now,
        const QHash<QString, CalendarBook> &library, const QString &currentId,
        const CalendarBook &current, const QTimeZone &zone = QTimeZone::systemTimeZone()) {
    if (!first.isValid() || first.day() != 1) return {};
    QVector<CalendarDay> days(first.daysInMonth());
    QVector<qint64> boundaries;
    for (int i = 0; i <= days.size(); ++i) {
        const QDate date = first.addDays(i);
        if (i < days.size()) days[i].date = date;
        auto midnight = date.startOfDay(zone);
        if (!midnight.isValid()) midnight = date.addDays(1).startOfDay(zone);
        if (!midnight.isValid()) return {};
        boundaries.append(midnight.toMSecsSinceEpoch());
    }
    auto add = [&](const CalendarBook &book) {
        qint64 totals[31]{};
        for (const auto &session : book.sessions) {
            const auto start = std::max(session.start, boundaries.first());
            const auto end = std::min({session.end, now, boundaries.last()});
            if (start >= end) continue;
            // Local days can have different lengths at timezone transitions.
            int i = int(std::upper_bound(boundaries.cbegin(), boundaries.cend(), start)
                        - boundaries.cbegin()) - 1;
            for (; i < days.size() && boundaries[i] < end; ++i)
                totals[i] += std::min(end, boundaries[i + 1]) - std::max(start, boundaries[i]);
        }
        for (int i = 0; i < days.size(); ++i) {
            if (!totals[i]) continue;
            days[i].books.append({book.title, totals[i]});
            days[i].ms += totals[i];
        }
    };
    if (!currentId.isEmpty()) add(current);
    for (auto it = library.cbegin(); it != library.cend(); ++it)
        if (it.key() != currentId) add(it.value());
    for (auto &day : days) {
        std::sort(day.books.begin(), day.books.end(),
                  [](const auto &a, const auto &b) { return a.second > b.second; });
        const auto minutes = day.ms / 60000;
        day.level = !day.ms ? 0 : minutes < 15 ? 1 : minutes < 30 ? 2 : minutes < 60 ? 3 : 4;
    }
    return days;
}

} // namespace readtrail
