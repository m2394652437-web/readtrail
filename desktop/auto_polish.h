#pragma once

#include <QCryptographicHash>
#include <QSaveFile>

namespace readtrail {
class AutoPolish {
public:
    std::function<void()> changed;
    std::function<void(QString)> status;

    AutoPolish() {
        QObject::connect(&scan_, &QTimer::timeout, &network_, [this] {
            if (!current()) { scan_.stop(); return; }
            const int end = std::min(scanRow_ + 48, bridge_->blockCount());
            for (; scanRow_ < end; ++scanRow_) {
                if (!isBody(scanRow_)) continue;
                const auto versions = history(scanRow_).value("versions").toArray();
                for (const auto &v : versions) {
                    if (v.toObject().value("source") == profile_) {
                        completed_.insert(scanRow_);
                        break;
                    }
                }
            }
            if (scanRow_ == bridge_->blockCount()) {
                scan_.stop();
                if (changed) changed();
            }
        });
        timer_.setSingleShot(true);
        QObject::connect(&timer_, &QTimer::timeout, &network_, [this] { advance(); });
    }
    ~AutoPolish() { pause(); }

    QString text(int block) const { return drafts_.value(block); }

    void setProfile(QString id, QString label, QJsonObject options) {
        const QString key = id == "legacy" ? QStringLiteral("v1") : digest(id);
        if (key != profile_) reset();
        profile_ = key;
        label_ = label;
        options_ = options;
    }

    QString progress() const {
        return QStringLiteral("当前模型已润色 %1 / %2 段").arg(completed_.size()).arg(total_);
    }

    QVector<QPair<QString,QString>> versions(int row) const {
        QVector<QPair<QString,QString>> out;
        if (!current() || !isBody(row)) return out;
        const auto entries = history(row).value("versions").toArray();
        for (int i = int(entries.size()) - 1; i >= 0; --i) {
            const auto entry = entries[i].toObject();
            out.append(qMakePair(entry.value("label").toString(), entry.value("text").toString()));
        }
        return out;
    }

    void restore(int row, int index) {
        if (!current() || !isBody(row) || legacy()) return;
        const auto doc = history(row);
        const int size = int(doc.value("versions").toArray().size());
        if (index < 0 || index >= size) return;
        if (reply_ && active_ == row) {
            cancelRequest();
            timer_.start(30);
        }
        select(row, doc, size - 1 - index);
    }

    void regenerate(int row, QString id, QString label, QJsonObject options) {
        if (!current() || !isBody(row) || legacy() || id == "legacy") return;
        timer_.stop();
        cancelRequest();
        failed_ = false;
        cursor_ = first_;
        left_ = end_ - begin_ + 1;
        request(row, digest(id), label, options, true);
    }

    void pause() {
        timer_.stop();
        cancelRequest();
        failed_ = false;
        first_ = -1;
    }

    void reset() {
        pause();
        scan_.stop();
        total_ = scanRow_ = 0;
        completed_.clear();
        drafts_.clear();
        bridge_ = nullptr;
        cacheDir_.clear();
        legacyDir_.clear();
        if (status) status({});
    }

