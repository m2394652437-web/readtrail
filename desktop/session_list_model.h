#pragma once

#include <QAbstractListModel>
#include <QJsonArray>
#include <QJsonObject>
#include <utility>

namespace readtrail {

// Keep the shared JSON snapshot and format only rows requested by the view.
class SessionListModel final : public QAbstractListModel {
public:
    using QAbstractListModel::QAbstractListModel;

    void setSessions(QJsonArray sessions, QString liveStart) {
        if (liveStart == liveStart_ && sessions == sessions_) return;
        beginResetModel();
        sessions_ = std::move(sessions);
        liveStart_ = std::move(liveStart);
        endResetModel();
    }

    int rowCount(const QModelIndex &parent = {}) const override {
        if (parent.isValid()) return 0;
        return sessions_.isEmpty() ? 1 : int(sessions_.size());
    }

    QVariant data(const QModelIndex &index, int role = Qt::DisplayRole) const override {
        if (role != Qt::DisplayRole || !index.isValid() || index.row() >= rowCount()) return {};
        if (sessions_.isEmpty()) return QStringLiteral("暂无满 10 分钟阅读会话");

        const auto session = sessions_.at(sessions_.size() - 1 - index.row()).toObject();
        const auto start = session.value(QStringLiteral("start")).toString();
        const auto end = session.value(QStringLiteral("end")).toString();
        const auto block = [&](const QString &key) {
            return session.value(key).toObject().value(QStringLiteral("block")).toInt() + 1;
        };
        const auto endLabel = !end.isEmpty() ? end.mid(11, 5)
            : start == liveStart_ ? QStringLiteral("阅读中") : QStringLiteral("结束缺失");
        return QStringLiteral("%1 %2 → %3 · 第%4→%5段")
            .arg(start.left(10), start.mid(11, 5), endLabel)
            .arg(block(QStringLiteral("from"))).arg(block(QStringLiteral("to")));
    }

private:
    QJsonArray sessions_;
    QString liveStart_;
};

} // namespace readtrail
