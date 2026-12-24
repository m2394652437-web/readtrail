#pragma once

#include <QJsonArray>
#include <QJsonObject>

namespace readtrail {

// Reset when starting a session or replacing history after synchronization.
// Resolve the first match even if multiple sessions share a timestamp.
class LiveSessionCursor {
public:
    void reset() { index_ = -1; }

    void update(QJsonObject &record, const QString &start, const QJsonObject &position) {
        auto sessions = record.value(QStringLiteral("sessions")).toArray();
        auto matches = [&](qsizetype i) {
            return sessions.at(i).toObject().value(QStringLiteral("start")).toString() == start;
        };
        if (index_ < 0 || index_ >= sessions.size() || !matches(index_)) {
            index_ = 0;
            while (index_ < sessions.size() && !matches(index_)) ++index_;
            if (index_ == sessions.size()) return;
        }
        auto session = sessions.at(index_).toObject();
        if (session.value(QStringLiteral("to")) == position) return;
        session.insert(QStringLiteral("to"), position);
        sessions.replace(index_, session);
        record.insert(QStringLiteral("sessions"), sessions);
    }

private:
    qsizetype index_ = -1;
};

} // namespace readtrail