    void update(TextBridge &bridge, int first, int last, int scope, bool configured) {
        if (bridge_ != &bridge || generation_ != bridge.docGeneration() || book_ != bridge.bookId()) {
            reset();
            bridge_ = &bridge;
            generation_ = bridge.docGeneration();
            book_ = bridge.bookId();
            const QString root = QStandardPaths::writableLocation(QStandardPaths::AppLocalDataLocation);
            if (!root.isEmpty()) {
                legacyDir_ = root + "/polish/v1/" + digest(book_) + "/";
                cacheDir_ = root + "/polish/v2/" + digest(book_) + "/";
                if (!QDir().mkpath(cacheDir_)) cacheDir_.clear();
            }
            for (int i = 0; i < bridge.blockCount(); ++i) if (isBody(i)) ++total_;
            scan_.start(10);
        }
        if (legacy()) configured = false;
        const int count = bridge.blockCount();
        if (first < 0 || first >= count || last < first || book_.isEmpty()) {
            pause();
            return;
        }
        last = std::min(last, count - 1);
        if (first_ == first && last_ == last && scope_ == scope && configured_ == configured) return;
        if (scope != scope_ || configured != configured_) failed_ = false;
        scope_ = scope;
        configured_ = configured;
        first_ = first;
        last_ = last;
        const auto &blocks = bridge.model().blocks();
        begin_ = first;
        end_ = last;
        if (scope == 1) {
            end_ = std::min(count - 1, last + 5 * (last - first + 1));
        } else if (scope == 2) {
            // A viewport may straddle chapters. Extend only the chapter at its top.
            end_ = first;
            const int chapter = blocks[first].chapter;
            if (chapter >= 0) {
                while (begin_ > 0 && blocks[begin_ - 1].chapter == chapter) --begin_;
                while (end_ + 1 < count && blocks[end_ + 1].chapter == chapter) ++end_;
            } else {
                while (begin_ > 0 && !blocks[begin_].headingLevel) --begin_;
                while (end_ + 1 < count && !blocks[end_ + 1].headingLevel) ++end_;
            }
            end_ = std::max(last, end_);
        } else if (scope == 3) {
            begin_ = 0;
            end_ = count - 1;
        }
        cursor_ = first;
        left_ = end_ - begin_ + 1;
        if (reply_) {
            if (manual_) return;
            if (configured && active_ >= begin_ && active_ <= end_ &&
                ((active_ >= first && active_ <= last) || !visibleMissing())) return;
            cancelRequest();
        }
        timer_.start(250);
    }

private:
    // Upstream messages may contain credentials. Only expose known causes and status codes.
    static QString failureReason(QNetworkReply *reply, const QByteArray &body, bool streamError, bool done) {
        const int code = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
        if (code >= 400) {
            const auto msg = QJsonDocument::fromJson(body).object().value("error").toString();
            if (code == 400 && msg.startsWith("对话内容不对"))
                return QStringLiteral("本地服务可能过旧（400），请重启 Reader 本地服务。");
            if (msg.startsWith("Codex 请求失败") || msg.contains("登录 ChatGPT"))
                return QStringLiteral("请检查 Codex 登录、额度和网络。");
            if (msg.startsWith("连不上 AI 接口")) return QStringLiteral("无法连接 AI 接口，请检查地址与网络。");
            const auto match = QRegularExpression(QStringLiteral("^AI 接口返回 ([0-9]{3})：")).match(msg);
            const int upstream = match.hasMatch() ? match.captured(1).toInt() : code;
            if (upstream == 401 || msg.startsWith("OpenRouter 认证失败"))
                return QStringLiteral("AI 认证失败，请检查密钥。");
            if (upstream == 429) return QStringLiteral("AI 请求受限，请检查额度或稍后重试。");
            if (code == 400) return QStringLiteral("请求无效（400），请检查 AI 设置。");
            return QStringLiteral("%1返回 HTTP %2。").arg(match.hasMatch() ? "AI 接口" : "本地服务").arg(upstream);
        }
        if (reply->error() == QNetworkReply::TimeoutError) return QStringLiteral("请求超时。");
        if (reply->error() != QNetworkReply::NoError) return QStringLiteral("本地服务连接异常。");
        if (streamError) return QStringLiteral("AI 接口在生成时返回错误。");
        return done ? QStringLiteral("AI 返回空白内容。") : QStringLiteral("未收到完整的 AI 回复。");
    }

    void cancelRequest() {
        if (!reply_) return;
        reply_->disconnect(&network_);
        reply_->abort();
        reply_->deleteLater();
        reply_ = nullptr;
    }
    static QString digest(const QString &s) {
        return QString::fromLatin1(QCryptographicHash::hash(s.toUtf8(), QCryptographicHash::Sha256).toHex());
    }
    bool legacy() const { return profile_ == "v1"; }
    bool current() const {
        return bridge_ && bridge_->docGeneration() == generation_ && bridge_->bookId() == book_;
    }
    bool isBody(int row) const {
        if (row < 0 || row >= bridge_->blockCount()) return false;
        const auto &b = bridge_->model().blocks().at(row);
        return !b.isBlank && !b.headingLevel && !b.text.trimmed().isEmpty();
    }
    bool eligible(int row) const { return !drafts_.contains(row) && isBody(row); }

