#pragma once

#include <QDateTime>
#include <QDir>
#include <QFile>
#include <QHash>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QSaveFile>
#include <QSet>
#include <QStandardPaths>
#include <QString>
#include <QStringList>
#include <QUuid>
#include <QVector>
#include <algorithm>
#include <functional>
#include <optional>
#include <utility>

namespace readtrail {

struct VocabEntry {
    QString id;
    QString bookId;
    QString bookTitle;
    int blockIndex = 0;
    int startOffset = 0; // UTF-16 offset within block
    int endOffset = 0;   // UTF-16 offset within block
    int docStart = 0;    // UTF-16 document offset
    int docEnd = 0;      // UTF-16 document offset
    int chapter = -1;
    QString term;
    QString definition;
    QString context;
    bool mastered = false;
    QString created;
    QString updated;

    QJsonObject toJson() const {
        QJsonObject obj;
        obj.insert(QStringLiteral("id"), id);
        obj.insert(QStringLiteral("bookId"), bookId);
        obj.insert(QStringLiteral("bookTitle"), bookTitle);
        obj.insert(QStringLiteral("blockIndex"), blockIndex);
        obj.insert(QStringLiteral("startOffset"), startOffset);
        obj.insert(QStringLiteral("endOffset"), endOffset);
        obj.insert(QStringLiteral("docStart"), docStart);
        obj.insert(QStringLiteral("docEnd"), docEnd);
        obj.insert(QStringLiteral("chapter"), chapter);
        obj.insert(QStringLiteral("term"), term);
        obj.insert(QStringLiteral("definition"), definition);
        obj.insert(QStringLiteral("context"), context);
        obj.insert(QStringLiteral("mastered"), mastered);
        obj.insert(QStringLiteral("created"), created);
        obj.insert(QStringLiteral("updated"), updated);
        return obj;
    }

    static std::optional<VocabEntry> fromJson(const QJsonObject &obj) {
        const QString id = obj.value(QStringLiteral("id")).toString().trimmed();
        const QString term = obj.value(QStringLiteral("term")).toString();
        if (id.isEmpty() || term.trimmed().isEmpty()) return std::nullopt;
        VocabEntry e;
        e.id = id;
        e.bookId = obj.value(QStringLiteral("bookId")).toString();
        e.bookTitle = obj.value(QStringLiteral("bookTitle")).toString();
        e.blockIndex = std::max(0, obj.value(QStringLiteral("blockIndex")).toInt());
        e.startOffset = std::max(0, obj.value(QStringLiteral("startOffset")).toInt());
        e.endOffset = std::max(e.startOffset, obj.value(QStringLiteral("endOffset")).toInt());
        e.docStart = std::max(0, obj.value(QStringLiteral("docStart")).toInt());
        e.docEnd = std::max(e.docStart, obj.value(QStringLiteral("docEnd")).toInt());
        e.chapter = obj.value(QStringLiteral("chapter")).toInt(-1);
        e.term = term;
        e.definition = obj.value(QStringLiteral("definition")).toString();
        e.context = obj.value(QStringLiteral("context")).toString();
        e.mastered = obj.value(QStringLiteral("mastered")).toBool(false);
        e.created = obj.value(QStringLiteral("created")).toString();
        e.updated = obj.value(QStringLiteral("updated")).toString();
        return e;
    }
};

class VocabStore {
public:
    explicit VocabStore(QString storageDir = {}) : dir_(std::move(storageDir)) {
        if (dir_.isEmpty()) {
            const QString base = QStandardPaths::writableLocation(QStandardPaths::AppDataLocation);
            if (!base.isEmpty()) dir_ = base + QStringLiteral("/vocab/v1");
        }
        load();
    }

    QString storageFile() const {
        return dir_.isEmpty() ? QString{} : dir_ + QStringLiteral("/entries.json");
    }

    const QVector<VocabEntry> &entries() const { return entries_; }