    QString fileName(int row) const {
        return QString::number(row) + "-" + digest(bridge_->model().blocks().at(row).text);
    }
    QJsonObject history(int row) const {
        if (cacheDir_.isEmpty()) return {};
        const QString name = fileName(row);
        QFile input(cacheDir_ + name);
        if (!legacy() && input.open(QIODevice::ReadOnly)) return QJsonDocument::fromJson(input.readAll()).object();
        QFile legacy(legacyDir_ + name);
        if (!legacy.open(QIODevice::ReadOnly)) return {};
        const auto old = QString::fromUtf8(legacy.readAll()).trimmed();
        if (old.isEmpty()) return {};
        return {{"versions", QJsonArray{QJsonObject{{"source", "v1"}, {"label", "旧版缓存 · 模型未知"}, {"text", old}}}}};
    }
    // Selection belongs to the reading profile. It never changes a draft's actual source.
    void select(int row, QJsonObject doc, int index) {
        auto selected = doc.value("selected").toObject();
        selected.insert(profile_, index);
        doc.insert("selected", selected);
        drafts_.insert(row, doc.value("versions").toArray().at(index).toObject().value("text").toString());
        QSaveFile output(cacheDir_ + fileName(row));
        const auto bytes = QJsonDocument(doc).toJson(QJsonDocument::Compact);
        if (cacheDir_.isEmpty() || !output.open(QIODevice::WriteOnly) ||
            output.write(bytes) != bytes.size() || !output.commit()) {
            failed_ = true;
            if (status) status(QStringLiteral("无法保存本地缓存，已暂停润色。"));
        }
        if (changed) changed();
    }
    bool visibleMissing() const {
        for (int i = first_; i <= last_; ++i) if (eligible(i)) return true;
        return false;
    }
    void advance() {
        if (!bridge_ || first_ < 0 || bridge_->docGeneration() != generation_ || bridge_->bookId() != book_) return;
        bool loaded = false;
        int next = -1;
        // Bound synchronous file reads, even when reopening a fully cached book.
        for (int n = 0; n < 64 && left_ > 0; ++n) {
            const int row = cursor_;
            if (++cursor_ > end_) cursor_ = begin_;
            --left_;
            if (!eligible(row)) continue;
            const auto doc = history(row);
            const auto entries = doc.value("versions").toArray();
            const int selected = legacy() ? 0 : doc.value("selected").toObject().value(profile_).toInt(-1);
            const auto draft = entries.at(selected).toObject().value("text").toString();
            if (!draft.isEmpty()) {
                drafts_.insert(row, draft);
                loaded = true;
                continue;
            }
            if (!failed_ && configured_) {
                next = row;
                break;
            }
        }
        if (next >= 0) request(next, profile_, label_, options_, false);
        else if (left_ > 0) timer_.start(10);
        else if (!failed_ && status) status((configured_ || legacy()) ? QString{} : QStringLiteral("请先配置 AI，当前仅显示缓存。"));
        if (loaded && changed) changed();
    }
    void request(int row, QString source, QString label, QJsonObject options, bool manual) {
        manual_ = manual;
        active_ = row;
        QJsonObject payload{
            {"action", "polish"}, {"book", bridge_->bookTitle()},
            {"chapter", bridge_->chapterTitleForBlock(row)},
            {"excerpt", bridge_->model().blocks().at(row).text},
            {"messages", QJsonArray{QJsonObject{{"role", "user"}, {"content", ""}}}}
        };
        if (!options.isEmpty()) payload.insert("polishOptions", options);
        const auto &origin = bridge_->origin();
        QNetworkRequest req(origin.resolved(QUrl("/api/ai/chat")));
        req.setRawHeader("Origin", (origin.scheme() + "://" + origin.authority()).toUtf8());
        req.setHeader(QNetworkRequest::ContentTypeHeader, "application/json");
        req.setTransferTimeout(180000);
        reply_ = network_.post(req, QJsonDocument(payload).toJson(QJsonDocument::Compact));
        QObject::connect(reply_, &QNetworkReply::finished, &network_, [this, source, label] {
            auto *r = reply_;
            reply_ = nullptr;
            r->deleteLater();
            if (!bridge_ || bridge_->docGeneration() != generation_ || bridge_->bookId() != book_) return;
            AiSseParser parser;
            const auto body = r->readAll();
            const auto data = parser.feed(body);
            const auto tail = parser.flush();
            const QString draft = (data.deltaText + tail.deltaText).trimmed();
            const bool streamError = !data.errorText.isEmpty() || !tail.errorText.isEmpty();
            if (r->error() != QNetworkReply::NoError || !parser.isDone() || streamError || draft.isEmpty()) {
                failed_ = true;
                if (status) status(QStringLiteral("润色已暂停。") + failureReason(r, body, streamError, parser.isDone())
                                   + QStringLiteral("切回原文再开启可重试。"));
                timer_.start(10);
                return;
            }
            auto doc = history(active_);
            auto entries = doc.value("versions").toArray();
            const auto stamp = QDateTime::currentDateTime().toString("yyyy-MM-dd HH:mm:ss");
            entries.append(QJsonObject{{"source", source}, {"label", label + " · " + stamp}, {"text", draft}});
            doc.insert("versions", entries);
            auto selected = doc.value("selected").toObject();
            selected.insert(source, int(entries.size()) - 1);
            doc.insert("selected", selected);
            if (source == profile_) completed_.insert(active_);
            timer_.start(30);
            select(active_, doc, int(entries.size()) - 1);
        });
        if (status) status(QStringLiteral("正在润色第 %1 段…").arg(row + 1));
    }

    QNetworkAccessManager network_;
    QNetworkReply *reply_ = nullptr;
    QTimer timer_;
    TextBridge *bridge_ = nullptr;
    QHash<int, QString> drafts_;
    QString book_, cacheDir_, legacyDir_;
    QString profile_ = digest(QString{}), label_ = QStringLiteral("默认模型");
    QJsonObject options_;
    QTimer scan_;
    QSet<int> completed_;
    int total_ = 0, scanRow_ = 0;
    bool manual_ = false;
    int generation_ = -1, first_ = -1, last_ = -1, scope_ = 0;
    int begin_ = 0, end_ = 0, cursor_ = 0, left_ = 0, active_ = 0;
    bool configured_ = false, failed_ = false;
};
} // namespace readtrail