    QStringList deletedIds() const {
        QStringList out = deleted_.values();
        out.sort();
        return out;
    }

    QVector<VocabEntry> entriesForBook(const QString &bookId) const {
        QVector<VocabEntry> out;
        for (const auto &e : entries_) {
            if (e.bookId == bookId) out.append(e);
        }
        return out;
    }

    std::optional<VocabEntry> entryById(const QString &id) const {
        for (const auto &e : entries_) {
            if (e.id == id) return e;
        }
        return std::nullopt;
    }

    // masteredFilter: -1 all, 0 unmastered, 1 mastered
    QVector<VocabEntry> filter(const QString &bookId, const QString &query, int masteredFilter = -1) const {
        const QString q = query.trimmed();
        QVector<VocabEntry> out;
        for (const auto &e : entries_) {
            if (!bookId.isEmpty() && e.bookId != bookId) continue;
            if (masteredFilter == 0 && e.mastered) continue;
            if (masteredFilter == 1 && !e.mastered) continue;
            if (!q.isEmpty()) {
                const bool match = e.term.contains(q, Qt::CaseInsensitive) ||
                                   e.definition.contains(q, Qt::CaseInsensitive) ||
                                   e.context.contains(q, Qt::CaseInsensitive) ||
                                   e.bookTitle.contains(q, Qt::CaseInsensitive);
                if (!match) continue;
            }
            out.append(e);
        }
        return out;
    }

    // Returns list of (bookId, bookTitle) pairs present in the store, sorted by title.
    QVector<QPair<QString, QString>> books() const {
        QVector<QPair<QString, QString>> out;
        for (const auto &e : entries_) {
            if (e.bookId.isEmpty()) continue;
            const auto it = std::find_if(out.begin(), out.end(), [&](const auto &p) { return p.first == e.bookId; });
            if (it == out.end()) {
                out.append({e.bookId, e.bookTitle.isEmpty() ? e.bookId : e.bookTitle});
            } else if (it->second == it->first && !e.bookTitle.isEmpty()) {
                it->second = e.bookTitle;
            }
        }
        std::sort(out.begin(), out.end(), [](const auto &a, const auto &b) {
            return a.second.compare(b.second, Qt::CaseInsensitive) < 0;
        });
        return out;
    }

    QString addEntry(VocabEntry entry) {
        const QString now = isoNow();
        if (entry.id.isEmpty()) {
            entry.id = QStringLiteral("vocab-") + QUuid::createUuid().toString(QUuid::Id128);
        }
        entry.term = entry.term.trimmed();
        entry.definition = entry.definition.trimmed();
        entry.context = entry.context.trimmed();
        if (entry.created.isEmpty()) entry.created = now;
        entry.updated = now;
        deleted_.remove(entry.id);
        entries_.erase(std::remove_if(entries_.begin(), entries_.end(),
                                      [&](const VocabEntry &e) { return e.id == entry.id; }),
                       entries_.end());
        entries_.prepend(entry);
        sortEntries();
        save();
        notify();
        return entry.id;
    }

    bool updateEntry(const QString &id, const QString &term, const QString &definition,
                     const QString &context, bool mastered) {
        for (auto &e : entries_) {
            if (e.id != id) continue;
            e.term = term.trimmed();
            e.definition = definition.trimmed();
            e.context = context.trimmed();
            e.mastered = mastered;
            e.updated = isoNow();
            sortEntries();
            save();
            notify();
            return true;
        }
        return false;
    }

    bool setMastered(const QString &id, bool mastered) {
        for (auto &e : entries_) {
            if (e.id != id) continue;
            if (e.mastered == mastered) return true;
            e.mastered = mastered;
            e.updated = isoNow();
            sortEntries();
            save();
            notify();
            return true;
        }
        return false;
    }

    bool removeEntry(const QString &id) {
        const qsizetype before = entries_.size();
        entries_.erase(std::remove_if(entries_.begin(), entries_.end(),
                                      [&](const VocabEntry &e) { return e.id == id; }),
                       entries_.end());
        if (entries_.size() == before) return false;
        deleted_.insert(id);
        save();
        notify();
        return true;
    }

    bool load() {
        entries_.clear();
        deleted_.clear();
        const QString path = storageFile();
        if (path.isEmpty()) return false;
        QFile file(path);
        if (!file.exists()) return true;
        if (!file.open(QIODevice::ReadOnly)) return false;
        const QJsonDocument doc = QJsonDocument::fromJson(file.readAll());
        if (!doc.isObject()) return false;
        const QJsonObject root = doc.object();
        const QJsonArray deletedArr = root.value(QStringLiteral("deleted")).toArray();
        for (const auto &val : deletedArr) {
            const QString id = val.toString().trimmed();
            if (!id.isEmpty()) deleted_.insert(id);
        }
        const QJsonArray arr = root.value(QStringLiteral("entries")).toArray();
        for (const auto &val : arr) {
            if (!val.isObject()) continue;
            if (auto e = VocabEntry::fromJson(val.toObject())) {
                if (!deleted_.contains(e->id)) entries_.append(*e);
            }
        }
        sortEntries();
        return true;
    }

    QJsonObject toSyncJson() const {
        QJsonArray arr;
        for (const auto &e : entries_) arr.append(e.toJson());
        QJsonArray deletedArr;
        for (const auto &id : deletedIds()) deletedArr.append(id);
        QJsonObject root;
        root.insert(QStringLiteral("version"), 1);
        root.insert(QStringLiteral("entries"), arr);
        root.insert(QStringLiteral("deleted"), deletedArr);
        return root;
    }

    bool mergeFromJson(const QJsonObject &remote) {
        const QByteArray before = QJsonDocument(toSyncJson()).toJson(QJsonDocument::Compact);

        QSet<QString> mergedDeleted = deleted_;
        const QJsonArray remoteDeleted = remote.value(QStringLiteral("deleted")).toArray();
        for (const auto &val : remoteDeleted) {
            const QString id = val.toString().trimmed();
            if (!id.isEmpty()) mergedDeleted.insert(id);
        }

        QHash<QString, VocabEntry> byId;
        auto consider = [&](const VocabEntry &e) {
            if (mergedDeleted.contains(e.id)) return;
            auto it = byId.find(e.id);
            if (it == byId.end()) {
                byId.insert(e.id, e);
                return;
            }
            if (e.updated != it->updated) {
                if (e.updated > it->updated) *it = e;
            } else if (e.created > it->created) {
                *it = e;
            }
        };
        for (const auto &e : entries_) consider(e);
        const QJsonArray remoteEntries = remote.value(QStringLiteral("entries")).toArray();
        for (const auto &val : remoteEntries) {
            if (!val.isObject()) continue;
            if (auto e = VocabEntry::fromJson(val.toObject())) consider(*e);
        }

        QVector<VocabEntry> nextEntries;
        nextEntries.reserve(byId.size());
        for (auto it = byId.cbegin(); it != byId.cend(); ++it) nextEntries.append(it.value());

        deleted_ = std::move(mergedDeleted);
        entries_ = std::move(nextEntries);
        sortEntries();

        const QByteArray after = QJsonDocument(toSyncJson()).toJson(QJsonDocument::Compact);
        if (before == after) return false;
        save();
        notify();
        return true;
    }

    bool save() const {
        const QString path = storageFile();
        if (path.isEmpty()) return false;
        QDir().mkpath(dir_);
        QSaveFile file(path);
        if (!file.open(QIODevice::WriteOnly)) return false;
        const QByteArray bytes = QJsonDocument(toSyncJson()).toJson(QJsonDocument::Compact);
        if (file.write(bytes) != bytes.size()) return false;
        return file.commit();
    }

    static QString extractContextSentence(const QString &paragraph, int selStart, int selEnd, int maxLen = 280) {
        if (paragraph.isEmpty()) return {};
        const int len = int(paragraph.size());
        const int s = std::clamp(std::min(selStart, selEnd), 0, len);
        const int e = std::clamp(std::max(selStart, selEnd), s, len);

        auto isBoundary = [](QChar ch) {
            const ushort u = ch.unicode();
            return u == '.' || u == '!' || u == '?' || u == ';' ||
                   u == u'\u3002' || u == u'\uff01' || u == u'\uff1f' || u == u'\uff1b' ||
                   u == '\n';
        };

        int left = s;
        while (left > 0 && !isBoundary(paragraph.at(left - 1))) --left;
        int right = e;
        while (right < len) {
            if (isBoundary(paragraph.at(right))) {
                ++right;
                break;
            }
            ++right;
        }
        QString sentence = paragraph.mid(left, right - left).simplified();
        if (sentence.size() > maxLen) {
            // Keep a window centered around the selection if the sentence is very long.
            const int winLeft = std::max(0, s - maxLen / 2);
            const int winRight = std::min(len, winLeft + maxLen);
            sentence = paragraph.mid(winLeft, winRight - winLeft).simplified();
            if (winLeft > 0) sentence.prepend(QStringLiteral("…"));
            if (winRight < len) sentence.append(QStringLiteral("…"));
        }
        return sentence;
    }

    static QString exportMarkdown(const QVector<VocabEntry> &entries) {
        QString out;
        out += QStringLiteral("# 单词本\n\n");
        if (entries.isEmpty()) {
            out += QStringLiteral("暂无词条。\n");
            return out;
        }
        for (const auto &e : entries) {
            const QString status = e.mastered ? QStringLiteral("已掌握") : QStringLiteral("学习中");
            out += QStringLiteral("## %1\n\n").arg(e.term);
            out += QStringLiteral("- **释义**：%1\n").arg(e.definition.isEmpty() ? QStringLiteral("（空）") : e.definition);
            if (!e.context.isEmpty()) {
                out += QStringLiteral("- **例句**：%1\n").arg(e.context);
            }
            if (!e.bookTitle.isEmpty()) {
                out += QStringLiteral("- **来源**：%1\n").arg(e.bookTitle);
            }
            out += QStringLiteral("- **状态**：%1\n\n").arg(status);
        }
        return out;
    }

    static QString exportTsv(const QVector<VocabEntry> &entries) {
        auto cell = [](QString s) {
            s.replace(QLatin1Char('\r'), QLatin1Char(' '));
            s.replace(QLatin1Char('\n'), QLatin1Char(' '));
            s.replace(QLatin1Char('\t'), QLatin1Char(' '));
            return s.trimmed();
        };
        QString out = QStringLiteral("词条\t释义\t上下文例句\t来源书籍\t状态\n");
        for (const auto &e : entries) {
            out += cell(e.term) + QLatin1Char('\t') +
                   cell(e.definition) + QLatin1Char('\t') +
                   cell(e.context) + QLatin1Char('\t') +
                   cell(e.bookTitle) + QLatin1Char('\t') +
                   (e.mastered ? QStringLiteral("已掌握") : QStringLiteral("未掌握")) +
                   QLatin1Char('\n');
        }
        return out;
    }

    std::function<void()> changed;

private:
    static QString isoNow() {
        return QDateTime::currentDateTimeUtc().toString(Qt::ISODateWithMs);
    }

    void sortEntries() {
        std::sort(entries_.begin(), entries_.end(), [](const VocabEntry &a, const VocabEntry &b) {
            if (a.updated != b.updated) return a.updated > b.updated;
            if (a.created != b.created) return a.created > b.created;
            return a.id > b.id;
        });
    }

    void notify() {
        if (changed) changed();
    }

    QString dir_;
    QVector<VocabEntry> entries_;
    QSet<QString> deleted_;
};

} // namespace readtrail
