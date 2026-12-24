#pragma once

#include "shelf_bridge.h"
#include "word_voice.h"
#include <QQuickItem>
#include "live_session.h"
#include "epub_image_store.h"
#include "web_button.h"
#include "text_position.h"
#include "text_block_model.h"
#include "reader_chrome.h"
#include "text_search.h"
#include "calendar_grid.h"
#include "session_list_model.h"
#include "toc_tree.h"

#include <QAbstractListModel>
#include <QByteArray>
#include <QClipboard>
#include <QColorDialog>
#include <QComboBox>
#include <QCoreApplication>
#include <QSignalBlocker>
#include <QDate>
#include <QDateTime>
#include <QDesktopServices>
#include <QDialog>
#include <QDialogButtonBox>
#include <QDir>
#include <QFile>
#include <QFileDialog>
#include <QFileInfo>
#include <QFont>
#include <QFontDatabase>
#include <QFrame>
#include <QGuiApplication>
#include <QHBoxLayout>
#include <QHash>
#include <QImage>
#include <QInputDialog>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QKeyEvent>
#include <QLabel>
#include <QLineEdit>
#include <QListWidget>
#include <QListView>
#include <QMessageBox>
#include <QNetworkAccessManager>
#include <QNetworkReply>
#include <QNetworkRequest>
#include <QObject>
#include <QPlainTextEdit>
#include <QPointer>
#include <QPushButton>
#include <QQmlContext>
#include <QQmlEngine>
#include <QQmlError>
#include <QQuickImageProvider>
#include <QQuickWidget>
#include <QRegularExpression>
#include <QScrollArea>
#include <QScrollBar>
#include <QSet>
#include <QSettings>
#include <QSize>
#include <QStackedWidget>
#include <QStandardPaths>
#include <QString>
#include <QStringList>
#include <QTextBrowser>
#include <QTextCursor>
#include <QTimeZone>
#include <QTimer>
#include <QTreeWidget>
#include <QMenu>

#include <QUrl>
#include <QUuid>
#include <QVBoxLayout>
#include <QVariantList>
#include <QVariantMap>
#include <QVector>
#include <QWidget>
#include <algorithm>
#include <cmath>
#include <functional>
#include <memory>
#include <optional>
#include <utility>

namespace readtrail {

inline QString installedReadingFont(QStringList candidates) {
    const auto families = QFontDatabase::families();
    for (const auto &name : candidates)
        if (families.contains(name)) return name;
    return candidates.first();
}

inline QString defaultReadingFont() {
    return installedReadingFont({"Noto Serif CJK SC", "Source Han Serif CN", "Source Han Serif SC", "SimSun", "Songti SC"});
}

inline QString resolveTextQmlPath() {
    const QString envPath = qEnvironmentVariable("READTRAIL_TEXT_QML").trimmed();
    if (!envPath.isEmpty() && QFileInfo::exists(envPath)) return envPath;
    const QString appLocal = QDir(QCoreApplication::applicationDirPath()).filePath(QStringLiteral("TextCanvas.qml"));
    if (QFileInfo::exists(appLocal)) return appLocal;
    const QString cwdPath = QDir::current().filePath(QStringLiteral("desktop/TextCanvas.qml"));
    if (QFileInfo::exists(cwdPath)) return cwdPath;
    return envPath.isEmpty() ? cwdPath : envPath;
}

class EpubImageProvider final : public QQuickImageProvider {
public:
    explicit EpubImageProvider(std::shared_ptr<EpubImageStore> store)
        : QQuickImageProvider(QQuickImageProvider::Image), store_(std::move(store)) {}

    QImage requestImage(const QString &id, QSize *size, const QSize &requestedSize) override {
        if (!store_) return {};
        const int slash = id.indexOf(QLatin1Char('/'));
        if (slash <= 0 || slash + 1 >= id.size()) return {};
        bool ok = false;
        const int gen = id.left(slash).toInt(&ok);
        if (!ok) return {};
        const QString key = QUrl::fromPercentEncoding(id.mid(slash + 1).toUtf8());
        return store_->get(gen, key, requestedSize, size);
    }

private:
    std::shared_ptr<EpubImageStore> store_;
};

class AiSseParser final {
public:
    struct Result {
        QString deltaText;
        QString errorText;
        bool done = false;
    };

    void reset() {
        byteBuffer_.clear();
        done_ = false;
    }

    Result feed(const QByteArray &chunk) {
        Result res;
        if (done_ || chunk.isEmpty()) return res;
        byteBuffer_.append(chunk);
        int nl = -1;
        while (!done_ && (nl = byteBuffer_.indexOf('\n')) >= 0) {
            QByteArray rawLine = byteBuffer_.left(nl);
            byteBuffer_.remove(0, nl + 1);
            if (rawLine.endsWith('\r')) rawLine.chop(1);
            processLine(rawLine, res);
        }
        res.done = done_;
        return res;
    }

    Result flush() {
        Result res;
        if (!done_ && !byteBuffer_.isEmpty()) {
            QByteArray rawLine = byteBuffer_;
            byteBuffer_.clear();
            if (rawLine.endsWith('\r')) rawLine.chop(1);
            processLine(rawLine, res);
        } else {
            byteBuffer_.clear();
        }
        res.done = done_;
        return res;
    }

    bool isDone() const { return done_; }

private:
    void processLine(const QByteArray &rawLine, Result &res) {
        if (!rawLine.startsWith("data:")) return;
        const QByteArray payloadBytes = rawLine.mid(5).trimmed();
        if (payloadBytes.isEmpty()) return;
        if (payloadBytes == "[DONE]") {
            done_ = true;
            return;
        }
        QJsonParseError err{};
        const QJsonDocument doc = QJsonDocument::fromJson(payloadBytes, &err);
        if (err.error != QJsonParseError::NoError || !doc.isObject()) return;
        const QJsonObject obj = doc.object();
        if (obj.contains(QStringLiteral("error"))) {
            const QJsonValue errVal = obj.value(QStringLiteral("error"));
            if (errVal.isString() && !errVal.toString().isEmpty()) {
                res.errorText = errVal.toString();
            } else if (errVal.isObject()) {
                const QString msg = errVal.toObject().value(QStringLiteral("message")).toString();
                if (!msg.isEmpty()) res.errorText = msg;
                else res.errorText = QStringLiteral("AI 返回了错误帧。");
            }
            return;
        }
        const QJsonArray choices = obj.value(QStringLiteral("choices")).toArray();
        if (choices.isEmpty()) return;
        const QJsonObject first = choices.at(0).toObject();
        const QJsonObject delta = first.value(QStringLiteral("delta")).toObject();
        if (delta.contains(QStringLiteral("content"))) {
            const QString content = delta.value(QStringLiteral("content")).toString();
            if (!content.isEmpty()) res.deltaText += content;
            return;
        }
        const QJsonObject message = first.value(QStringLiteral("message")).toObject();
        if (message.contains(QStringLiteral("content"))) {
            const QString content = message.value(QStringLiteral("content")).toString();
            if (!content.isEmpty()) res.deltaText += content;
        }
    }

    QByteArray byteBuffer_;
    bool done_ = false;
};

class AiChatInputEdit final : public QPlainTextEdit {
public:
    explicit AiChatInputEdit(QWidget *parent = nullptr) : QPlainTextEdit(parent) {}

    std::function<void()> onSubmit;

protected:
    void keyPressEvent(QKeyEvent *event) override {
        if ((event->key() == Qt::Key_Return || event->key() == Qt::Key_Enter) &&
            !(event->modifiers() & Qt::ShiftModifier)) {
            event->accept();
            if (onSubmit) onSubmit();
            return;
        }
        QPlainTextEdit::keyPressEvent(event);
    }
};

class TextBridge final : public QObject {
    Q_OBJECT

    // Theme palette
    Q_PROPERTY(QColor bg READ bg NOTIFY themeChanged)
    Q_PROPERTY(QColor paper READ paper NOTIFY themeChanged)
    Q_PROPERTY(QColor surface READ surface NOTIFY themeChanged)
    Q_PROPERTY(QColor surface2 READ surface2 NOTIFY themeChanged)
    Q_PROPERTY(QColor line READ line NOTIFY themeChanged)
    Q_PROPERTY(QColor lineStrong READ lineStrong NOTIFY themeChanged)
    Q_PROPERTY(QColor ink READ ink NOTIFY themeChanged)
    Q_PROPERTY(QColor ink2 READ ink2 NOTIFY themeChanged)
    Q_PROPERTY(QColor ink3 READ ink3 NOTIFY themeChanged)
    Q_PROPERTY(QColor accent READ accent NOTIFY themeChanged)
    Q_PROPERTY(QColor accentInk READ accentInk NOTIFY themeChanged)
    Q_PROPERTY(QColor onAccent READ onAccent NOTIFY themeChanged)
    Q_PROPERTY(bool isDark READ isDark NOTIFY themeChanged)
    Q_PROPERTY(QString themeMode READ themeMode NOTIFY themeModeChanged)

    // Reading settings
    Q_PROPERTY(int fontSize READ fontSize NOTIFY settingsChanged)
    Q_PROPERTY(double lineHeight READ lineHeight NOTIFY settingsChanged)
    Q_PROPERTY(QString readingFont READ readingFont NOTIFY settingsChanged)
    Q_PROPERTY(int readingWidth READ readingWidth NOTIFY settingsChanged)
    Q_PROPERTY(QString underlineColor READ underlineColor NOTIFY settingsChanged)

    // Document & navigation state
    Q_PROPERTY(int polishMode READ polishMode NOTIFY polishModeChanged)
    Q_PROPERTY(int polishRevision READ polishRevision NOTIFY polishRevisionChanged)
    Q_PROPERTY(QObject *blockModel READ blockModel CONSTANT)
    Q_PROPERTY(QString bookId READ bookId NOTIFY documentChanged)
    Q_PROPERTY(QString bookTitle READ bookTitle NOTIFY documentChanged)
    Q_PROPERTY(int blockCount READ blockCount NOTIFY documentChanged)
    Q_PROPERTY(int currentBlock READ currentBlock NOTIFY positionChanged)
    Q_PROPERTY(QString progressText READ progressText NOTIFY positionChanged)
    Q_PROPERTY(bool canGoBack READ canGoBack NOTIFY navigationChanged)
    Q_PROPERTY(bool canPrevChapter READ canPrevChapter NOTIFY navigationChanged)
    Q_PROPERTY(bool canNextChapter READ canNextChapter NOTIFY navigationChanged)
    Q_PROPERTY(bool loading READ loading NOTIFY statusChanged)
    Q_PROPERTY(QString statusText READ statusText NOTIFY statusChanged)
    Q_PROPERTY(int docGeneration READ docGeneration NOTIFY documentChanged)

public:
    static constexpr qint64 kMinSessionMs = 10LL * 60LL * 1000LL;
    static constexpr int kIdleLimitMs = 2 * 60 * 1000;
    static constexpr int kSyncDebounceMs = 550;

    explicit TextBridge(QUrl origin, std::shared_ptr<EpubImageStore> imageStore, QObject *parent = nullptr)
        : QObject(parent),
          origin_(std::move(origin)),
          imageStore_(std::move(imageStore)),
          model_(this) {
        theme_ = themePalette(false);
        network_.setTransferTimeout(20000);
        loadSettings();
        model_.setStyleParams(theme_, underlineColor_, lineHeight_);

        saveTimer_.setSingleShot(true);
        saveTimer_.setInterval(kSyncDebounceMs);
        connect(&saveTimer_, &QTimer::timeout, this, [this] { flushRecordSync(nullptr); });

        idleTimer_.setSingleShot(true);
        idleTimer_.setInterval(kIdleLimitMs);
        connect(&idleTimer_, &QTimer::timeout, this, [this] {
            if (!liveStartIso_.isEmpty()) {
                endLiveSession(lastActivityMs_ > 0 ? lastActivityMs_ : QDateTime::currentMSecsSinceEpoch());
                flushRecordSync(nullptr);
            }
        });

        leaveTimer_.setSingleShot(true);
        leaveTimer_.setInterval(2500);
        connect(&leaveTimer_, &QTimer::timeout, this, [this] { finishLeave(); });
    }

    // Theme getters
    QColor bg() const { return theme_.bg; }
    QColor paper() const { return theme_.paper; }
    QColor surface() const { return theme_.surface; }
    QColor surface2() const { return theme_.surface2; }
    QColor line() const { return theme_.line; }
    QColor lineStrong() const { return theme_.lineStrong; }
    QColor ink() const { return theme_.ink; }
    QColor ink2() const { return theme_.ink2; }
    QColor ink3() const { return theme_.ink3; }
    QColor accent() const { return theme_.accent; }
    QColor accentInk() const { return theme_.accentInk; }
    QColor onAccent() const { return theme_.onAccent; }
    bool isDark() const { return theme_.isDark; }
    QString themeMode() const { return themeMode_; }
    const ThemePalette &theme() const { return theme_; }

    // Reading settings getters
    int fontSize() const { return fontSize_; }
    double lineHeight() const { return lineHeight_; }
    QString readingFont() const { return readingFont_; }
    int readingWidth() const { return readingWidth_; }
    QString underlineColor() const { return underlineColor_; }

    int polishMode() const { return polishMode_; }
    int polishRevision() const { return polishRevision_; }
    void setPolishMode(int mode) {
        if (mode == polishMode_) return;
        polishMode_ = mode;
        emit polishModeChanged();
    }
    void refreshPolish() {
        ++polishRevision_;
        emit polishRevisionChanged();
    }
    std::function<QString(int)> draftForBlock;
    Q_INVOKABLE QString polishedText(int block) const {
        return polishMode_ && draftForBlock ? draftForBlock(block) : QString{};
    }
    Q_INVOKABLE void polishAction(int row, const QString &action) {
        if (polishMode_ && row >= 0 && row < blockCount())
            emit polishActionRequested(row, action);
    }
    Q_INVOKABLE void polishViewport(int first, int last) {
        if (polishMode_ && first >= 0 && first <= last && last < blockCount())
            emit polishRangeChanged(first, last);
    }

    // Document getters
    QObject *blockModel() { return &model_; }
    TextBlockModel &model() { return model_; }
    const TextBlockModel &model() const { return model_; }
    QString bookId() const { return bookId_; }
    QString bookTitle() const { return bookTitle_; }
    int blockCount() const { return model_.rowCount(); }
    int currentBlock() const { return currentBlock_; }
    int currentChapter() const { return currentChapter_; }
    QString progressText() const { return progressText_; }
    bool canGoBack() const { return !returnStack_.isEmpty(); }
    bool canPrevChapter() const { return !chapterBlocks_.isEmpty() && currentChapter_ > 0; }
    bool canNextChapter() const {
        return !chapterBlocks_.isEmpty() && currentChapter_ >= 0 && currentChapter_ + 1 < int(chapterBlocks_.size());
    }
    bool loading() const { return loading_; }
    QString statusText() const { return statusText_; }
    int docGeneration() const { return docGeneration_; }

    const QVector<TocEntry> &tocEntries() const { return tocEntries_; }
    const QVector<SearchHit> &searchHits() const { return searchHits_; }
    const QJsonObject &record() const { return record_; }
    QString liveStartIso() const { return liveStartIso_; }
    const QUrl &origin() const { return origin_; }

    QString chapterTitleForBlock(int blockIndex) const {
        if (blockIndex < 0 || blockIndex >= int(model_.blocks().size())) return {};
        if (!chapterTitles_.isEmpty()) {
            const int ch = model_.blocks().at(blockIndex).chapter;
            if (ch >= 0 && ch < int(chapterTitles_.size())) {
                return chapterTitles_.at(ch).trimmed();
            }
        }
        // Markdown headings are collected in block order. EPUB navigation can
        // jump backwards, so keep its original first-boundary semantics.
        if (model_.isMarkdown() && !model_.isEpub()) {
            const int i = indexAtOrBefore(tocEntries_, blockIndex, &TocEntry::block);
            return i < 0 ? QString{} : tocEntries_.at(i).title;
        }
        if (!tocEntries_.isEmpty()) {
            QString latest;
            for (const auto &entry : tocEntries_) {
                if (entry.block <= blockIndex) latest = entry.title.trimmed();
                else break;
            }
            return latest;
        }
        return {};
    }

    void syncNow() {
        saveTimer_.stop();
        flushRecordSync(nullptr);
    }

    void setTheme(const ThemePalette &palette, const QString &mode) {
        theme_ = palette;
        if (themeMode_ != mode) {
            themeMode_ = mode;
            emit themeModeChanged(themeMode_);
        }
        model_.setStyleParams(theme_, underlineColor_, lineHeight_);
        emit themeChanged();
    }

    Q_INVOKABLE void setThemeMode(const QString &mode) {
        const QString normalized = (mode == QStringLiteral("light") || mode == QStringLiteral("dark"))
                                       ? mode
                                       : QString{};
        if (normalized == themeMode_) return;
        themeMode_ = normalized;
        emit themeModeChanged(themeMode_);
    }

    Q_INVOKABLE int boundedFontSize(int px) const {
        return std::clamp(px, 12, 44);
    }

    Q_INVOKABLE void setFontSize(int px) {
        const int clamped = boundedFontSize(px);
        if (clamped == fontSize_) return;
        fontSize_ = clamped;
        saveSettings();
        emit settingsChanged();
    }

    Q_INVOKABLE void adjustFontSize(int delta) {
        setFontSize(fontSize_ + delta);
    }

    Q_INVOKABLE void resetFontSize() {
        setFontSize(20);
    }

    Q_INVOKABLE void setLineHeight(double value) {
        const double clamped = std::clamp(value, 1.3, 2.8);
        if (std::abs(clamped - lineHeight_) < 0.005) return;
        lineHeight_ = clamped;
        saveSettings();
        model_.setStyleParams(theme_, underlineColor_, lineHeight_);
        emit settingsChanged();
    }

    Q_INVOKABLE void setReadingFont(const QString &fontFamily) {
        const QString trimmed = fontFamily.trimmed();
        if (trimmed.isEmpty() || trimmed == readingFont_) return;
        readingFont_ = trimmed;
        saveSettings();
        emit settingsChanged();
    }

    Q_INVOKABLE void setReadingWidth(int widthPx) {
        const int clamped = std::clamp(widthPx, 520, 1400);
        if (clamped == readingWidth_) return;
        readingWidth_ = clamped;
        saveSettings();
        emit settingsChanged();
    }

    Q_INVOKABLE void setUnderlineColor(const QString &hex) {
        if (hex.isEmpty() || hex == underlineColor_) return;
        underlineColor_ = hex;
        saveSettings();
        model_.setStyleParams(theme_, underlineColor_, lineHeight_);
        emit settingsChanged();
    }

    void openBook(const QString &id, const QString &title) {
        cancelActiveDownload();
        ++openToken_;
        const int token = openToken_;

        bookId_ = id;
        bookTitle_ = title;
        resetDocumentState();
        setLoadingState(true, QStringLiteral("正在加载文档…"));

        fetchRecordOnOpen(token);

        const QString encoded = QString::fromLatin1(QUrl::toPercentEncoding(id));
        QNetworkRequest req(origin_.resolved(QUrl(QStringLiteral("/api/books/") + encoded)));
        auto *reply = network_.get(req);
        activeDownload_ = reply;
        connect(reply, &QNetworkReply::finished, this, [this, reply, token] {
            if (activeDownload_ == reply) activeDownload_ = nullptr;
            const auto err = reply->error();
            const QByteArray payload = reply->readAll();
            reply->deleteLater();
            if (token != openToken_) return;
            if (err != QNetworkReply::NoError) {
                setLoadingState(false, QStringLiteral("文档加载失败"));
                return;
            }
            const QJsonDocument doc = QJsonDocument::fromJson(payload);
            if (!doc.isObject()) {
                setLoadingState(false, QStringLiteral("文档内容格式无效"));
                return;
            }
            loadBookObject(doc.object());
        });
    }

    void openBookJson(const QJsonObject &bookObj, const QJsonObject &recordObj = {}) {
        cancelActiveDownload();
        ++openToken_;
        bookId_ = bookObj.value(QStringLiteral("id")).toString();
        const QString name = bookObj.value(QStringLiteral("name")).toString();
        if (!name.isEmpty()) bookTitle_ = displayBookName(name);
        resetDocumentState();
        if (!recordObj.isEmpty()) {
            liveSessionCursor_.reset();
            record_ = normalizeRecordJson(recordObj);
        }
        recordReady_ = true;
        loadBookObject(bookObj);
    }

    Q_INVOKABLE void reportVisibleBlock(int blockIndex) {
        if (!documentReady_ || restoringNow_ || model_.rowCount() <= 0) return;
        const int clamped = std::clamp(blockIndex, 0, model_.rowCount() - 1);
        if (clamped == currentBlock_ && userMoved_) return;

        const bool firstMove = (clamped != currentBlock_);
        currentBlock_ = clamped;
        updateChapterFromBlock(clamped);
        updateProgressText();
        emit positionChanged();
        emit navigationChanged();

        if (!firstMove || bookId_.isEmpty()) return;

        const qint64 nowMs = QDateTime::currentMSecsSinceEpoch();
        const QString nowIso = isoNow(nowMs);
        userMoved_ = true;

        QJsonObject pos = makePositionObject(clamped, model_.blocks().at(clamped).offset);
        record_.insert(QStringLiteral("position"), pos);
        record_.insert(QStringLiteral("positionAt"), nowIso);
        recordReadingActivity(nowMs, nowIso, pos);
        dirtyRecord_ = true;
        movedForLast_ = true;
        saveTimer_.start();
    }

    Q_INVOKABLE void pushReturn() {
        if (!documentReady_) return;
        if (!returnStack_.isEmpty() && returnStack_.last() == currentBlock_) return;
        returnStack_.append(currentBlock_);
        if (returnStack_.size() > 64) returnStack_.removeFirst();
        emit navigationChanged();
    }

    Q_INVOKABLE void goBack() {
        if (returnStack_.isEmpty()) return;
        const int target = returnStack_.takeLast();
        emit navigationChanged();
        jumpToBlock(target, false);
    }

    Q_INVOKABLE void jumpToBlock(int blockIndex, bool recordReturn = true) {
        if (model_.rowCount() <= 0) return;
        const int clamped = std::clamp(blockIndex, 0, model_.rowCount() - 1);
        if (recordReturn && clamped != currentBlock_) pushReturn();
        currentBlock_ = clamped;
        updateChapterFromBlock(clamped);
        updateProgressText();
        emit positionChanged();
        emit navigationChanged();
        emit scrollToBlockRequested(clamped);

        if (documentReady_ && !bookId_.isEmpty() && !restoringNow_) {
            const qint64 nowMs = QDateTime::currentMSecsSinceEpoch();
            const QString nowIso = isoNow(nowMs);
            userMoved_ = true;
            const QJsonObject pos = makePositionObject(clamped, model_.blocks().at(clamped).offset);
            record_.insert(QStringLiteral("position"), pos);
            record_.insert(QStringLiteral("positionAt"), nowIso);
            recordReadingActivity(nowMs, nowIso, pos);
            dirtyRecord_ = true;
            movedForLast_ = true;
            saveTimer_.start();
        }
    }

    Q_INVOKABLE void jumpToChapter(int chapter, const QString &anchor = {}) {
        if (chapter < 0 || chapter >= int(chapterBlocks_.size())) return;
        int targetBlock = chapterBlocks_.at(chapter);
        if (!anchor.isEmpty()) {
            const QString key = QString::number(chapter) + QLatin1Char(':') + anchor;
            if (anchorBlocks_.contains(key)) targetBlock = anchorBlocks_.value(key);
        }
        jumpToBlock(targetBlock, true);
    }

    Q_INVOKABLE void prevChapter() {
        if (canPrevChapter()) jumpToChapter(currentChapter_ - 1);
    }

    Q_INVOKABLE void nextChapter() {
        if (canNextChapter()) jumpToChapter(currentChapter_ + 1);
    }

    Q_INVOKABLE void activateLink(const QString &href, int sourceBlock = -1) {
        if (href.startsWith(QStringLiteral("vocab://"))) {
            const QString id = QUrl::fromPercentEncoding(href.mid(8).toUtf8());
            if (!id.isEmpty()) emit vocabLinkRequested(id);
            return;
        }
        if (!href.startsWith(QStringLiteral("epub://ch/"))) return;
        const QString rest = href.mid(10);
        const int slash = rest.indexOf(QLatin1Char('/'));
        const int chapter = (slash >= 0 ? rest.left(slash) : rest).toInt();
        const QString anchor = slash >= 0 ? QUrl::fromPercentEncoding(rest.mid(slash + 1).toUtf8()) : QString{};

        // Check if clicked (or current) block has a footnote text for this target
        const int lookupBlk = (sourceBlock >= 0 && sourceBlock < int(model_.blocks().size())) ? sourceBlock : currentBlock_;
        if (lookupBlk >= 0 && lookupBlk < int(model_.blocks().size())) {
            for (const auto &sp : model_.blocks().at(lookupBlk).spans) {
                if (sp.tag == QStringLiteral("a") && sp.target.chapter == chapter &&
                    sp.target.anchor == anchor && !sp.note.isEmpty()) {
                    emit epubNoteRequested(sp.note, chapter, anchor);
                    return;
                }
            }
        }
        jumpToChapter(chapter, anchor);
    }

    Q_INVOKABLE void copyText(const QString &text) {
        if (text.isEmpty()) return;
        if (auto *cb = QGuiApplication::clipboard()) cb->setText(text);
    }

    Q_INVOKABLE bool hasUnderlineInSelection(int blockIndex, int selStart, int selEnd) const {
        return hasUnderlineInRange(blockIndex, selStart, blockIndex, selEnd);
    }

    Q_INVOKABLE bool hasUnderlineInRange(int startBlock, int startSel, int endBlock, int endSel) const {
        const auto &blocks = model_.blocks();
        if (blocks.empty()) return false;
        int sb = std::clamp(startBlock, 0, int(blocks.size()) - 1);
        int eb = std::clamp(endBlock, 0, int(blocks.size()) - 1);
        int ss = startSel, es = endSel;
        if (eb < sb || (eb == sb && es < ss)) {
            std::swap(sb, eb);
            std::swap(ss, es);
        }
        if (sb == eb && ss >= es) return false;
        const int docStart = blocks.at(sb).offset + model_.displayToLocalOffset(sb, ss);
        const int docEnd = blocks.at(eb).offset + model_.displayToLocalOffset(eb, es);
        for (const auto &val : record_.value(QStringLiteral("notes")).toArray()) {
            const QJsonObject n = val.toObject();
            if (!n.value(QStringLiteral("underline")).toBool()) continue;
            const QJsonObject ex = n.value(QStringLiteral("excerpt")).toObject();
            if (ex.isEmpty()) continue;
            const QJsonObject st = ex.value(QStringLiteral("start")).toObject();
            const QJsonObject en = ex.value(QStringLiteral("end")).toObject();
            if (precedes(st, eb, docEnd) && precedes(sb, docStart, en)) return true;
        }
        return false;
    }

    Q_INVOKABLE void addUnderline(int blockIndex, int selStart, int selEnd, const QString &selectedText) {
        addNoteRangeInternal(blockIndex, selStart, blockIndex, selEnd, selectedText, QString{}, true);
    }

    Q_INVOKABLE void addUnderlineRange(int startBlock, int startSel, int endBlock, int endSel, const QString &selectedText) {
        addNoteRangeInternal(startBlock, startSel, endBlock, endSel, selectedText, QString{}, true);
    }

    Q_INVOKABLE void removeUnderlineInSelection(int blockIndex, int selStart, int selEnd) {
        removeUnderlineInRange(blockIndex, selStart, blockIndex, selEnd);
    }

    Q_INVOKABLE void removeUnderlineInRange(int startBlock, int startSel, int endBlock, int endSel) {
        const auto &blocks = model_.blocks();
        if (blocks.empty()) return;
        int sb = std::clamp(startBlock, 0, int(blocks.size()) - 1);
        int eb = std::clamp(endBlock, 0, int(blocks.size()) - 1);
        int ss = startSel, es = endSel;
        if (eb < sb || (eb == sb && es < ss)) {
            std::swap(sb, eb);
            std::swap(ss, es);
        }
        if (sb == eb && ss >= es) return;
        const int docStart = blocks.at(sb).offset + model_.displayToLocalOffset(sb, ss);
        const int docEnd = blocks.at(eb).offset + model_.displayToLocalOffset(eb, es);

        QSet<QString> toRemove;
        for (const auto &val : record_.value(QStringLiteral("notes")).toArray()) {
            const QJsonObject n = val.toObject();
            if (!n.value(QStringLiteral("underline")).toBool()) continue;
            const QJsonObject ex = n.value(QStringLiteral("excerpt")).toObject();
            if (ex.isEmpty()) continue;
            const QJsonObject st = ex.value(QStringLiteral("start")).toObject();
            const QJsonObject en = ex.value(QStringLiteral("end")).toObject();
            if (precedes(st, eb, docEnd) && precedes(sb, docStart, en)) {
                toRemove.insert(n.value(QStringLiteral("id")).toString());
            }
        }
        if (toRemove.isEmpty()) return;
        removeNoteIds(toRemove);
    }

    Q_INVOKABLE void requestAddNote(int blockIndex, int selStart, int selEnd, const QString &selectedText) {
        emit noteEditorRequested(blockIndex, selStart, selEnd, selectedText);
    }

    Q_INVOKABLE void requestAddNoteRange(int startBlock, int startSel, int endBlock, int endSel, const QString &selectedText) {
        emit noteEditorRangeRequested(startBlock, startSel, endBlock, endSel, selectedText);
    }

    Q_INVOKABLE void requestAddVocab(int blockIndex, int selStart, int selEnd, const QString &selectedText) {
        emit vocabEditorRequested(blockIndex, selStart, selEnd, selectedText);
    }

    Q_INVOKABLE QString vocabPreview(const QString &id) const {
        return vocabPreviewProvider ? vocabPreviewProvider(id) : QString{};
    }

    Q_INVOKABLE QVariantMap vocabInfo(const QString &id) const {
        return vocabInfoProvider ? vocabInfoProvider(id) : QVariantMap{};
    }

    void updateVocabMarks(const QHash<int, QVector<VocabRange>> &marks) {
        model_.updateVocabMarks(marks);
    }

    std::function<QString(const QString &)> vocabPreviewProvider;
    std::function<QVariantMap(const QString &)> vocabInfoProvider;

    Q_INVOKABLE QString blockPlainText(int blockIndex) const {
        if (blockIndex < 0 || blockIndex >= int(model_.blocks().size())) return {};
        return model_.blocks().at(blockIndex).text;
    }

    int blockDocOffset(int blockIndex) const {
        if (blockIndex < 0 || blockIndex >= int(model_.blocks().size())) return 0;
        return model_.blocks().at(blockIndex).offset;
    }

    int blockChapterIndex(int blockIndex) const {
        if (blockIndex < 0 || blockIndex >= int(model_.blocks().size())) return -1;
        return model_.blocks().at(blockIndex).chapter;
    }

    std::pair<int, int> mapSelectionToBlockRange(int blockIndex, int selStart, int selEnd) const {
        const int s = std::min(selStart, selEnd);
        const int e = std::max(selStart, selEnd);
        return {model_.displayToLocalOffset(blockIndex, s), model_.displayToLocalOffset(blockIndex, e)};
    }

    Q_INVOKABLE void startAiAction(const QString &action, int blockIndex, int selStart, int selEnd, const QString &selectedText) {
        emit aiActionRequested(action, blockIndex, selStart, selEnd, selectedText);
    }

    QString addNote(int blockIndex, int selStart, int selEnd, const QString &selectedText, const QString &noteText) {
        return addNoteRangeInternal(blockIndex, selStart, blockIndex, selEnd, selectedText, noteText, false);
    }

    QString addNoteRange(int startBlock, int startSel, int endBlock, int endSel, const QString &selectedText, const QString &noteText) {
        return addNoteRangeInternal(startBlock, startSel, endBlock, endSel, selectedText, noteText, false);
    }

    void editNote(const QString &noteId, const QString &newText) {
        if (noteId.isEmpty()) return;
        const QString nowIso = isoNow();
        QJsonArray notes = record_.value(QStringLiteral("notes")).toArray();
        bool changed = false;
        for (int i = 0; i < notes.size(); ++i) {
            QJsonObject n = notes.at(i).toObject();
            if (n.value(QStringLiteral("id")).toString() == noteId) {
                n.insert(QStringLiteral("text"), newText);
                n.insert(QStringLiteral("updated"), nowIso);
                notes.replace(i, n);
                changed = true;
                break;
            }
        }
        if (!changed) return;
        record_.insert(QStringLiteral("notes"), notes);
        rebuildMarks();
        dirtyRecord_ = true;
        saveTimer_.start();
        emit notesChanged();
    }

    void deleteNote(const QString &noteId) {
        if (noteId.isEmpty()) return;
        removeNoteIds(QSet<QString>{noteId});
    }

    void search(const QString &query) {
        searchHits_.clear();
        model_.setSearchHit(-1, 0, 0);
        searchTextBlocks(model_.blocks(), query, searchHits_);
        emit searchResultsChanged();
    }

    void jumpToSearchHit(int hitIndex) {
        if (hitIndex < 0 || hitIndex >= int(searchHits_.size())) return;
        const SearchHit &hit = searchHits_.at(hitIndex);
        model_.setSearchHit(hit.block, hit.start, hit.length);
        jumpToBlock(hit.block, true);
    }

    void clearSearchHit() {
        model_.setSearchHit(-1, 0, 0);
    }

    void fetchCalendarLibrary() {
        if (origin_.isEmpty() || calendarPending_) return;
        calendarPending_ = true;
        auto *reply = network_.get(QNetworkRequest(origin_.resolved(QUrl(QStringLiteral("/api/calendar")))));
        connect(reply, &QNetworkReply::finished, this, [this, reply] {
            calendarPending_ = false;
            reply->deleteLater();
            const auto books = QJsonDocument::fromJson(reply->readAll()).object().value(QStringLiteral("books"));
            if (reply->error() != QNetworkReply::NoError || !books.isArray()) {
                emit calendarWarning(reply->error() == QNetworkReply::ContentNotFoundError
                    ? QStringLiteral("请重启 Reader 服务以加载全书库日历。")
                    : QStringLiteral("书库阅读记录未能更新，请稍后重新打开日历。"));
                return;
            }
            calendarLibrary_.clear();
            for (const auto &value : books.toArray()) {
                const auto book = value.toObject();
                const auto id = book.value(QStringLiteral("id")).toString();
                if (id.isEmpty()) continue;
                const auto title = displayBookName(book.value(QStringLiteral("name")).toString());
                calendarLibrary_.insert(id, CalendarBook::parse(title, book.value(QStringLiteral("sessions")).toArray()));
            }
            emit calendarWarning(QString{});
            emit historyChanged();
        });
    }

    QVector<CalendarDay> buildCalendarMonth(int year, int month) const {
        const auto now = QDateTime::currentMSecsSinceEpoch();
        const auto current = CalendarBook::parse(bookTitle_, record_.value(QStringLiteral("sessions")).toArray(),
            liveStartIso_, now - liveStartMs_ >= kMinSessionMs ? now : 0);
        return calendarMonth(QDate(year, month, 1), now, calendarLibrary_, bookId_, current);
    }

    QString buildExportMarkdown() const {
        const int count = model_.rowCount();
        const int blk = std::clamp(currentBlock_, 0, std::max(0, count - 1));
        const int pct = count > 0 ? std::min(100, int(std::lround((blk + 1) * 100.0 / count))) : 0;
        auto posLabel = [](const QJsonObject &pos) {
            return QStringLiteral("第 %1 段 · 原文偏移 %2")
                .arg(pos.value(QStringLiteral("block")).toInt(0) + 1)
                .arg(pos.value(QStringLiteral("offset")).toInt(0));
        };

        QStringList lines;
        lines << QStringLiteral("# 阅读记录") << QString{}
              << QStringLiteral("文档：") + bookTitle_
              << QStringLiteral("文档 ID：") + bookId_
              << QStringLiteral("当前位置：第 %1 段（约 %2%）").arg(blk + 1).arg(pct)
              << QString{} << QStringLiteral("## 阅读会话") << QString{};

        const qint64 nowMs = QDateTime::currentMSecsSinceEpoch();
        for (const auto &val : record_.value(QStringLiteral("sessions")).toArray()) {
            const QJsonObject s = val.toObject();
            const QString start = s.value(QStringLiteral("start")).toString();
            const QString end = s.value(QStringLiteral("end")).toString();
            if (start == liveStartIso_ && (nowMs - liveStartMs_) < kMinSessionMs) continue;
            const QString endLabel = !end.isEmpty()
                ? end
                : (start == liveStartIso_ ? QStringLiteral("进行中") : QStringLiteral("结束时间缺失"));
            lines << QStringLiteral("- %1 → %2 · %3 → %4")
                         .arg(start, endLabel,
                              posLabel(s.value(QStringLiteral("from")).toObject()),
                              posLabel(s.value(QStringLiteral("to")).toObject()));
        }

        lines << QString{} << QStringLiteral("## 笔记与画线") << QString{};
        for (const auto &val : record_.value(QStringLiteral("notes")).toArray()) {
            const QJsonObject n = val.toObject();
            const bool isUnderline = n.value(QStringLiteral("underline")).toBool();
            const QString prefix = isUnderline ? QStringLiteral("画线 · ") : QString{};
            lines << QStringLiteral("### %1%2").arg(prefix, posLabel(n.value(QStringLiteral("at")).toObject()))
                  << QString{};
            if (n.value(QStringLiteral("excerpt")).isObject()) {
                const QJsonObject ex = n.value(QStringLiteral("excerpt")).toObject();
                lines << QStringLiteral("原文结束位置：") + posLabel(ex.value(QStringLiteral("end")).toObject())
                      << QString{};
                for (const QString &l : ex.value(QStringLiteral("text")).toString().split(QLatin1Char('\n'))) {
                    lines << QStringLiteral("> ") + l;
                }
                lines << QString{};
            }
            const QString text = n.value(QStringLiteral("text")).toString();
            if (!text.isEmpty()) lines << text << QString{};
        }
        return lines.join(QLatin1Char('\n'));
    }

    void leave(std::function<void()> done) {
        cancelActiveDownload();
        saveTimer_.stop();
        idleTimer_.stop();

        if (!bookId_.isEmpty()) {
            if (!liveStartIso_.isEmpty()) {
                endLiveSession(QDateTime::currentMSecsSinceEpoch());
            }
            if (dirtyRecord_ && !origin_.isEmpty()) {
                leaveCallback_ = std::move(done);
                leaveTimer_.start();
                flushRecordSync([this] { finishLeave(); });
                return;
            }
        }
        if (done) done();
    }

    static QString displayBookName(const QString &raw) {
        QString name = raw;
        const int slash = name.lastIndexOf(QLatin1Char('/'));
        if (slash >= 0) name = name.mid(slash + 1);
        static const QRegularExpression extRe(QStringLiteral("\\.(epub|md|markdown|txt)$"),
                                              QRegularExpression::CaseInsensitiveOption);
        name.remove(extRe);
        return name.isEmpty() ? raw : name;
    }

signals:
    void polishModeChanged();
    void polishRevisionChanged();
    void polishActionRequested(int row, const QString &action);
    void polishRangeChanged(int first, int last);
    void themeChanged();
    void themeModeChanged(const QString &mode);
    void settingsChanged();
    void documentChanged();
    void positionChanged();
    void navigationChanged();
    void statusChanged();
    void tocChanged();
    void notesChanged();
    void searchResultsChanged();
    void historyChanged();
    void calendarWarning(const QString &message);
    void scrollToBlockRequested(int blockIndex);
    void documentReset();
    void noteEditorRequested(int blockIndex, int selStart, int selEnd, const QString &selectedText);
    void noteEditorRangeRequested(int startBlock, int startSel, int endBlock, int endSel, const QString &selectedText);
    void vocabEditorRequested(int blockIndex, int selStart, int selEnd, const QString &selectedText);
    void vocabLinkRequested(const QString &vocabId);
    void aiActionRequested(const QString &action, int blockIndex, int selStart, int selEnd, const QString &selectedText);
    void epubNoteRequested(const QString &noteText, int targetChapter, const QString &targetAnchor);

private:
    static QString isoNow(qint64 ms = -1) {
        const QDateTime dt = (ms >= 0) ? QDateTime::fromMSecsSinceEpoch(ms, QTimeZone::utc())
                                       : QDateTime::currentDateTimeUtc();
        return dt.toString(Qt::ISODateWithMs);
    }

    static QJsonObject emptyRecord() {
        return QJsonObject{
            {QStringLiteral("position"), QJsonObject{{QStringLiteral("block"), 0}, {QStringLiteral("offset"), 0}}},
            {QStringLiteral("positionAt"), QStringLiteral("1970-01-01T00:00:00.000Z")},
            {QStringLiteral("sessions"), QJsonArray{}},
            {QStringLiteral("notes"), QJsonArray{}},
            {QStringLiteral("deleted"), QJsonArray{}},
        };
    }

    static QJsonObject normalizeRecordJson(const QJsonObject &input) {
        QJsonObject out = emptyRecord();
        if (input.value(QStringLiteral("position")).isObject()) {
            out.insert(QStringLiteral("position"), input.value(QStringLiteral("position")).toObject());
        }
        if (input.value(QStringLiteral("positionAt")).isString()) {
            out.insert(QStringLiteral("positionAt"), input.value(QStringLiteral("positionAt")).toString());
        }
        if (input.value(QStringLiteral("sessions")).isArray()) {
            out.insert(QStringLiteral("sessions"), input.value(QStringLiteral("sessions")).toArray());
        }
        if (input.value(QStringLiteral("notes")).isArray()) {
            out.insert(QStringLiteral("notes"), input.value(QStringLiteral("notes")).toArray());
        }
        if (input.value(QStringLiteral("deleted")).isArray()) {
            out.insert(QStringLiteral("deleted"), input.value(QStringLiteral("deleted")).toArray());
        }
        return out;
    }

    static bool precedes(const QJsonObject &left, int rightBlock, int rightOffset) {
        const int lb = left.value(QStringLiteral("block")).toInt(0);
        const int lo = left.value(QStringLiteral("offset")).toInt(0);
        return lb < rightBlock || (lb == rightBlock && lo < rightOffset);
    }

    static bool precedes(int leftBlock, int leftOffset, const QJsonObject &right) {
        const int rb = right.value(QStringLiteral("block")).toInt(0);
        const int ro = right.value(QStringLiteral("offset")).toInt(0);
        return leftBlock < rb || (leftBlock == rb && leftOffset < ro);
    }

    void loadSettings() {
        QSettings s(QStringLiteral("readtrail"), QStringLiteral("desktop"));
        fontSize_ = boundedFontSize(s.value(QStringLiteral("textFontSize"), 20).toInt());
        lineHeight_ = std::clamp(s.value(QStringLiteral("textLineHeight"), 1.85).toDouble(), 1.3, 2.8);
        readingFont_ = s.value(QStringLiteral("textReadingFont"), defaultReadingFont()).toString();
        if (readingFont_.isEmpty()) readingFont_ = defaultReadingFont();
        readingWidth_ = std::clamp(s.value(QStringLiteral("textReadingWidth"), 960).toInt(), 520, 1400);
        underlineColor_ = s.value(QStringLiteral("textUnderlineColor"), QStringLiteral("#2563eb")).toString();
        if (underlineColor_.isEmpty()) underlineColor_ = QStringLiteral("#2563eb");
    }

    void saveSettings() const {
        QSettings s(QStringLiteral("readtrail"), QStringLiteral("desktop"));
        s.setValue(QStringLiteral("textFontSize"), fontSize_);
        s.setValue(QStringLiteral("textLineHeight"), lineHeight_);
        s.setValue(QStringLiteral("textReadingFont"), readingFont_);
        s.setValue(QStringLiteral("textReadingWidth"), readingWidth_);
        s.setValue(QStringLiteral("textUnderlineColor"), underlineColor_);
    }

    void cancelActiveDownload() {
        if (activeDownload_) {
            activeDownload_->abort();
            activeDownload_->deleteLater();
            activeDownload_ = nullptr;
        }
    }

    void resetDocumentState() {
        saveTimer_.stop();
        idleTimer_.stop();
        model_.clear();
        if (imageStore_) docGeneration_ = imageStore_->clear();
        tocEntries_.clear();
        searchHits_.clear();
        returnStack_.clear();
        chapterBlocks_.clear();
        chapterTitles_.clear();
        anchorBlocks_.clear();
        liveSessionCursor_.reset();
        record_ = emptyRecord();
        documentReady_ = false;
        recordReady_ = false;
        userMoved_ = false;
        restoredPosition_ = false;
        restoringNow_ = false;
        dirtyRecord_ = false;
        movedForLast_ = false;
        currentBlock_ = 0;
        currentChapter_ = -1;
        progressText_.clear();
        liveStartIso_.clear();
        liveStartMs_ = 0;
        lastActivityMs_ = 0;
        emit documentChanged();
        emit positionChanged();
        emit navigationChanged();
        emit tocChanged();
        emit notesChanged();
        emit searchResultsChanged();
        emit documentReset();
    }

    void setLoadingState(bool isLoading, const QString &text) {
        loading_ = isLoading;
        statusText_ = text;
        emit statusChanged();
    }

    QJsonObject makePositionObject(int blockIndex, int docOffset) const {
        QJsonObject pos{
            {QStringLiteral("block"), blockIndex},
            {QStringLiteral("offset"), docOffset},
        };
        if (currentChapter_ >= 0) pos.insert(QStringLiteral("chapter"), currentChapter_);
        return pos;
    }

    void loadBookObject(const QJsonObject &bookObj) {
        const QString name = bookObj.value(QStringLiteral("name")).toString();
        const bool hasEpub = bookObj.value(QStringLiteral("epub")).isObject();
        const QJsonObject epubObj = hasEpub ? bookObj.value(QStringLiteral("epub")).toObject() : QJsonObject{};
        const bool isMarkdown = !hasEpub && (name.endsWith(QStringLiteral(".md"), Qt::CaseInsensitive) ||
                                             name.endsWith(QStringLiteral(".markdown"), Qt::CaseInsensitive));

        if (hasEpub && imageStore_) {
            docGeneration_ = imageStore_->setAssets(epubObj.value(QStringLiteral("assets")).toArray());
        } else if (imageStore_) {
            docGeneration_ = imageStore_->clear();
        }

        const QJsonArray rawBlocks = bookObj.value(QStringLiteral("blocks")).toArray();
        QVector<TextBlockModel::BlockItem> items;
        items.reserve(rawBlocks.size());

        static const QRegularExpression mdHeadingRe(QStringLiteral("^(#{1,6})[ \\t]+(?=\\S)"));
        for (int i = 0; i < rawBlocks.size(); ++i) {
            const QJsonObject b = rawBlocks.at(i).toObject();
            TextBlockModel::BlockItem item;
            item.text = b.value(QStringLiteral("text")).toString();
            item.offset = b.value(QStringLiteral("offset")).toInt(0);
            item.isBlank = item.text.isEmpty();
            if (isMarkdown) {
                const auto hm = mdHeadingRe.match(item.text);
                if (hm.hasMatch()) {
                    const int hashes = int(hm.capturedLength(1));
                    item.headingLevel = std::min(6, hashes + 1);
                    const QString headingTitle = item.text.mid(hm.capturedLength(0)).trimmed();
                    if (!headingTitle.isEmpty()) {
                        tocEntries_.append(TocEntry{headingTitle, hashes - 1, i, -1, QString{}});
                    }
                }
            }
            items.append(std::move(item));
        }

        auto blockAt = [&items](int docOffset) {
            return std::max(0, indexAtOrBefore(items, docOffset, &TextBlockModel::BlockItem::offset));
        };

        if (hasEpub && !items.isEmpty()) {
            const QJsonArray chapters = epubObj.value(QStringLiteral("chapters")).toArray();
            chapterBlocks_.reserve(chapters.size());
            chapterTitles_.reserve(chapters.size());
            for (int c = 0; c < chapters.size(); ++c) {
                const QJsonObject ch = chapters.at(c).toObject();
                const int chOffset = ch.value(QStringLiteral("offset")).toInt(0);
                const int blk = blockAt(chOffset);
                chapterBlocks_.append(blk);
                chapterTitles_.append(ch.value(QStringLiteral("title")).toString());
                for (const auto &aVal : ch.value(QStringLiteral("anchors")).toArray()) {
                    const QJsonArray pair = aVal.toArray();
                    if (pair.size() >= 2) {
                        const QString anchorId = pair.at(0).toString();
                        const int anchorOff = pair.at(1).toInt(chOffset);
                        if (!anchorId.isEmpty()) {
                            anchorBlocks_.insert(QString::number(c) + QLatin1Char(':') + anchorId, blockAt(anchorOff));
                        }
                    }
                }
            }

            // Assign chapter index to each block
            if (!chapterBlocks_.isEmpty()) {
                int ch = 0;
                for (int i = 0; i < int(items.size()); ++i) {
                    while (ch + 1 < int(chapterBlocks_.size()) && chapterBlocks_.at(ch + 1) <= i) ++ch;
                    items[i].chapter = ch;
                }
            }

            // Attach images
            for (const auto &imgVal : epubObj.value(QStringLiteral("images")).toArray()) {
                const QJsonObject im = imgVal.toObject();
                const QString key = im.value(QStringLiteral("key")).toString();
                if (key.isEmpty()) continue;
                const int off = im.value(QStringLiteral("offset")).toInt(0);
                const int blk = blockAt(off);
                const QSize sz = imageStore_ ? imageStore_->naturalSize(docGeneration_, key) : QSize(0, 0);
                EpubImageRef ref;
                ref.offset = off;
                ref.order = im.value(QStringLiteral("order")).toInt(0);
                ref.key = key;
                ref.url = QStringLiteral("image://epub/%1/%2")
                              .arg(docGeneration_)
                              .arg(QString::fromLatin1(QUrl::toPercentEncoding(key)));
                ref.alt = im.value(QStringLiteral("alt")).toString();
                ref.width = sz.width();
                ref.height = sz.height();
                items[blk].images.append(std::move(ref));
                items[blk].isBlank = false;
            }

            // Attach spans
            for (const auto &spVal : epubObj.value(QStringLiteral("spans")).toArray()) {
                const QJsonObject sp = spVal.toObject();
                EpubSpan span;
                span.start = sp.value(QStringLiteral("start")).toInt(0);
                span.end = sp.value(QStringLiteral("end")).toInt(0);
                if (span.start >= span.end) continue;
                span.tag = sp.value(QStringLiteral("tag")).toString();
                span.color = sp.value(QStringLiteral("color")).toString();
                span.scale = sp.value(QStringLiteral("scale")).toDouble(0.0);
                span.note = sp.value(QStringLiteral("note")).toString();
                if (sp.value(QStringLiteral("target")).isObject()) {
                    const QJsonObject tgt = sp.value(QStringLiteral("target")).toObject();
                    span.target.chapter = tgt.value(QStringLiteral("chapter")).toInt(-1);
                    span.target.anchor = tgt.value(QStringLiteral("anchor")).toString();
                }
                const bool isHeadingTag = (span.tag.size() == 2 && span.tag.at(0) == QLatin1Char('h') &&
                                           span.tag.at(1) >= QLatin1Char('1') && span.tag.at(1) <= QLatin1Char('6'));
                int blk = blockAt(span.start);
                while (blk < int(items.size()) && items.at(blk).offset < span.end) {
                    if (isHeadingTag && items[blk].headingLevel == 0) {
                        items[blk].headingLevel = span.tag.at(1).unicode() - '0';
                    }
                    items[blk].spans.append(span);
                    ++blk;
                }
            }

            // Build TOC (prefer epub.toc, fallback to epub.chapters)
            const QJsonArray tocArr = epubObj.value(QStringLiteral("toc")).toArray();
            if (!tocArr.isEmpty()) {
                for (const auto &val : tocArr) {
                    const QJsonObject t = val.toObject();
                    const QJsonObject tgt = t.value(QStringLiteral("target")).toObject();
                    const int ch = tgt.value(QStringLiteral("chapter")).toInt(-1);
                    const QString anchor = tgt.value(QStringLiteral("anchor")).toString();
                    int blk = (ch >= 0 && ch < int(chapterBlocks_.size())) ? chapterBlocks_.at(ch) : 0;
                    if (ch >= 0 && !anchor.isEmpty()) {
                        const QString key = QString::number(ch) + QLatin1Char(':') + anchor;
                        if (anchorBlocks_.contains(key)) blk = anchorBlocks_.value(key);
                    }
                    tocEntries_.append(TocEntry{
                        t.value(QStringLiteral("title")).toString().trimmed(),
                        t.value(QStringLiteral("depth")).toInt(0),
                        blk,
                        ch,
                        anchor,
                    });
                }
            } else {
                for (int c = 0; c < int(chapterBlocks_.size()); ++c) {
                    const QString title = chapterTitles_.at(c).trimmed();
                    tocEntries_.append(TocEntry{
                        title.isEmpty() ? QStringLiteral("第 %1 章").arg(c + 1) : title,
                        0,
                        chapterBlocks_.at(c),
                        c,
                        QString{},
                    });
                }
            }
        }

        model_.loadBlocks(std::move(items), hasEpub, isMarkdown);
        documentReady_ = true;
        setLoadingState(false, model_.rowCount() == 0 ? QStringLiteral("文档为空") : QString{});
        updateChapterFromBlock(0);
        updateProgressText();
        rebuildMarks();
        emit documentChanged();
        emit positionChanged();
        emit navigationChanged();
        emit tocChanged();
        emit notesChanged();
        maybeRestoreSavedPosition();
    }

    void fetchRecordOnOpen(int token) {
        if (bookId_.isEmpty() || origin_.isEmpty()) {
            recordReady_ = true;
            return;
        }
        const QString encoded = QString::fromLatin1(QUrl::toPercentEncoding(bookId_));
        QNetworkRequest req(origin_.resolved(QUrl(QStringLiteral("/api/records/") + encoded)));
        req.setHeader(QNetworkRequest::ContentTypeHeader, QByteArrayLiteral("application/json"));
        auto *reply = network_.post(req, QJsonDocument(emptyRecord()).toJson(QJsonDocument::Compact));
        connect(reply, &QNetworkReply::finished, this, [this, reply, token] {
            const auto doc = QJsonDocument::fromJson(reply->readAll());
            const bool ok = (reply->error() == QNetworkReply::NoError && doc.isObject());
            reply->deleteLater();
            if (token != openToken_) return;
            if (ok) {
                QJsonObject merged = normalizeRecordJson(doc.object());
                if (userMoved_) {
                    merged.insert(QStringLiteral("position"), record_.value(QStringLiteral("position")));
                    merged.insert(QStringLiteral("positionAt"), record_.value(QStringLiteral("positionAt")));
                }
                if (!liveStartIso_.isEmpty()) keepLiveSessionIn(merged);
                liveSessionCursor_.reset();
                record_ = merged;
            }
            recordReady_ = true;
            rebuildMarks();
            emit notesChanged();
            emit historyChanged();
            maybeRestoreSavedPosition();
        });
    }

    void maybeRestoreSavedPosition() {
        if (!documentReady_ || !recordReady_ || restoredPosition_ || userMoved_) return;
        restoredPosition_ = true;
        const int savedBlock = record_.value(QStringLiteral("position")).toObject()
                                   .value(QStringLiteral("block")).toInt(0);
        if (model_.rowCount() > 0 && savedBlock > 0) {
            const int target = std::clamp(savedBlock, 0, model_.rowCount() - 1);
            restoringNow_ = true;
            currentBlock_ = target;
            updateChapterFromBlock(target);
            updateProgressText();
            emit positionChanged();
            emit navigationChanged();
            emit scrollToBlockRequested(target);
            QTimer::singleShot(150, this, [this] { restoringNow_ = false; });
        }
    }

    void updateChapterFromBlock(int blockIndex) {
        if (chapterBlocks_.isEmpty()) {
            currentChapter_ = -1;
            return;
        }
        int low = 0;
        int high = int(chapterBlocks_.size()) - 1;
        while (low < high) {
            const int mid = (low + high + 1) / 2;
            if (chapterBlocks_.at(mid) <= blockIndex) low = mid;
            else high = mid - 1;
        }
        currentChapter_ = low;
    }

    void updateProgressText() {
        const int count = model_.rowCount();
        if (count <= 0) {
            progressText_.clear();
            return;
        }
        const int pct = std::min(100, int(std::lround((currentBlock_ + 1) * 100.0 / count)));
        const QString chTitle = (currentChapter_ >= 0 && currentChapter_ < int(chapterTitles_.size()))
                                    ? chapterTitles_.at(currentChapter_).trimmed()
                                    : QString{};
        progressText_ = QStringLiteral("约 %1% · %2")
                            .arg(pct)
                            .arg(chTitle.isEmpty() ? QStringLiteral("第 %1 段").arg(currentBlock_ + 1) : chTitle);
    }

    QString addNoteInternal(int blockIndex, int selStart, int selEnd,
                            const QString &selectedText, const QString &noteText, bool isUnderline) {
        return addNoteRangeInternal(blockIndex, selStart, blockIndex, selEnd, selectedText, noteText, isUnderline);
    }

    QString addNoteRangeInternal(int startBlock, int startSel, int endBlock, int endSel,
                                 const QString &selectedText, const QString &noteText, bool isUnderline) {
        if (model_.rowCount() <= 0) return {};
        int sb = std::clamp(startBlock, 0, model_.rowCount() - 1);
        int eb = std::clamp(endBlock, 0, model_.rowCount() - 1);
        int ss = startSel, es = endSel;
        if (eb < sb || (eb == sb && es < ss)) {
            std::swap(sb, eb);
            std::swap(ss, es);
        }
        const auto &startBlockData = model_.blocks().at(sb);
        const auto &endBlockData = model_.blocks().at(eb);
        const QString id = QUuid::createUuid().toString(QUuid::WithoutBraces);
        const QString nowIso = isoNow();

        QJsonObject noteObj;
        noteObj.insert(QStringLiteral("id"), id);
        noteObj.insert(QStringLiteral("updated"), nowIso);
        noteObj.insert(QStringLiteral("text"), noteText);

        if (!selectedText.isEmpty() && (sb != eb || ss != es)) {
            const int startOff = startBlockData.offset + model_.displayToLocalOffset(sb, ss);
            const int endOff = endBlockData.offset + model_.displayToLocalOffset(eb, es);
            const QJsonObject startPos = makePositionObject(sb, startOff);
            const QJsonObject endPos = makePositionObject(eb, endOff);
            noteObj.insert(QStringLiteral("at"), startPos);
            noteObj.insert(QStringLiteral("excerpt"), QJsonObject{
                {QStringLiteral("text"), selectedText},
                {QStringLiteral("start"), startPos},
                {QStringLiteral("end"), endPos},
            });
        } else {
            noteObj.insert(QStringLiteral("at"), makePositionObject(sb, startBlockData.offset));
        }

        if (isUnderline) noteObj.insert(QStringLiteral("underline"), true);

        QJsonArray notes = record_.value(QStringLiteral("notes")).toArray();
        notes.append(noteObj);
        record_.insert(QStringLiteral("notes"), notes);
        rebuildMarks();
        dirtyRecord_ = true;
        saveTimer_.start();
        emit notesChanged();
        return id;
    }

    void removeNoteIds(const QSet<QString> &ids) {
        QJsonArray kept;
        for (const auto &val : record_.value(QStringLiteral("notes")).toArray()) {
            const QString id = val.toObject().value(QStringLiteral("id")).toString();
            if (!ids.contains(id)) kept.append(val);
        }
        QJsonArray deleted = record_.value(QStringLiteral("deleted")).toArray();
        for (const QString &id : ids) deleted.append(id);
        record_.insert(QStringLiteral("notes"), kept);
        record_.insert(QStringLiteral("deleted"), deleted);
        rebuildMarks();
        dirtyRecord_ = true;
        saveTimer_.start();
        emit notesChanged();
    }

    void rebuildMarks() {
        QHash<int, QVector<TextRange>> ul;
        QHash<int, QVector<TextRange>> nm;
        const auto &blocks = model_.blocks();
        for (const auto &val : record_.value(QStringLiteral("notes")).toArray()) {
            const QJsonObject n = val.toObject();
            const bool isUl = n.value(QStringLiteral("underline")).toBool();
            const QString text = n.value(QStringLiteral("text")).toString();
            if (!isUl && text.isEmpty()) continue;
            const QJsonObject ex = n.value(QStringLiteral("excerpt")).toObject();
            if (ex.isEmpty()) continue;
            const QJsonObject st = ex.value(QStringLiteral("start")).toObject();
            const QJsonObject en = ex.value(QStringLiteral("end")).toObject();
            const int startBlk = st.value(QStringLiteral("block")).toInt(0);
            const int endBlk = en.value(QStringLiteral("block")).toInt(startBlk);
            const int startOff = st.value(QStringLiteral("offset")).toInt(0);
            const int endOff = en.value(QStringLiteral("offset")).toInt(0);

            auto &targetMap = isUl ? ul : nm;
            for (int b = std::max(0, startBlk); b <= endBlk && b < int(blocks.size()); ++b) {
                const int from = (b == startBlk) ? (startOff - blocks.at(b).offset) : 0;
                const int to = (b == endBlk) ? (endOff - blocks.at(b).offset) : int(blocks.at(b).text.size());
                if (from < to) targetMap[b].append(TextRange{from, to});
            }
        }
        for (auto *marks : {&ul, &nm}) {
            for (auto &ranges : *marks) {
                std::sort(ranges.begin(), ranges.end(), [](const TextRange &a, const TextRange &b) {
                    return a.start == b.start ? a.end < b.end : a.start < b.start;
                });
            }
        }
        model_.updateMarks(ul, nm);
    }

    void recordReadingActivity(qint64 nowMs, const QString &nowIso, const QJsonObject &pos) {
        if (liveStartIso_.isEmpty()) {
            liveSessionCursor_.reset();
            liveStartIso_ = nowIso;
            liveStartMs_ = nowMs;
            QJsonArray sessions = record_.value(QStringLiteral("sessions")).toArray();
            sessions.append(QJsonObject{
                {QStringLiteral("start"), liveStartIso_},
                {QStringLiteral("end"), QJsonValue::Null},
                {QStringLiteral("from"), pos},
                {QStringLiteral("to"), pos},
            });
            record_.insert(QStringLiteral("sessions"), sessions);
        } else {
            liveSessionCursor_.update(record_, liveStartIso_, pos);
        }
        lastActivityMs_ = nowMs;
        idleTimer_.start();
    }

    void endLiveSession(qint64 endMs) {
        if (liveStartIso_.isEmpty()) return;
        const QString startIso = liveStartIso_;
        const qint64 startMs = liveStartMs_;
        liveStartIso_.clear();
        liveStartMs_ = 0;

        const QString endIso = isoNow(endMs);
        const bool qualifies = (endMs - startMs) >= kMinSessionMs;

        QJsonArray sessions = record_.value(QStringLiteral("sessions")).toArray();
        QJsonArray updated;
        for (const auto &val : sessions) {
            QJsonObject s = val.toObject();
            if (s.value(QStringLiteral("start")).toString() == startIso) {
                if (qualifies) {
                    s.insert(QStringLiteral("end"), endIso);
                    updated.append(s);
                }
            } else {
                updated.append(s);
            }
        }
        record_.insert(QStringLiteral("sessions"), updated);
        if (qualifies) dirtyRecord_ = true;
        emit historyChanged();
    }

    QJsonObject storedRecordForSync() const {
        QJsonObject out = record_;
        if (!liveStartIso_.isEmpty()) {
            const qint64 nowMs = QDateTime::currentMSecsSinceEpoch();
            if (nowMs - liveStartMs_ < kMinSessionMs) {
                QJsonArray filtered;
                for (const auto &val : record_.value(QStringLiteral("sessions")).toArray()) {
                    if (val.toObject().value(QStringLiteral("start")).toString() != liveStartIso_) {
                        filtered.append(val);
                    }
                }
                out.insert(QStringLiteral("sessions"), filtered);
            }
        }
        return out;
    }

    void keepLiveSessionIn(QJsonObject &merged) const {
        if (liveStartIso_.isEmpty()) return;
        QJsonArray sessions = merged.value(QStringLiteral("sessions")).toArray();
        for (const auto &val : sessions) {
            if (val.toObject().value(QStringLiteral("start")).toString() == liveStartIso_) return;
        }
        for (const auto &val : record_.value(QStringLiteral("sessions")).toArray()) {
            if (val.toObject().value(QStringLiteral("start")).toString() == liveStartIso_) {
                sessions.append(val);
                break;
            }
        }
        merged.insert(QStringLiteral("sessions"), sessions);
    }

    void flushRecordSync(std::function<void()> onFinished) {
        if (!dirtyRecord_ || bookId_.isEmpty() || origin_.isEmpty()) {
            if (onFinished) onFinished();
            return;
        }
        dirtyRecord_ = false;
        if (documentReady_) rememberShelfProgress(bookId_, currentBlock_, model_.rowCount());
        const bool sendLast = movedForLast_;
        movedForLast_ = false;
        const int token = openToken_;
        const QString encoded = QString::fromLatin1(QUrl::toPercentEncoding(bookId_));
        QNetworkRequest req(origin_.resolved(QUrl(QStringLiteral("/api/records/") + encoded)));
        req.setHeader(QNetworkRequest::ContentTypeHeader, QByteArrayLiteral("application/json"));
        auto *reply = network_.post(req, QJsonDocument(storedRecordForSync()).toJson(QJsonDocument::Compact));
        connect(reply, &QNetworkReply::finished, this, [this, reply, token, onFinished = std::move(onFinished)] {
            const auto doc = QJsonDocument::fromJson(reply->readAll());
            const bool ok = (reply->error() == QNetworkReply::NoError && doc.isObject());
            reply->deleteLater();
            if (ok && token == openToken_) {
                QJsonObject merged = normalizeRecordJson(doc.object());
                keepLiveSessionIn(merged);
                liveSessionCursor_.reset();
                record_ = merged;
                rebuildMarks();
                emit notesChanged();
                emit historyChanged();
            }
            if (onFinished) onFinished();
        });

        if (sendLast) {
            QNetworkRequest lastReq(origin_.resolved(QUrl(QStringLiteral("/api/last"))));
            lastReq.setHeader(QNetworkRequest::ContentTypeHeader, QByteArrayLiteral("application/json"));
            const QJsonObject payload{
                {QStringLiteral("id"), bookId_},
                {QStringLiteral("at"), record_.value(QStringLiteral("positionAt")).toString(isoNow())},
            };
            auto *lastReply = network_.put(lastReq, QJsonDocument(payload).toJson(QJsonDocument::Compact));
            connect(lastReply, &QNetworkReply::finished, lastReply, &QObject::deleteLater);
        }
    }

    void finishLeave() {
        leaveTimer_.stop();
        if (leaveCallback_) {
            auto cb = std::move(leaveCallback_);
            leaveCallback_ = nullptr;
            cb();
        }
    }

    int polishMode_ = 0;
    int polishRevision_ = 0;
    QUrl origin_;
    std::shared_ptr<EpubImageStore> imageStore_;
    TextBlockModel model_;
    QNetworkAccessManager network_;
    QPointer<QNetworkReply> activeDownload_;

    ThemePalette theme_;
    QString themeMode_;

    int fontSize_ = 20;
    double lineHeight_ = 1.85;
    QString readingFont_ = QStringLiteral("Noto Serif CJK SC");
    int readingWidth_ = 960;
    QString underlineColor_ = QStringLiteral("#2563eb");

    QString bookId_;
    QString bookTitle_;
    int docGeneration_ = 0;
    int openToken_ = 0;
    bool documentReady_ = false;
    bool recordReady_ = false;
    bool userMoved_ = false;
    bool restoredPosition_ = false;
    bool restoringNow_ = false;
    bool dirtyRecord_ = false;
    bool movedForLast_ = false;
    bool loading_ = false;
    QString statusText_;

    int currentBlock_ = 0;
    int currentChapter_ = -1;
    QString progressText_;

    QVector<int> chapterBlocks_;
    QVector<QString> chapterTitles_;
    QHash<QString, int> anchorBlocks_;
    QVector<TocEntry> tocEntries_;
    QVector<SearchHit> searchHits_;
    QVector<int> returnStack_;

    QJsonObject record_;
    LiveSessionCursor liveSessionCursor_;
    QString liveStartIso_;
    qint64 liveStartMs_ = 0;
    qint64 lastActivityMs_ = 0;

    QHash<QString, CalendarBook> calendarLibrary_;
    bool calendarPending_ = false;

    QTimer saveTimer_;
    QTimer idleTimer_;
    QTimer leaveTimer_;
    std::function<void()> leaveCallback_;
};

} // namespace readtrail

#include "auto_polish.h"
#include "vocab_dialog.h"
#include "vocab_store.h"

namespace readtrail {

class NativeTextReader final : public QWidget {
    Q_OBJECT

public:
    explicit NativeTextReader(QUrl origin, QWidget *parent = nullptr)
        : QWidget(parent),
          imageStore_(std::make_shared<EpubImageStore>()),
          bridge_(std::move(origin), imageStore_, this) {
        setObjectName(QStringLiteral("nativeTextReader"));
        auto *root = new QVBoxLayout(this);
        root->setContentsMargins(0, 0, 0, 0);
        root->setSpacing(0);

        buildTopBar();
        root->addWidget(topBar_);

        body_ = new ReaderBody(this);

        quick_ = new QQuickWidget(body_);
        quick_->setResizeMode(QQuickWidget::SizeRootObjectToView);
        quick_->setFocusPolicy(Qt::StrongFocus);
        quick_->engine()->addImageProvider(QStringLiteral("epub"), new EpubImageProvider(imageStore_));
        bridge_.draftForBlock = [this](int block) { return polish_.text(block); };
        quick_->rootContext()->setContextProperty(QStringLiteral("textBridge"), &bridge_);
        quick_->setSource(QUrl::fromLocalFile(resolveTextQmlPath()));
        if (quick_->status() == QQuickWidget::Error) {
            for (const auto &err : quick_->errors()) {
                qWarning("TextCanvas QML error: %s", qPrintable(err.toString()));
            }
        }
        body_->setCanvas(quick_);
        body_->dismissPanel = [this] { closeSidebar(); };

        buildSidebar();
        for (auto *area : sidebar_->findChildren<QAbstractScrollArea *>()) useTransientScrollIndicators(area);
        body_->hidePanel(sidebar_);
        root->addWidget(body_, 1);

        chrome_ = new ReaderChrome(this, topBar_, static_cast<QHBoxLayout *>(topBar_->layout()),
                                   root, quick_, [this] { closeSidebar(); }, caption_, "textToolOrder",
                                   {{"back", backBtn_}, {"contents", tocToggle_}, {"search", searchToggle_},
                                    {"notes", recordsToggle_}, {"ai", aiChatToggle_}, {"appearance", settingsToggle_}});
        auto *find = new QShortcut(QKeySequence::Find, this);
        connect(find, &QShortcut::activated, this, [this] { toggleSidebar(PageSearch, true); });
        polish_.changed = [this] {
            bridge_.refreshPolish();
            polishProgress_->setText(polish_.progress() + (profileId_ == "legacy" ? " · 点击本书模型启用新版" : ""));
        };
        connect(&bridge_, &TextBridge::polishActionRequested, this, &NativeTextReader::handlePolishAction);
        polish_.status = [this](const QString &status) { polishStatus_->setText(status); };
        connect(&bridge_, &TextBridge::polishRangeChanged, this, [this](int first, int last) {
            polishFirst_ = first;
            polishLast_ = last;
            updatePolish();
        });
        wireSignals();
        setTheme(themePalette(false), QString{});

        aiRenderTimer_.setSingleShot(true);
        aiRenderTimer_.setInterval(40);
        connect(&aiRenderTimer_, &QTimer::timeout, this, [this] { renderAiChatMarkdown(true); });

        codexPollTimer_.setSingleShot(true);
        codexPollTimer_.setInterval(2000);
        connect(&codexPollTimer_, &QTimer::timeout, this, [this] { pollCodexLogin(); });

        fetchAiSettings(false);
    }

    ~NativeTextReader() override {
        bridge_.draftForBlock = {};
        polish_.reset();
        cancelAiRequests();
    }

    void setVocabStore(VocabStore *store) {
        vocabStore_ = store;
        bindVocabStore();
        syncVocabMarks();
    }

    VocabStore &vocabStore() {
        if (!vocabStore_) {
            ownedVocabStore_ = std::make_unique<VocabStore>();
            vocabStore_ = ownedVocabStore_.get();
            bindVocabStore();
        }
        return *vocabStore_;
    }

    void openVocabBookDialog(bool filterCurrentBook = true) {
        auto *dlg = new VocabDialog(
            vocabStore(),
            filterCurrentBook ? bridge_.bookId() : QString{},
            this,
            [this](const QString &bookId, int blockIndex, int) {
                if (bookId == bridge_.bookId()) {
                    bridge_.jumpToBlock(blockIndex);
                } else if (onOpenVocabBookRequested) {
                    onOpenVocabBookRequested(bookId, blockIndex);
                }
            },
            bridge_.theme());
        dlg->setAttribute(Qt::WA_DeleteOnClose);
        dlg->show();
        dlg->raise();
        dlg->activateWindow();
    }

    std::function<void(const QString &bookId, int blockIndex)> onOpenVocabBookRequested;
    std::function<void()> onVocabChanged;

    void openBook(const QString &bookId, const QString &title) {
        chrome_->setImmersive(false);
        endAiChat();
        closeSidebar();
        searchEdit_->clear();
        searchList_->clear();
        searchCountLabel_->clear();
        bridge_.openBook(bookId, title);
        if (onTitleChanged && !title.isEmpty()) onTitleChanged(title);
    }

    void openBookJson(const QJsonObject &bookObj, const QJsonObject &recordObj = {}) {
        chrome_->setImmersive(false);
        endAiChat();
        closeSidebar();
        searchEdit_->clear();
        searchList_->clear();
        searchCountLabel_->clear();
        bridge_.openBookJson(bookObj, recordObj);
        if (onTitleChanged && !bridge_.bookTitle().isEmpty()) onTitleChanged(bridge_.bookTitle());
    }

    void setTheme(const ThemePalette &palette, const QString &themeMode) {
        bridge_.setTheme(palette, themeMode);
        quick_->setClearColor(palette.bg);
        body_->setPanelTheme(palette);
        applyThemeStyle(palette);
        refreshSettingsUi();
        if (notesView_->isVisible()) refreshNotesUi();
        if (historyView_->isVisible()) refreshCalendarUi();
    }

    void leave(std::function<void()> done) {
        polishActive_ = false;
        polish_.pause();
        bridge_.setPolishMode(0);
        endAiChat();
        stopCodexLoginPolling();
        bridge_.leave(std::move(done));
    }

    void showAiSettingsDialog(QWidget *parent) {
        auto *sidebarLayout = static_cast<QVBoxLayout *>(aiSettingsBody_->parentWidget()->layout());
        const int originalIndex = sidebarLayout->indexOf(aiSettingsBody_);
        const bool autoFillBackground = aiSettingsBody_->autoFillBackground();
        QDialog dialog(parent);
        dialog.setWindowTitle(QStringLiteral("AI 设置"));
        dialog.resize(440, 560);
        dialog.setStyleSheet(styleSheet());
        auto *layout = new QVBoxLayout(&dialog);
        auto *scroll = new QScrollArea(&dialog);
        useTransientScrollIndicators(scroll);
        scroll->setWidgetResizable(true);
        sidebarLayout->removeWidget(aiSettingsBody_);
        scroll->setWidget(aiSettingsBody_);
        layout->addWidget(scroll);
        auto *close = new WebButton(QStringLiteral("关闭"), &dialog);
        connect(close, &QPushButton::clicked, &dialog, &QDialog::reject);
        layout->addWidget(close, 0, Qt::AlignRight);

        aiSettingsBody_->show();
        if (!aiSettingsLoaded_) fetchAiSettings(true);
        updateAiProviderUi();
        dialog.exec();

        if (codexLoginPolling_) {
            stopCodexLoginPolling();
            cancelReply(activeCodexLoginReply_);
            aiCodexLoginStatusLabel_->clear();
        }
        sidebarLayout->insertWidget(originalIndex, scroll->takeWidget());
        aiSettingsBody_->setAutoFillBackground(autoFillBackground);
        aiSettingsBody_->setVisible(aiSettingsToggleBtn_->isChecked());
    }

    TextBridge &bridge() { return bridge_; }
    const TextBridge &bridge() const { return bridge_; }
    QQuickWidget *quickWidget() const { return quick_; }

    std::function<void()> onShelfRequested;
    std::function<void()> onPhoneConnectionRequested;
    std::function<void(const QString &)> onTitleChanged;
    std::function<void(const QString &)> onThemeModeChanged;

private:
    enum SidebarPage { PageSettings = 0, PageSearch = 1, PageToc = 2, PageRecords = 3, PageAiChat = 4 };

    struct AiChatMessage {
        QString role;
        QString content;
    };

    struct AiChatSession {
        QRect anchor;
        QString action;
        int blockIndex = 0;
        int selStart = 0;
        int selEnd = 0;
        QString excerpt;
        QString book;
        QString chapter;
        QVector<AiChatMessage> messages;
        bool polishing() const { return action == QStringLiteral("polish"); }
        QString lastDraft() const {
            for (auto it = messages.crbegin(); it != messages.crend(); ++it)
                if (it->role == QStringLiteral("assistant")) return it->content.trimmed();
            return {};
        }
    };

    struct CodexModelItem {
        QString id;
        QString name;
        QStringList efforts;
    };

    void buildTopBar() {
        topBar_ = new QWidget(this);
        topBar_->setObjectName(QStringLiteral("textTopBar"));
        topBar_->setMinimumHeight(48);
        auto *hl = new QHBoxLayout(topBar_);
        hl->setContentsMargins(ReaderBrand::leftInset, ReaderBrand::topInset, 12, 8);
        hl->setSpacing(5);

        brandBtn_ = new ReaderBrand(topBar_);
        brandBtn_->setObjectName(QStringLiteral("textBrandButton"));
        brandBtn_->setToolTip(QStringLiteral("打开书架"));
        brandBtn_->setAccessibleName(QStringLiteral("阅迹书架"));
        brandBtn_->setCursor(Qt::PointingHandCursor);
        hl->addWidget(brandBtn_, 0, Qt::AlignTop);

        backBtn_ = new ReaderTool(ReaderIcon::Back, QStringLiteral("返回上次位置"), topBar_);
        backBtn_->hide();

        const auto toggle = [this](ReaderIcon icon, const QString &label) {
            auto *btn = new ReaderTool(icon, label, topBar_);
            btn->setCheckable(true);
            return btn;
        };
        tocToggle_ = toggle(ReaderIcon::Contents, QStringLiteral("目录"));
        caption_ = new ReaderCaption(topBar_);
        caption_->setObjectName("readerTitle");
        caption_->hide();
        hl->addWidget(caption_);
        hl->addStretch(1);

        searchToggle_ = toggle(ReaderIcon::Search, QStringLiteral("搜索 (Ctrl+F)"));
        recordsToggle_ = toggle(ReaderIcon::Notes, QStringLiteral("阅读记录与笔记"));
        aiChatToggle_ = new WebButton(QStringLiteral("AI"), topBar_);
        aiChatToggle_->setObjectName("textTopBtn");
        aiChatToggle_->setToolTip(QStringLiteral("AI 对话"));
        aiChatToggle_->setCheckable(true);
        aiChatToggle_->hide();
        settingsToggle_ = new QPushButton(QStringLiteral("Aa"), topBar_);
        settingsToggle_->setObjectName("readerTool");
        settingsToggle_->setToolTip(QStringLiteral("阅读设置"));
        settingsToggle_->setAccessibleName(QStringLiteral("阅读设置"));
        settingsToggle_->setFixedSize(32, 32);
        settingsToggle_->setCheckable(true);
        settingsToggle_->setCursor(Qt::PointingHandCursor);
    }

    void buildSidebar() {
        sidebar_ = new QWidget(body_);
        sidebar_->setObjectName(QStringLiteral("textSidebar"));

        auto *vl = new QVBoxLayout(sidebar_);
        vl->setSizeConstraint(QLayout::SetNoConstraint);
        vl->setContentsMargins(0, 0, 0, 0);
        vl->setSpacing(0);

        sidebarStack_ = new QStackedWidget(sidebar_);
        sidebarStack_->addWidget(buildSettingsPanel());
        sidebarStack_->addWidget(buildSearchPanel());
        sidebarStack_->addWidget(buildTocPanel());
        sidebarStack_->addWidget(buildRecordsPanel());
        sidebarStack_->addWidget(buildAiChatPanel());
        vl->addWidget(sidebarStack_, 1);
        body_->panelPreferredWidth = [this] {
            const auto page = sidebarStack_->currentIndex();
            return page == PageRecords || page == PageToc ? 420 : 340;
        };
        body_->panelHeight = [this](int width) {
            const int page = sidebarStack_->currentIndex();
            QWidget *current = sidebarStack_->currentWidget();
            if (!current) return body_->height();

            if (page == PageSettings) {
                auto *scroll = qobject_cast<QScrollArea *>(current);
                if (!scroll || !scroll->widget() || !scroll->widget()->layout()) return body_->height();
                return layoutContentHeight(scroll->widget()->layout(), width) + scroll->frameWidth() * 2;
            }

            if (page == PageSearch) {
                auto *layout = current->layout();
                const auto m = layout->contentsMargins();
                int h = m.top() + m.bottom();
                int visibleCount = 0;
                auto addH = [&](int part) {
                    if (part <= 0) return;
                    if (visibleCount > 0) h += layout->spacing();
                    h += part;
                    ++visibleCount;
                };
                addH(layout->itemAt(0)->sizeHint().height());
                addH(layout->itemAt(1)->sizeHint().height());
                if (!searchCountLabel_->isHidden()) addH(searchCountLabel_->sizeHint().height());
                if (!searchList_->isHidden()) addH(listWidgetContentHeight(searchList_));
                return h;
            }

            if (page == PageToc) {
                auto *layout = current->layout();
                const auto m = layout->contentsMargins();
                int h = m.top() + layout->itemAt(0)->sizeHint().height() + m.bottom();
                if (!tocEmptyLabel_->isHidden()) {
                    h += layout->spacing() + tocEmptyLabel_->sizeHint().height();
                } else if (!tocTree_->isHidden()) {
                    const int treeH = treeContentHeight(tocTree_);
                    if (treeH > 0) h += layout->spacing() + treeH;
                }
                return h;
            }

            if (page == PageRecords) {
                auto *panel = current->layout();
                const auto margins = panel->contentsMargins();
                const int innerW = std::max(0, width - margins.left() - margins.right());
                const int topH = margins.top() + panel->itemAt(0)->sizeHint().height() + panel->spacing() + margins.bottom();
                if (recordsSubStack_->currentIndex() == 0) {
                    auto *notes = notesView_->layout();
                    int listHeight = 0;
                    if (!notesScroll_->isHidden()) {
                        listHeight = layoutContentHeight(notesLayout_, innerW);
                    }
                    return topH + notes->itemAt(0)->sizeHint().height()
                        + (listHeight ? notes->spacing() + listHeight : 0);
                }
                auto *hvl = historyView_->layout();
                int subH = 0;
                int visibleCount = 0;
                auto addSub = [&](int part) {
                    if (part <= 0) return;
                    if (visibleCount > 0) subH += hvl->spacing();
                    subH += part;
                    ++visibleCount;
                };
                // 0: ymRow, 1: warning, 2: calendarGrid, 3: sessionsToggle, 4: sessionsList
                addSub(hvl->itemAt(0)->sizeHint().height());
                if (auto *w = hvl->itemAt(1)->widget(); w && !w->isHidden()) {
                    addSub(w->hasHeightForWidth() ? w->heightForWidth(innerW) : w->sizeHint().height());
                }
                addSub(calendarGrid_->hasHeightForWidth() ? calendarGrid_->heightForWidth(innerW) : calendarGrid_->sizeHint().height());
                if (auto *w = hvl->itemAt(3)->widget(); w && !w->isHidden()) addSub(w->sizeHint().height());
                if (!sessionsList_->isHidden()) addSub(listViewContentHeight(sessionsList_));
                return topH + subH;
            }

            if (page == PageAiChat) {
                auto *layout = current->layout();
                const auto m = layout->contentsMargins();
                const int innerW = std::max(60, width - m.left() - m.right());
                int h = m.top() + m.bottom();
                int visibleCount = 0;
                auto addH = [&](int part) {
                    if (part <= 0) return;
                    if (visibleCount > 0) h += layout->spacing();
                    h += part;
                    ++visibleCount;
                };
                addH(aiChatHeadLabel_->sizeHint().height());
                if (!chatVoice_->isHidden()) addH(chatVoice_->sizeHint().height());
                if (!aiChatExcerptLabel_->isHidden() && !aiChatExcerptLabel_->text().isEmpty()) {
                    const int exH = aiChatExcerptLabel_->hasHeightForWidth()
                        ? aiChatExcerptLabel_->heightForWidth(innerW)
                        : aiChatExcerptLabel_->sizeHint().height();
                    addH(std::min(exH, aiChatExcerptLabel_->maximumHeight()));
                }
                if (aiChatBrowser_) {
                    int browserH = 48;
                    if (auto *doc = aiChatBrowser_->document(); doc && !doc->isEmpty()) {
                        doc->setTextWidth(std::max(1, innerW - aiChatBrowser_->frameWidth() * 2 - 8));
                        browserH = std::max(48, int(std::ceil(doc->size().height())) + aiChatBrowser_->frameWidth() * 2 + 12);
                    }
                    addH(browserH);
                }
                addH(aiChatInput_->height() > 0 ? aiChatInput_->height() : aiChatInput_->sizeHint().height());
                addH(layout->itemAt(5)->sizeHint().height());
                if (!aiChatStatusLabel_->isHidden() && !aiChatStatusLabel_->text().isEmpty()) {
                    const int stH = aiChatStatusLabel_->hasHeightForWidth()
                        ? aiChatStatusLabel_->heightForWidth(innerW)
                        : aiChatStatusLabel_->sizeHint().height();
                    addH(stH);
                }
                return h;
            }

            return body_->height();
        };
    }

    QWidget *buildSettingsPanel() {
        auto *scroll = new QScrollArea(sidebarStack_);
        scroll->setWidgetResizable(true);
        scroll->setFrameShape(QFrame::NoFrame);

        auto *panel = new QWidget(scroll);
        panel->setObjectName(QStringLiteral("textSidePanel"));
        auto *vl = new QVBoxLayout(panel);
        vl->setContentsMargins(16, 16, 16, 20);
        vl->setSpacing(14);

        settingsTitleLabel_ = new QLabel(panel);
        settingsTitleLabel_->setObjectName(QStringLiteral("sideTitle"));
        settingsTitleLabel_->setWordWrap(true);
        vl->addWidget(settingsTitleLabel_);

        settingsProgressLabel_ = new QLabel(panel);
        settingsProgressLabel_->setObjectName(QStringLiteral("sideMuted"));
        vl->addWidget(settingsProgressLabel_);

        // Font size
        vl->addWidget(makeSectionLabel(QStringLiteral("字号"), panel));
        auto *fontRow = new QHBoxLayout();
        fontRow->setSpacing(6);
        fontDecBtn_ = new readtrail::WebButton(QStringLiteral("A−"), panel);
        fontSizeLabel_ = new QLabel(panel);
        fontSizeLabel_->setAlignment(Qt::AlignCenter);
        fontSizeLabel_->setMinimumWidth(52);
        fontIncBtn_ = new readtrail::WebButton(QStringLiteral("A+"), panel);
        fontResetBtn_ = new readtrail::WebButton(QStringLiteral("重置"), panel);
        fontRow->addWidget(fontDecBtn_);
        fontRow->addWidget(fontSizeLabel_);
        fontRow->addWidget(fontIncBtn_);
        fontRow->addWidget(fontResetBtn_);
        vl->addLayout(fontRow);

        // Appearance (theme)
        vl->addWidget(makeSectionLabel(QStringLiteral("外观"), panel));
        auto *themeRow = new QHBoxLayout();
        themeRow->setSpacing(6);
        themeAutoBtn_ = makeChoiceBtn(QStringLiteral("跟随系统"), panel);
        themeLightBtn_ = makeChoiceBtn(QStringLiteral("浅色"), panel);
        themeDarkBtn_ = makeChoiceBtn(QStringLiteral("深色"), panel);
        themeRow->addWidget(themeAutoBtn_);
        themeRow->addWidget(themeLightBtn_);
        themeRow->addWidget(themeDarkBtn_);
        vl->addLayout(themeRow);

        // Line height
        vl->addWidget(makeSectionLabel(QStringLiteral("行间距"), panel));
        auto *lhRow = new QHBoxLayout();
        lhRow->setSpacing(6);
        const QList<QPair<QString, double>> lineHeights = {
            {QStringLiteral("紧凑"), 1.5},
            {QStringLiteral("标准"), 1.85},
            {QStringLiteral("宽松"), 2.2},
            {QStringLiteral("更宽松"), 2.5},
        };
        for (const auto &pair : lineHeights) {
            auto *btn = makeChoiceBtn(pair.first, panel);
            btn->setProperty("lineHeightVal", pair.second);
            connect(btn, &QPushButton::clicked, this, [this, val = pair.second] { bridge_.setLineHeight(val); });
            lineHeightBtns_.append(btn);
            lhRow->addWidget(btn);
        }
        vl->addLayout(lhRow);

        // Font family (presets + local installed fonts)
        vl->addWidget(makeSectionLabel(QStringLiteral("字体"), panel));
        auto *presetFontRow = new QHBoxLayout();
        presetFontRow->setSpacing(6);
        const QList<QPair<QString, QString>> fontPresets = {
            {QStringLiteral("默认宋体"), defaultReadingFont()},
            {QStringLiteral("黑体"), installedReadingFont({"Noto Sans CJK SC", "Source Han Sans CN", "Source Han Sans SC"})},
            {QStringLiteral("楷体"), installedReadingFont({"KaiTi", "LXGW WenKai", "LXGW WenKai Mono"})},
        };
        for (const auto &pair : fontPresets) {
            auto *btn = makeChoiceBtn(pair.first, panel);
            btn->setProperty("fontFamilyVal", pair.second);
            connect(btn, &QPushButton::clicked, this, [this, fam = pair.second] { bridge_.setReadingFont(fam); });
            fontPresetBtns_.append(btn);
            presetFontRow->addWidget(btn);
        }
        vl->addLayout(presetFontRow);

        fontFamilyCombo_ = new QComboBox(panel);
        fontFamilyCombo_->setObjectName(QStringLiteral("sideCombo"));
        fontFamilyCombo_->setPlaceholderText(QStringLiteral("本机字体…"));
        const QStringList families = QFontDatabase::families();
        fontFamilyCombo_->addItems(families);
        connect(fontFamilyCombo_, &QComboBox::textActivated, this, [this](const QString &fam) {
            if (!syncingUi_) bridge_.setReadingFont(fam);
        });
        vl->addWidget(fontFamilyCombo_);

        // Underline color
        vl->addWidget(makeSectionLabel(QStringLiteral("下划线颜色"), panel));
        auto *ulRow = new QHBoxLayout();
        ulRow->setSpacing(6);
        const QStringList colors = {
            QStringLiteral("#2563eb"),
            QStringLiteral("#d97706"),
            QStringLiteral("#16a34a"),
            QStringLiteral("#dc2626"),
            QStringLiteral("#7c3aed"),
            QStringLiteral("#0d9488"),
        };
        for (const QString &hex : colors) {
            auto *btn = new readtrail::WebButton(panel);
            btn->setObjectName(QStringLiteral("colorSwatchBtn"));
            btn->setFixedSize(28, 24);
            btn->setCheckable(true);
            btn->setCursor(Qt::PointingHandCursor);
            btn->setProperty("swatchHex", hex);
            btn->setStyleSheet(QStringLiteral("background:%1;border:2px solid transparent;border-radius:0;").arg(hex));
            connect(btn, &QPushButton::clicked, this, [this, hex] { bridge_.setUnderlineColor(hex); });
            ulColorBtns_.append(btn);
            ulRow->addWidget(btn);
        }
        ulRow->addStretch(1);
        vl->addLayout(ulRow);

        customUnderlineColorBtn_ = new readtrail::WebButton(panel);
        customUnderlineColorBtn_->setObjectName(QStringLiteral("customUnderlineColorButton"));
        connect(customUnderlineColorBtn_, &QPushButton::clicked, this, [this] {
            const auto color = QColorDialog::getColor(QColor(bridge_.underlineColor()), this,
                                                      QStringLiteral("下划线颜色"));
            if (color.isValid()) bridge_.setUnderlineColor(color.name());
        });
        vl->addWidget(customUnderlineColorBtn_);

        // Reading width
        vl->addWidget(makeSectionLabel(QStringLiteral("阅读区宽度"), panel));
        auto *wRow = new QHBoxLayout();
        wRow->setSpacing(6);
        const QList<QPair<QString, int>> widths = {
            {QStringLiteral("窄"), 640},
            {QStringLiteral("适中"), 800},
            {QStringLiteral("标准"), 960},
            {QStringLiteral("宽"), 1180},
        };
        for (const auto &pair : widths) {
            auto *btn = makeChoiceBtn(pair.first, panel);
            btn->setProperty("widthVal", pair.second);
            connect(btn, &QPushButton::clicked, this, [this, w = pair.second] { bridge_.setReadingWidth(w); });
            widthBtns_.append(btn);
            wRow->addWidget(btn);
        }
        vl->addLayout(wRow);

        auto *phoneConnectionBtn = new readtrail::WebButton(QStringLiteral("手机连接"), panel);
        phoneConnectionBtn->setObjectName(QStringLiteral("textPhoneConnectionButton"));
        connect(phoneConnectionBtn, &QPushButton::clicked, this, [this] {
            if (onPhoneConnectionRequested) onPhoneConnectionRequested();
        });
        vl->addWidget(phoneConnectionBtn);

        // Collapsible AI Settings section
        auto *aiDivider = new QFrame(panel);
        aiDivider->setFrameShape(QFrame::HLine);
        aiDivider->setObjectName(QStringLiteral("sideDivider"));
        vl->addWidget(aiDivider);

        vl->addWidget(makeSectionLabel(QStringLiteral("AI 润色阅读 · 本书"), panel));
        auto *polishRow = new QHBoxLayout();
        polishMode_ = new QComboBox(panel);
        polishMode_->setObjectName(QStringLiteral("polishMode"));
        polishMode_->addItems({QStringLiteral("原文"), QStringLiteral("AI 润色"), QStringLiteral("原文对照")});
        polishScope_ = new QComboBox(panel);
        polishScope_->setObjectName(QStringLiteral("polishScope"));
        polishScope_->addItems({QStringLiteral("仅当前屏"), QStringLiteral("提前约 5 屏"),
                                QStringLiteral("本章"), QStringLiteral("全书")});
        polishScope_->setCurrentIndex(1);
        polishRow->addWidget(polishMode_, 1);
        polishRow->addWidget(polishScope_, 1);
        vl->addLayout(polishRow);
        polishModel_ = new WebButton(QStringLiteral("本书模型"), panel);
        polishModel_->setObjectName("polishModel");
        vl->addWidget(polishModel_);
        connect(polishModel_, &QPushButton::clicked, this, [this] {
            const auto choice = choosePolishModel(true);
            if (choice.isNull()) return;
            QSettings settings("readtrail", "desktop");
            settings.setValue(polishModelKey(), choice);
            selectProfile();
        });
        polishProgress_ = new QLabel(panel);
        polishProgress_->setObjectName("sideMuted");
        polishProgress_->setWordWrap(true);
        vl->addWidget(polishProgress_);
        auto *hint = new QLabel(QStringLiteral("开启后会按所选范围将正文发送给已配置的 AI，可能产生费用。无章节划分时，本章会覆盖全书。润色稿保存在本机。点击润色段落可查看原文，右键可重新润色、对比或恢复版本。"), panel);
        hint->setWordWrap(true);
        hint->setObjectName(QStringLiteral("sideMuted"));
        vl->addWidget(hint);
        polishStatus_ = new QLabel(panel);
        polishStatus_->setTextFormat(Qt::PlainText);
        polishStatus_->setWordWrap(true);
        polishStatus_->setObjectName(QStringLiteral("sideMuted"));
        vl->addWidget(polishStatus_);
        connect(polishMode_, &QComboBox::currentIndexChanged, this, [this] { savePolishOptions(); });
        connect(polishScope_, &QComboBox::currentIndexChanged, this, [this] { savePolishOptions(); });

        aiSettingsToggleBtn_ = new readtrail::WebButton(QStringLiteral("▸ AI 设置"), panel);
        aiSettingsToggleBtn_->setObjectName(QStringLiteral("aiCollapseBtn"));
        aiSettingsToggleBtn_->setCheckable(true);
        aiSettingsToggleBtn_->setCursor(Qt::PointingHandCursor);
        vl->addWidget(aiSettingsToggleBtn_);

        aiSettingsBody_ = new QWidget(panel);
        aiSettingsBody_->setVisible(false);
        auto *aiVl = new QVBoxLayout(aiSettingsBody_);
        aiVl->setContentsMargins(0, 6, 0, 0);
        aiVl->setSpacing(8);

        aiVl->addWidget(makeSectionLabel(QStringLiteral("接入方式"), aiSettingsBody_));
        aiProviderCombo_ = new QComboBox(aiSettingsBody_);
        aiProviderCombo_->setObjectName(QStringLiteral("sideCombo"));
        aiProviderCombo_->addItem(QStringLiteral("模型 API"), QStringLiteral("api"));
        aiProviderCombo_->addItem(QStringLiteral("Codex（ChatGPT 账号）"), QStringLiteral("codex"));
        aiVl->addWidget(aiProviderCombo_);

        // API fields
        aiApiFieldsWidget_ = new QWidget(aiSettingsBody_);
        auto *apiVl = new QVBoxLayout(aiApiFieldsWidget_);
        apiVl->setContentsMargins(0, 0, 0, 0);
        apiVl->setSpacing(6);

        apiVl->addWidget(makeSectionLabel(QStringLiteral("地址"), aiApiFieldsWidget_));
        aiUrlEdit_ = new QLineEdit(aiApiFieldsWidget_);
        aiUrlEdit_->setObjectName(QStringLiteral("sideInput"));
        aiUrlEdit_->setPlaceholderText(QStringLiteral("https://api.openai.com/v1"));
        aiUrlEdit_->setMaxLength(500);
        apiVl->addWidget(aiUrlEdit_);

        aiOpenRouterBtn_ = new readtrail::WebButton(QStringLiteral("用 OpenRouter 免费模型"), aiApiFieldsWidget_);
        aiOpenRouterBtn_->setCursor(Qt::PointingHandCursor);
        apiVl->addWidget(aiOpenRouterBtn_);

        apiVl->addWidget(makeSectionLabel(QStringLiteral("密钥（留空则不改）"), aiApiFieldsWidget_));
        aiKeyEdit_ = new QLineEdit(aiApiFieldsWidget_);
        aiKeyEdit_->setObjectName(QStringLiteral("sideInput"));
        aiKeyEdit_->setEchoMode(QLineEdit::Password);
        aiKeyEdit_->setMaxLength(500);
        apiVl->addWidget(aiKeyEdit_);

        apiVl->addWidget(makeSectionLabel(QStringLiteral("模型名"), aiApiFieldsWidget_));
        aiModelEdit_ = new QLineEdit(aiApiFieldsWidget_);
        aiModelEdit_->setObjectName(QStringLiteral("sideInput"));
        aiModelEdit_->setMaxLength(500);
        apiVl->addWidget(aiModelEdit_);

        aiVl->addWidget(aiApiFieldsWidget_);

        // Codex fields
        aiCodexFieldsWidget_ = new QWidget(aiSettingsBody_);
        aiCodexFieldsWidget_->setVisible(false);
        auto *codexVl = new QVBoxLayout(aiCodexFieldsWidget_);
        codexVl->setContentsMargins(0, 0, 0, 0);
        codexVl->setSpacing(6);

        codexVl->addWidget(makeSectionLabel(QStringLiteral("Codex 模型"), aiCodexFieldsWidget_));
        aiCodexModelCombo_ = new QComboBox(aiCodexFieldsWidget_);
        aiCodexModelCombo_->setObjectName(QStringLiteral("sideCombo"));
        aiCodexModelCombo_->addItem(QStringLiteral("自动选择"), QString{});
        codexVl->addWidget(aiCodexModelCombo_);

        codexVl->addWidget(makeSectionLabel(QStringLiteral("推理强度（Effort）"), aiCodexFieldsWidget_));
        aiCodexEffortCombo_ = new QComboBox(aiCodexFieldsWidget_);
        aiCodexEffortCombo_->setObjectName(QStringLiteral("sideCombo"));
        aiCodexEffortCombo_->addItem(QStringLiteral("模型默认"), QString{});
        aiCodexEffortCombo_->setEnabled(false);
        codexVl->addWidget(aiCodexEffortCombo_);

        aiCodexModelStatusLabel_ = new QLabel(aiCodexFieldsWidget_);
        aiCodexModelStatusLabel_->setObjectName(QStringLiteral("sideMuted"));
        aiCodexModelStatusLabel_->setWordWrap(true);
        aiCodexModelStatusLabel_->hide();
        codexVl->addWidget(aiCodexModelStatusLabel_);

        aiCodexLoginBtn_ = new readtrail::WebButton(QStringLiteral("登录 ChatGPT"), aiCodexFieldsWidget_);
        aiCodexLoginBtn_->setCursor(Qt::PointingHandCursor);
        codexVl->addWidget(aiCodexLoginBtn_);

        aiCodexVerifyBtn_ = new readtrail::WebButton(QStringLiteral("打开 ChatGPT 授权页面"), aiCodexFieldsWidget_);
        aiCodexVerifyBtn_->setCursor(Qt::PointingHandCursor);
        aiCodexVerifyBtn_->hide();
        codexVl->addWidget(aiCodexVerifyBtn_);

        aiCodexLoginStatusLabel_ = new QLabel(aiCodexFieldsWidget_);
        aiCodexLoginStatusLabel_->setObjectName(QStringLiteral("sideMuted"));
        aiCodexLoginStatusLabel_->setWordWrap(true);
        codexVl->addWidget(aiCodexLoginStatusLabel_);

        aiVl->addWidget(aiCodexFieldsWidget_);

        // Collapsible message templates
        aiTemplatesToggleBtn_ = new readtrail::WebButton(QStringLiteral("▸ 消息模板"), aiSettingsBody_);
        aiTemplatesToggleBtn_->setObjectName(QStringLiteral("aiCollapseBtn"));
        aiTemplatesToggleBtn_->setCheckable(true);
        aiTemplatesToggleBtn_->setCursor(Qt::PointingHandCursor);
        aiVl->addWidget(aiTemplatesToggleBtn_);

        aiTemplatesBody_ = new QWidget(aiSettingsBody_);
        aiTemplatesBody_->setVisible(false);
        auto *tplVl = new QVBoxLayout(aiTemplatesBody_);
        tplVl->setContentsMargins(0, 4, 0, 4);
        tplVl->setSpacing(6);

        auto *tplHint = new QLabel(
            QStringLiteral("可用变量：{{book}} {{chapter}} {{chapterLine}} {{excerpt}} {{question}}"),
            aiTemplatesBody_);
        tplHint->setObjectName(QStringLiteral("sideMuted"));
        tplHint->setWordWrap(true);
        tplVl->addWidget(tplHint);

        tplVl->addWidget(makeSectionLabel(QStringLiteral("询问 · 系统提示词"), aiTemplatesBody_));
        aiPromptAskEdit_ = new QPlainTextEdit(aiTemplatesBody_);
        aiPromptAskEdit_->setObjectName(QStringLiteral("aiInput"));
        aiPromptAskEdit_->setFixedHeight(76);
        tplVl->addWidget(aiPromptAskEdit_);

        tplVl->addWidget(makeSectionLabel(QStringLiteral("询问 · 用户消息模板"), aiTemplatesBody_));
        aiTemplateAskEdit_ = new QPlainTextEdit(aiTemplatesBody_);
        aiTemplateAskEdit_->setObjectName(QStringLiteral("aiInput"));
        aiTemplateAskEdit_->setFixedHeight(96);
        tplVl->addWidget(aiTemplateAskEdit_);

        tplVl->addWidget(makeSectionLabel(QStringLiteral("翻译 · 系统提示词"), aiTemplatesBody_));
        aiPromptTranslateEdit_ = new QPlainTextEdit(aiTemplatesBody_);
        aiPromptTranslateEdit_->setObjectName(QStringLiteral("aiInput"));
        aiPromptTranslateEdit_->setFixedHeight(76);
        tplVl->addWidget(aiPromptTranslateEdit_);

        tplVl->addWidget(makeSectionLabel(QStringLiteral("翻译 · 用户消息模板"), aiTemplatesBody_));
        aiTemplateTranslateEdit_ = new QPlainTextEdit(aiTemplatesBody_);
        aiTemplateTranslateEdit_->setObjectName(QStringLiteral("aiInput"));
        aiTemplateTranslateEdit_->setFixedHeight(84);
        tplVl->addWidget(aiTemplateTranslateEdit_);

        aiVl->addWidget(aiTemplatesBody_);

        aiSaveSettingsBtn_ = new readtrail::WebButton(QStringLiteral("保存"), aiSettingsBody_);
        aiSaveSettingsBtn_->setObjectName(QStringLiteral("primaryBtn"));
        aiSaveSettingsBtn_->setCursor(Qt::PointingHandCursor);
        aiVl->addWidget(aiSaveSettingsBtn_);

        aiSettingsStatusLabel_ = new QLabel(aiSettingsBody_);
        aiSettingsStatusLabel_->setObjectName(QStringLiteral("sideMuted"));
        aiSettingsStatusLabel_->setWordWrap(true);
        aiVl->addWidget(aiSettingsStatusLabel_);

        vl->addWidget(aiSettingsBody_);

        connect(aiSettingsToggleBtn_, &QPushButton::toggled, this, [this, scroll](bool open) {
            aiSettingsToggleBtn_->setText(open ? QStringLiteral("▾ AI 设置") : QStringLiteral("▸ AI 设置"));
            aiSettingsBody_->setVisible(open);
            if (open) {
                if (!aiSettingsLoaded_) fetchAiSettings(true);
                updateAiProviderUi();
                // Wait for the expanded layout to extend the scroll range.
                QTimer::singleShot(0, scroll, [this, scroll] {
                    if (!aiSettingsBody_->isVisible()) return;
                    body_->updatePanelGeometry();
                    scroll->verticalScrollBar()->setValue(aiSettingsToggleBtn_->y() - 12);
                });
            }
        });
        connect(aiTemplatesToggleBtn_, &QPushButton::toggled, this, [this](bool open) {
            aiTemplatesToggleBtn_->setText(open ? QStringLiteral("▾ 消息模板") : QStringLiteral("▸ 消息模板"));
            aiTemplatesBody_->setVisible(open);
        });
        connect(aiProviderCombo_, &QComboBox::currentIndexChanged, this, [this] {
            if (!syncingAiUi_) updateAiProviderUi();
        });
        connect(aiOpenRouterBtn_, &QPushButton::clicked, this, [this] {
            aiUrlEdit_->setText(QStringLiteral("https://openrouter.ai/api/v1"));
            aiModelEdit_->setText(QStringLiteral("openrouter/free"));
            aiSettingsStatusLabel_->setText(QStringLiteral("填上 OpenRouter 的密钥，再保存。"));
            aiKeyEdit_->setFocus();
        });
        connect(aiCodexModelCombo_, &QComboBox::currentIndexChanged, this, [this] {
            if (syncingAiUi_) return;
            showCodexEfforts(QString{});
            saveCodexSelection();
        });
        connect(aiCodexEffortCombo_, &QComboBox::currentIndexChanged, this, [this] {
            if (syncingAiUi_) return;
            saveCodexSelection();
        });
        connect(aiCodexLoginBtn_, &QPushButton::clicked, this, [this] { startCodexLogin(); });
        connect(aiCodexVerifyBtn_, &QPushButton::clicked, this, [this] {
            if (!codexVerifyUrl_.isEmpty()) QDesktopServices::openUrl(QUrl(codexVerifyUrl_));
        });
        connect(aiSaveSettingsBtn_, &QPushButton::clicked, this, [this] { saveAiSettings(); });

        vl->addStretch(1);
        scroll->setWidget(panel);
        return scroll;
    }

    QWidget *buildSearchPanel() {
        auto *panel = new QWidget(sidebarStack_);
        panel->setObjectName(QStringLiteral("textSidePanel"));
        auto *vl = new QVBoxLayout(panel);
        vl->setContentsMargins(16, 16, 16, 16);
        vl->setSpacing(10);

        vl->addWidget(makeSectionLabel(QStringLiteral("全文搜索"), panel));

        auto *row = new QHBoxLayout();
        row->setSpacing(6);
        searchEdit_ = new QLineEdit(panel);
        searchEdit_->setObjectName(QStringLiteral("sideInput"));
        searchEdit_->setPlaceholderText(QStringLiteral("输入关键词后按回车…"));
        auto *goBtn = new readtrail::WebButton(QStringLiteral("搜索"), panel);
        goBtn->setCursor(Qt::PointingHandCursor);
        row->addWidget(searchEdit_, 1);
        row->addWidget(goBtn);
        vl->addLayout(row);

        searchCountLabel_ = new QLabel(panel);
        searchCountLabel_->setObjectName(QStringLiteral("sideMuted"));
        searchCountLabel_->hide();
        vl->addWidget(searchCountLabel_);

        searchList_ = new QListWidget(panel);
        searchList_->setObjectName(QStringLiteral("sideList"));
        searchList_->setWordWrap(true);
        searchList_->hide();
        vl->addWidget(searchList_, 1);

        auto runSearch = [this] { bridge_.search(searchEdit_->text()); };
        connect(searchEdit_, &QLineEdit::returnPressed, this, runSearch);
        connect(goBtn, &QPushButton::clicked, this, runSearch);
        connect(searchList_, &QListWidget::itemClicked, this, [this](QListWidgetItem *item) {
            if (!item) return;
            bridge_.jumpToSearchHit(item->data(Qt::UserRole).toInt());
        });

        return panel;
    }

    QWidget *buildTocPanel() {
        auto *panel = new QWidget(sidebarStack_);
        panel->setObjectName(QStringLiteral("recordPanel"));
        auto *vl = new QVBoxLayout(panel);
        vl->setContentsMargins(16, 16, 16, 16);
        vl->setSpacing(10);

        auto *chRow = new QHBoxLayout();
        chRow->setSpacing(6);
        prevChBtn_ = new readtrail::WebButton(QStringLiteral("上一章"), panel);
        nextChBtn_ = new readtrail::WebButton(QStringLiteral("下一章"), panel);
        prevChBtn_->setCursor(Qt::PointingHandCursor);
        nextChBtn_->setCursor(Qt::PointingHandCursor);
        chRow->addWidget(prevChBtn_, 1);
        chRow->addWidget(nextChBtn_, 1);
        vl->addLayout(chRow);

        tocEmptyLabel_ = new QLabel(QStringLiteral("此文档没有目录"), panel);
        tocEmptyLabel_->setObjectName(QStringLiteral("sideMuted"));
        tocEmptyLabel_->setAlignment(Qt::AlignCenter);
        vl->addWidget(tocEmptyLabel_);

        tocTree_ = new TocTree(panel);
        vl->addWidget(tocTree_, 1);

        connect(prevChBtn_, &QPushButton::clicked, &bridge_, &TextBridge::prevChapter);
        connect(nextChBtn_, &QPushButton::clicked, &bridge_, &TextBridge::nextChapter);
        connect(tocTree_, &QTreeWidget::itemExpanded, this, [this] {
            QTimer::singleShot(0, body_, &ReaderBody::updatePanelGeometry);
        });
        connect(tocTree_, &QTreeWidget::itemCollapsed, this, [this] {
            QTimer::singleShot(0, body_, &ReaderBody::updatePanelGeometry);
        });
        connect(tocTree_, &QTreeWidget::itemClicked, this, [this](QTreeWidgetItem *item, int) {
            if (!item) return;
            const int ch = item->data(0, Qt::UserRole + 1).toInt();
            const QString anchor = item->data(0, Qt::UserRole + 2).toString();
            const int blk = item->data(0, Qt::UserRole).toInt();
            if (ch >= 0) bridge_.jumpToChapter(ch, anchor);
            else bridge_.jumpToBlock(blk, true);
        });

        return panel;
    }

    QWidget *buildRecordsPanel() {
        auto *panel = new QWidget(sidebarStack_);
        panel->setObjectName(QStringLiteral("recordPanel"));
        auto *vl = new QVBoxLayout(panel);
        vl->setContentsMargins(16, 16, 16, 16);
        vl->setSpacing(10);

        auto *topRow = new QHBoxLayout();
        topRow->setSpacing(6);
        exportMdBtn_ = new readtrail::WebButton(QStringLiteral("导出 Markdown"), panel);
        historyToggleBtn_ = makeChoiceBtn(QStringLiteral("阅读历程"), panel);
        exportMdBtn_->setCursor(Qt::PointingHandCursor);
        exportMdBtn_->setObjectName(QStringLiteral("primaryBtn"));
        topRow->addWidget(exportMdBtn_);
        topRow->addStretch(1);
        topRow->addWidget(historyToggleBtn_);
        vl->addLayout(topRow);

        recordsSubStack_ = new QStackedWidget(panel);

        // Sub-page 0: Notes & highlights
        notesView_ = new QWidget(recordsSubStack_);
        auto *nvl = new QVBoxLayout(notesView_);
        nvl->setContentsMargins(0, 0, 0, 0);
        nvl->setSpacing(8);

        auto *filterRow = new QHBoxLayout();
        filterRow->setSpacing(4);
        auto *filter = new QComboBox(notesView_);
        filter->setAccessibleName(QStringLiteral("筛选笔记和划线"));
        filter->addItems({QStringLiteral("全部"), QStringLiteral("仅笔记"), QStringLiteral("仅划线")});
        auto *newNoteBtn = new readtrail::WebButton(QStringLiteral("+ 笔记"), notesView_);
        auto *bookVocabBtn = new readtrail::WebButton(QStringLiteral("本书单词"), notesView_);
        bookVocabBtn->setObjectName(QStringLiteral("bookVocabBtn"));
        bookVocabBtn->setToolTip(QStringLiteral("打开本书单词本"));
        filterRow->addWidget(filter);
        filterRow->addStretch(1);
        filterRow->addWidget(bookVocabBtn);
        filterRow->addWidget(newNoteBtn);
        connect(bookVocabBtn, &QPushButton::clicked, this, [this] { openVocabBookDialog(true); });
        nvl->addLayout(filterRow);

        notesScroll_ = new QScrollArea(notesView_);
        auto *notesScroll = notesScroll_;
        notesScroll->setWidgetResizable(true);
        notesScroll->setFrameShape(QFrame::NoFrame);
        notesScroll->setSizePolicy(QSizePolicy::Expanding, QSizePolicy::Ignored);
        notesContainer_ = new QWidget(notesScroll);
        notesContainer_->setObjectName(QStringLiteral("recordPanel"));
        notesLayout_ = new QVBoxLayout(notesContainer_);
        notesLayout_->setContentsMargins(0, 0, 8, 0);
        notesLayout_->setSpacing(0);
        notesLayout_->addStretch(1);
        notesScroll->setWidget(notesContainer_);
        nvl->addWidget(notesScroll, 1);

        recordsSubStack_->addWidget(notesView_);

        // Sub-page 1: Reading History Calendar
        historyView_ = new QWidget(recordsSubStack_);
        auto *hvl = new QVBoxLayout(historyView_);
        hvl->setContentsMargins(0, 0, 0, 0);
        hvl->setSpacing(10);

        auto *ymRow = new QHBoxLayout();
        ymRow->setSpacing(6);
        calYearCombo_ = new QComboBox(historyView_);
        calMonthCombo_ = new QComboBox(historyView_);
        const QDate today = QDate::currentDate();
        for (int y = today.year(); y >= today.year() - 2; --y) {
            calYearCombo_->addItem(QStringLiteral("%1 年").arg(y), y);
        }
        for (int m = 1; m <= 12; ++m) {
            calMonthCombo_->addItem(QStringLiteral("%1 月").arg(m), m);
        }
        calYearCombo_->setCurrentIndex(0);
        calMonthCombo_->setCurrentIndex(today.month() - 1);
        ymRow->addWidget(calYearCombo_);
        ymRow->addWidget(calMonthCombo_);
        ymRow->addStretch(1);
        hvl->addLayout(ymRow);

        auto *warning = new QLabel(historyView_);
        warning->setWordWrap(true);
        warning->hide();
        hvl->addWidget(warning);
        connect(&bridge_, &TextBridge::calendarWarning, warning, [this, warning](const QString &message) {
            warning->setText(message);
            warning->setVisible(!message.isEmpty());
            QTimer::singleShot(0, body_, &ReaderBody::updatePanelGeometry);
        });
        calendarGrid_ = new CalendarGrid(historyView_);
        hvl->addWidget(calendarGrid_);

        auto *sessionsToggle = makeRecordDisclosure(QStringLiteral("当前书籍的阅读明细"), historyView_);
        hvl->addWidget(sessionsToggle);
        sessionsList_ = new QListView(historyView_);
        sessionsModel_ = new SessionListModel(sessionsList_);
        sessionsList_->setModel(sessionsModel_);
        sessionsList_->setLayoutMode(QListView::Batched);
        sessionsList_->setObjectName(QStringLiteral("recordSessions"));
        sessionsList_->setSelectionMode(QAbstractItemView::NoSelection);
        sessionsList_->setWordWrap(true);
        sessionsList_->hide();
        hvl->addWidget(sessionsList_);
        hvl->addStretch(1);
        connect(sessionsToggle, &QPushButton::toggled, sessionsList_, [this, hvl](bool open) {
            hvl->setStretch(hvl->count() - 1, open ? 0 : 1);
            hvl->setStretchFactor(sessionsList_, open ? 1 : 0);
            if (open) refreshSessions();
            sessionsList_->setVisible(open);
            if (!open) sessionsModel_->setSessions({}, {});
            QTimer::singleShot(0, body_, &ReaderBody::updatePanelGeometry);
        });

        recordsSubStack_->addWidget(historyView_);
        vl->addWidget(recordsSubStack_, 1);

        connect(exportMdBtn_, &QPushButton::clicked, this, [this] { exportMarkdown(); });
        connect(historyToggleBtn_, &QPushButton::clicked, this, [this](bool checked) {
            recordsSubStack_->setCurrentIndex(checked ? 1 : 0);
            exportMdBtn_->setVisible(!checked);
            body_->updatePanelGeometry();
            historyToggleBtn_->setText(checked ? QStringLiteral("笔记与画线") : QStringLiteral("阅读历程"));
            if (checked) {
                bridge_.fetchCalendarLibrary();
                refreshCalendarUi();
            }
        });

        connect(filter, &QComboBox::currentIndexChanged, this, [this](int mode) {
            noteFilter_ = mode;
            refreshNotesUi();
        });
        connect(newNoteBtn, &QPushButton::clicked, this, [this] {
            openNoteEditorDialog(bridge_.currentBlock(), 0, bridge_.currentBlock(), 0, QString{});
        });

        auto changeMonth = [this] {
            calendarGrid_->clearSelection();
            refreshCalendarUi();
        };
        connect(calYearCombo_, &QComboBox::currentIndexChanged, this, changeMonth);
        connect(calMonthCombo_, &QComboBox::currentIndexChanged, this, changeMonth);

        return panel;
    }

    QWidget *buildAiChatPanel() {
        auto *panel = new QWidget(sidebarStack_);
        panel->setObjectName(QStringLiteral("textSidePanel"));
        auto *vl = new QVBoxLayout(panel);
        vl->setContentsMargins(16, 16, 16, 16);
        vl->setSpacing(10);

        aiChatHeadLabel_ = new QLabel(QStringLiteral("AI 对话"), panel);
        aiChatHeadLabel_->setObjectName(QStringLiteral("sideTitle"));
        vl->addWidget(aiChatHeadLabel_);
        chatVoice_ = new WordVoice(panel);
        vl->addWidget(chatVoice_);

        aiChatExcerptLabel_ = new QLabel(panel);
        aiChatExcerptLabel_->setObjectName(QStringLiteral("noteQuote"));
        aiChatExcerptLabel_->setWordWrap(true);
        aiChatExcerptLabel_->setMaximumHeight(96);
        vl->addWidget(aiChatExcerptLabel_);

        aiChatBrowser_ = new QTextBrowser(panel);
        aiChatBrowser_->setObjectName(QStringLiteral("aiChatBrowser"));
        aiChatBrowser_->setReadOnly(true);
        aiChatBrowser_->setOpenExternalLinks(true);
        aiChatBrowser_->setFrameShape(QFrame::StyledPanel);
        vl->addWidget(aiChatBrowser_, 1);

        aiChatInput_ = new AiChatInputEdit(panel);
        aiChatInput_->setObjectName(QStringLiteral("aiInput"));
        aiChatInput_->setPlaceholderText(QStringLiteral("输入问题，Enter 发送，Shift+Enter 换行"));
        aiChatInput_->setFixedHeight(78);
        aiChatInput_->onSubmit = [this] { handleAiChatSubmit(); };
        vl->addWidget(aiChatInput_);

        auto *btnRow = new QHBoxLayout();
        btnRow->setSpacing(6);
        aiChatSendBtn_ = new readtrail::WebButton(QStringLiteral("发送"), panel);
        aiChatSendBtn_->setObjectName(QStringLiteral("primaryBtn"));
        aiChatSendBtn_->setCursor(Qt::PointingHandCursor);
        aiChatSaveBtn_ = new readtrail::WebButton(QStringLiteral("存为笔记"), panel);
        aiChatSaveBtn_->setCursor(Qt::PointingHandCursor);
        aiChatSaveBtn_->setEnabled(false);
        aiChatEndBtn_ = new readtrail::WebButton(QStringLiteral("结束对话"), panel);
        aiChatEndBtn_->setCursor(Qt::PointingHandCursor);
        btnRow->addWidget(aiChatSendBtn_);
        btnRow->addWidget(aiChatSaveBtn_);
        btnRow->addWidget(aiChatEndBtn_);
        btnRow->addStretch(1);
        vl->addLayout(btnRow);

        aiChatStatusLabel_ = new QLabel(panel);
        aiChatStatusLabel_->setObjectName(QStringLiteral("sideMuted"));
        aiChatStatusLabel_->setWordWrap(true);
        vl->addWidget(aiChatStatusLabel_);

        connect(aiChatSendBtn_, &QPushButton::clicked, this, [this] { handleAiChatSubmit(); });
        connect(aiChatSaveBtn_, &QPushButton::clicked, this, [this] { saveAiChatAsNote(); });
        connect(aiChatEndBtn_, &QPushButton::clicked, this, [this] { endAiChat(); });

        return panel;
    }

    static QLabel *makeSectionLabel(const QString &text, QWidget *parent) {
        auto *lbl = new QLabel(text, parent);
        lbl->setObjectName(QStringLiteral("sideSectionLabel"));
        return lbl;
    }

    static QPushButton *makeChoiceBtn(const QString &text, QWidget *parent) {
        auto *btn = new readtrail::WebButton(text, parent);
        btn->setObjectName(QStringLiteral("choiceBtn"));
        btn->setCheckable(true);
        btn->setCursor(Qt::PointingHandCursor);
        return btn;
    }

    void wireSignals() {
        connect(brandBtn_, &QPushButton::clicked, this, [this] {
            closeSidebar();
            if (onShelfRequested) onShelfRequested();
        });
        connect(backBtn_, &QPushButton::clicked, &bridge_, &TextBridge::goBack);

        connect(settingsToggle_, &QPushButton::clicked, this, [this](bool on) { toggleSidebar(PageSettings, on); });
        connect(searchToggle_, &QPushButton::clicked, this, [this](bool on) { toggleSidebar(PageSearch, on); });
        connect(tocToggle_, &QPushButton::clicked, this, [this](bool on) { toggleSidebar(PageToc, on); });
        connect(recordsToggle_, &QPushButton::clicked, this, [this](bool on) { toggleSidebar(PageRecords, on); });
        connect(aiChatToggle_, &QPushButton::clicked, this, [this](bool on) { toggleSidebar(PageAiChat, on); });

        connect(fontDecBtn_, &QPushButton::clicked, this, [this] { bridge_.adjustFontSize(-2); });
        connect(fontIncBtn_, &QPushButton::clicked, this, [this] { bridge_.adjustFontSize(2); });
        connect(fontResetBtn_, &QPushButton::clicked, &bridge_, &TextBridge::resetFontSize);

        connect(themeAutoBtn_, &QPushButton::clicked, this, [this] { bridge_.setThemeMode(QString{}); });
        connect(themeLightBtn_, &QPushButton::clicked, this, [this] { bridge_.setThemeMode(QStringLiteral("light")); });
        connect(themeDarkBtn_, &QPushButton::clicked, this, [this] { bridge_.setThemeMode(QStringLiteral("dark")); });

        connect(&bridge_, &TextBridge::themeModeChanged, this, [this](const QString &mode) {
            refreshSettingsUi();
            if (onThemeModeChanged) onThemeModeChanged(mode);
        });
        connect(&bridge_, &TextBridge::settingsChanged, this, [this] { refreshSettingsUi(); });
        connect(&bridge_, &TextBridge::documentChanged, this, [this] {
            restorePolishOptions();
            caption_->showCaption(bridge_.bookTitle());
            settingsTitleLabel_->setText(bridge_.bookTitle());
            openNoteGroups_.clear();
            calendarGrid_->clearSelection();
            refreshSettingsUi();
        });
        connect(&bridge_, &TextBridge::positionChanged, this, [this] {
            chrome_->progress->showCaption(bridge_.progressText());
            settingsProgressLabel_->setText(bridge_.progressText());
            if (tocToggle_->isChecked()) tocTree_->showChapter(bridge_.currentChapter());
        });
        connect(&bridge_, &TextBridge::navigationChanged, this, [this] {
            backBtn_->setVisible(bridge_.canGoBack());
            prevChBtn_->setEnabled(bridge_.canPrevChapter());
            nextChBtn_->setEnabled(bridge_.canNextChapter());
        });
        connect(&bridge_, &TextBridge::tocChanged, this, [this] { refreshTocUi(); });
        connect(&bridge_, &TextBridge::notesChanged, this, [this] { refreshNotesUi(); });
        connect(&bridge_, &TextBridge::searchResultsChanged, this, [this] { refreshSearchUi(); });
        connect(&bridge_, &TextBridge::historyChanged, this, [this] {
            if (historyView_->isVisible()) refreshCalendarUi();
        });
        connect(&bridge_, &TextBridge::noteEditorRequested, this,
                [this](int blockIdx, int selStart, int selEnd, const QString &selText) {
                    openNoteEditorDialog(blockIdx, selStart, blockIdx, selEnd, selText);
                });
        connect(&bridge_, &TextBridge::noteEditorRangeRequested, this,
                [this](int startBlock, int startSel, int endBlock, int endSel, const QString &selText) {
                    openNoteEditorDialog(startBlock, startSel, endBlock, endSel, selText);
                });
        connect(&bridge_, &TextBridge::vocabEditorRequested, this,
                [this](int blockIdx, int selStart, int selEnd, const QString &selText) {
                    openVocabEditorDialog(blockIdx, selStart, selEnd, selText);
                });
        connect(&bridge_, &TextBridge::vocabLinkRequested, this,
                [this](const QString &vocabId) {
                    openVocabDetailDialog(vocabId);
                });
        connect(&bridge_, &TextBridge::documentChanged, this, [this] { syncVocabMarks(); });
        bridge_.vocabPreviewProvider = [this](const QString &id) -> QString {
            const auto entry = vocabStore().entryById(id);
            if (!entry) return {};
            const QString def = entry->definition.isEmpty() ? QStringLiteral("（暂无释义）") : entry->definition;
            return entry->term + QStringLiteral("\n") + def;
        };
        bridge_.vocabInfoProvider = [this](const QString &id) -> QVariantMap {
            const auto entry = vocabStore().entryById(id);
            if (!entry) return {};
            return {
                {QStringLiteral("definition"), entry->definition},
                {QStringLiteral("blockIndex"), entry->blockIndex},
                {QStringLiteral("start"), entry->startOffset},
                {QStringLiteral("end"), entry->endOffset},
            };
        };
        connect(&bridge_, &TextBridge::aiActionRequested, this,
                [this](const QString &action, int blockIdx, int selStart, int selEnd, const QString &selText) {
                    startAiChat(action, blockIdx, selStart, selEnd, selText);
                });
        connect(&bridge_, &TextBridge::epubNoteRequested, this,
                [this](const QString &noteText, int targetChapter, const QString &targetAnchor) {
                    QMessageBox box(this);
                    box.setWindowTitle(QStringLiteral("注释"));
                    box.setText(noteText);
                    auto *jumpBtn = box.addButton(QStringLiteral("跳转到注释位置"), QMessageBox::AcceptRole);
                    box.addButton(QStringLiteral("关闭"), QMessageBox::RejectRole);
                    box.exec();
                    if (box.clickedButton() == jumpBtn) {
                        bridge_.jumpToChapter(targetChapter, targetAnchor);
                    }
                });
    }

    void toggleSidebar(SidebarPage page, bool checked) {
        if (!checked) {
            closeSidebar();
            return;
        }
        chrome_->setImmersive(false);
        settingsToggle_->setChecked(page == PageSettings);
        searchToggle_->setChecked(page == PageSearch);
        tocToggle_->setChecked(page == PageToc);
        recordsToggle_->setChecked(page == PageRecords);
        aiChatToggle_->setChecked(page == PageAiChat);
        if (page == PageToc) tocTree_->showChapter(bridge_.currentChapter());
        sidebarStack_->setCurrentIndex(int(page));
        body_->showPanel(sidebar_, QString::number(page),
                         page == PageAiChat && aiChat_ ? aiChat_->anchor : QRect{});
        if (page == PageSettings) {
            if (!aiSettingsLoaded_) fetchAiSettings(false);
        } else if (page == PageSearch) {
            searchEdit_->setFocus();
            searchEdit_->selectAll();
        } else if (page == PageRecords) {
            refreshNotesUi();
            if (historyToggleBtn_->isChecked()) {
                bridge_.fetchCalendarLibrary();
                refreshCalendarUi();
            }
        } else if (page == PageAiChat) {
            aiChatInput_->setFocus();
        }
    }

    void closeSidebar() {
        settingsToggle_->setChecked(false);
        searchToggle_->setChecked(false);
        tocToggle_->setChecked(false);
        recordsToggle_->setChecked(false);
        aiChatToggle_->setChecked(false);
        body_->hidePanel(sidebar_);
    }

    void refreshSettingsUi() {
        syncingUi_ = true;
        settingsTitleLabel_->setText(bridge_.bookTitle());
        settingsProgressLabel_->setText(bridge_.progressText());
        fontSizeLabel_->setText(QStringLiteral("%1 px").arg(bridge_.fontSize()));

        const QString tm = bridge_.themeMode();
        themeAutoBtn_->setChecked(tm.isEmpty());
        themeLightBtn_->setChecked(tm == QStringLiteral("light"));
        themeDarkBtn_->setChecked(tm == QStringLiteral("dark"));

        for (auto *btn : lineHeightBtns_) {
            const double v = btn->property("lineHeightVal").toDouble();
            btn->setChecked(std::abs(v - bridge_.lineHeight()) < 0.05);
        }
        for (auto *btn : fontPresetBtns_) {
            btn->setChecked(btn->property("fontFamilyVal").toString() == bridge_.readingFont());
        }
        fontFamilyCombo_->setCurrentIndex(fontFamilyCombo_->findText(bridge_.readingFont()));

        const QString underlineColor = bridge_.underlineColor();
        customUnderlineColorBtn_->setText(QStringLiteral("自选颜色（%1）").arg(underlineColor));
        for (auto *btn : ulColorBtns_) {
            const QString hex = btn->property("swatchHex").toString();
            const bool active = (hex.compare(underlineColor, Qt::CaseInsensitive) == 0);
            btn->setChecked(active);
            const QString borderCol = active ? bridge_.theme().ink.name() : QStringLiteral("transparent");
            btn->setStyleSheet(QStringLiteral("background:%1;border:2px solid %2;border-radius:0;").arg(hex, borderCol));
        }
        for (auto *btn : widthBtns_) {
            btn->setChecked(btn->property("widthVal").toInt() == bridge_.readingWidth());
        }
        syncingUi_ = false;
    }

    void refreshSearchUi() {
        searchList_->clear();
        const auto &hits = bridge_.searchHits();
        if (searchEdit_->text().trimmed().isEmpty()) {
            searchCountLabel_->clear();
            searchCountLabel_->hide();
            searchList_->hide();
            QTimer::singleShot(0, body_, &ReaderBody::updatePanelGeometry);
            return;
        }
        searchCountLabel_->setText(hits.isEmpty()
                                       ? QStringLiteral("未找到匹配内容")
                                       : QStringLiteral("共找到 %1 处匹配").arg(hits.size()));
        searchCountLabel_->show();
        for (int i = 0; i < int(hits.size()); ++i) {
            const auto &h = hits.at(i);
            auto *item = new QListWidgetItem(
                QStringLiteral("第 %1 段 · %2").arg(h.block + 1).arg(h.preview.simplified()), searchList_);
            item->setData(Qt::UserRole, i);
        }
        searchList_->setVisible(!hits.isEmpty());
        QTimer::singleShot(0, body_, &ReaderBody::updatePanelGeometry);
    }

    void refreshTocUi() {
        const auto &entries = bridge_.tocEntries();
        tocTree_->resetEntries(entries);
        tocTree_->setVisible(!entries.isEmpty());
        tocEmptyLabel_->setVisible(entries.isEmpty());
        if (tocToggle_->isChecked()) tocTree_->showChapter(bridge_.currentChapter());
        QTimer::singleShot(0, body_, &ReaderBody::updatePanelGeometry);
    }

    QPushButton *makeRecordDisclosure(const QString &title, QWidget *parent) {
        auto *button = new QPushButton(parent);
        button->setObjectName(QStringLiteral("recordDisclosure"));
        button->setCursor(Qt::PointingHandCursor);
        button->setCheckable(true);
        button->setText(QStringLiteral("▸  ") + title);
        connect(button, &QPushButton::toggled, button, [button, title](bool open) {
            button->setText((open ? QStringLiteral("▾  ") : QStringLiteral("▸  ")) + title);
        });
        return button;
    }

    QIcon noteRecordIcon(bool underline, bool free, qreal scale) const {
        QPixmap image(qRound(16 * scale), qRound(16 * scale));
        image.setDevicePixelRatio(scale);
        image.fill(Qt::transparent);
        QPainter painter(&image);
        painter.setRenderHint(QPainter::Antialiasing);
        const auto &theme = bridge_.theme();
        painter.setPen(QPen(theme.ink3, 1.3, Qt::SolidLine, Qt::SquareCap, Qt::MiterJoin));
        if (free) {
            painter.drawPolygon(QPolygonF{{2.5, 2.5}, {13.5, 2.5}, {13.5, 9.5}, {9.5, 13.5}, {2.5, 13.5}});
            painter.drawPolyline(QPolygonF{{13.5, 9.5}, {9.5, 9.5}, {9.5, 13.5}});
        } else if (underline) {
            painter.drawPolyline(QPolygonF{{4.5, 10.5}, {8, 2.5}, {11.5, 10.5}});
            painter.drawLine(QPointF(5.8, 7.5), QPointF(10.2, 7.5));
        } else {
            painter.drawPolygon(QPolygonF{{10.5, 2.5}, {13.5, 5.5}, {6, 13}, {3, 13}, {3, 10}});
        }
        painter.setPen(QPen(theme.accent, 1.6, Qt::SolidLine, Qt::SquareCap));
        if (free) painter.drawLine(QPointF(5, 6), QPointF(11, 6));
        else {
            const qreal y = underline ? 13.5 : 14.5;
            painter.drawLine(QPointF(2.5, y), QPointF(13.5, y));
        }
        return QIcon(image);
    }

    void refreshNotesUi() {
        while (notesLayout_->count() > 1) {
            QLayoutItem *child = notesLayout_->takeAt(0);
            if (auto *widget = child->widget()) {
                widget->hide();
                widget->deleteLater();
            }
            delete child;
        }

        QVector<QJsonObject> notes;
        for (const auto &value : bridge_.record().value(QStringLiteral("notes")).toArray()) {
            const auto note = value.toObject();
            const bool isUl = note.value(QStringLiteral("underline")).toBool();
            if (noteFilter_ == 1 && isUl) continue;
            if (noteFilter_ == 2 && !isUl) continue;
            const auto quote = note.value(QStringLiteral("excerpt")).toObject().value(QStringLiteral("text")).toString();
            if (quote.trimmed().isEmpty() && note.value(QStringLiteral("text")).toString().trimmed().isEmpty()) continue;
            notes.append(note);
        }
        auto position = [](const QJsonObject &note) {
            const auto at = note.value(QStringLiteral("at")).toObject();
            return std::pair(at.value(QStringLiteral("offset")).toInt(),
                             at.value(QStringLiteral("block")).toInt());
        };
        std::stable_sort(notes.begin(), notes.end(), [&](const auto &a, const auto &b) {
            return position(a) < position(b);
        });
        QHash<QString, QVBoxLayout *> groups;
        for (const auto &n : notes) {
            const bool isUl = n.value(QStringLiteral("underline")).toBool();
            const QString id = n.value(QStringLiteral("id")).toString();
            const QString noteText = n.value(QStringLiteral("text")).toString();
            const QJsonObject at = n.value(QStringLiteral("at")).toObject();
            const int blk = at.value(QStringLiteral("block")).toInt(0);
            const QString excerpt = n.value(QStringLiteral("excerpt")).toObject().value(QStringLiteral("text")).toString();

            const QString chapter = bridge_.chapterTitleForBlock(blk);
            if (!chapter.isEmpty() && !groups.contains(chapter)) {
                auto *toggle = makeRecordDisclosure(chapter, notesContainer_);
                auto *group = new QWidget(notesContainer_);
                auto *layout = new QVBoxLayout(group);
                layout->setContentsMargins(14, 0, 0, 0);
                layout->setSpacing(0);
                groups.insert(chapter, layout);
                notesLayout_->insertWidget(notesLayout_->count() - 1, toggle);
                notesLayout_->insertWidget(notesLayout_->count() - 1, group);
                toggle->setChecked(openNoteGroups_.contains(chapter));
                group->setVisible(toggle->isChecked());
                connect(toggle, &QPushButton::toggled, group, [this, group, chapter](bool open) {
                    group->setVisible(open);
                    if (open) openNoteGroups_.insert(chapter);
                    else openNoteGroups_.remove(chapter);
                    QTimer::singleShot(0, body_, &ReaderBody::updatePanelGeometry);
                });
            }
            auto *group = groups.value(chapter);
            auto *card = new QFrame(group ? group->parentWidget() : notesContainer_);
            card->setObjectName(QStringLiteral("recordNote"));
            auto *cvl = new QVBoxLayout(card);
            cvl->setContentsMargins(0, 10, 0, 10);
            cvl->setSpacing(6);

            const bool free = n.value(QStringLiteral("free")).isObject();
            const QString kind = free ? QStringLiteral("自由便签")
                : isUl ? QStringLiteral("划线") : QStringLiteral("笔记");
            auto *meta = new QPushButton(card);
            meta->setObjectName(QStringLiteral("recordNoteIcon"));
            meta->setIcon(noteRecordIcon(isUl, free, meta->devicePixelRatioF()));
            meta->setIconSize(QSize(16, 16));
            meta->setCursor(Qt::PointingHandCursor);
            meta->setAccessibleName(kind + QStringLiteral("，跳转到原文"));
            meta->setToolTip(kind + QStringLiteral(" · 点击跳转，右键管理"));
            connect(meta, &QPushButton::clicked, this, [this, blk] {
                closeSidebar();
                bridge_.jumpToBlock(blk, true);
            });
            card->setContextMenuPolicy(Qt::CustomContextMenu);
            connect(card, &QWidget::customContextMenuRequested, this, [this, card, isUl, id, noteText](const QPoint &pos) {
                QMenu menu;
                if (!isUl) {
                    menu.addAction(QStringLiteral("编辑"), this, [this, id, noteText] {
                        openEditNoteDialog(id, noteText);
                    });
                }
                menu.addAction(QStringLiteral("删除"), this, [this, id] { bridge_.deleteNote(id); });
                menu.exec(card->mapToGlobal(pos));
            });
            cvl->addWidget(meta, 0, Qt::AlignLeft);

            if (!excerpt.trimmed().isEmpty()) {
                auto *quote = new QLabel(excerpt, card);
                quote->setObjectName(QStringLiteral("noteQuote"));
                quote->setTextFormat(Qt::PlainText);
                quote->setWordWrap(true);
                cvl->addWidget(quote);
            }
            if (!noteText.trimmed().isEmpty()) {
                auto *body = new QLabel(noteText, card);
                body->setObjectName(QStringLiteral("recordNoteText"));
                body->setTextFormat(Qt::PlainText);
                body->setWordWrap(true);
                cvl->addWidget(body);
            }

            if (group) group->addWidget(card);
            else notesLayout_->insertWidget(notesLayout_->count() - 1, card);
        }

        notesScroll_->setVisible(!notes.isEmpty());
        QTimer::singleShot(0, body_, &ReaderBody::updatePanelGeometry);
    }

    void refreshCalendarUi() {
        const int year = calYearCombo_->currentData().toInt();
        const int month = calMonthCombo_->currentData().toInt();
        calendarGrid_->setMonth(bridge_.buildCalendarMonth(year, month), bridge_.theme());
        if (!sessionsList_->isHidden()) refreshSessions();
        QTimer::singleShot(0, body_, &ReaderBody::updatePanelGeometry);
    }

    void refreshSessions() {
        sessionsModel_->setSessions(bridge_.record().value(QStringLiteral("sessions")).toArray(),
                                    bridge_.liveStartIso());
        QTimer::singleShot(0, body_, &ReaderBody::updatePanelGeometry);
    }

    void bindVocabStore() {
        if (!vocabStore_) return;
        vocabStore_->changed = [this] {
            syncVocabMarks();
            if (onVocabChanged) onVocabChanged();
        };
    }

    void syncVocabMarks() {
        if (!vocabStore_ || bridge_.bookId().isEmpty()) {
            bridge_.updateVocabMarks({});
            return;
        }
        QHash<int, QVector<VocabRange>> marks;
        const auto list = vocabStore_->entriesForBook(bridge_.bookId());
        for (const auto &e : list) {
            if (e.endOffset <= e.startOffset) continue;
            marks[e.blockIndex].append(VocabRange{e.startOffset, e.endOffset, e.id});
        }
        for (auto &vec : marks) {
            std::sort(vec.begin(), vec.end(), [](const VocabRange &a, const VocabRange &b) {
                return a.start < b.start;
            });
        }
        bridge_.updateVocabMarks(marks);
    }

    void requestAiGloss(QWidget *parent, const QString &term, const QString &context,
                        const QString &chapter, QPlainTextEdit *targetEdit,
                        QPushButton *aiBtn, QLabel *statusLabel,
                        QPointer<QNetworkReply> &activeReply) {
        if (activeReply) {
            activeReply->abort();
            activeReply->deleteLater();
            activeReply = nullptr;
            aiBtn->setText(QStringLiteral("AI 释义"));
            statusLabel->setText(QStringLiteral("已取消"));
            return;
        }
        const QString cleanTerm = term.trimmed();
        if (cleanTerm.isEmpty()) {
            statusLabel->setText(QStringLiteral("词条不能为空"));
            return;
        }
        QJsonArray msgs;
        msgs.append(QJsonObject{
            {QStringLiteral("role"), QStringLiteral("user")},
            {QStringLiteral("content"), context.trimmed()}
        });
        QJsonObject body;
        body.insert(QStringLiteral("action"), QStringLiteral("gloss"));
        body.insert(QStringLiteral("book"), bridge_.bookTitle());
        body.insert(QStringLiteral("chapter"), chapter);
        body.insert(QStringLiteral("excerpt"), cleanTerm);
        body.insert(QStringLiteral("messages"), msgs);

        aiBtn->setText(QStringLiteral("停止"));
        statusLabel->setText(QStringLiteral("正在生成释义…"));
        targetEdit->clear();

        QNetworkReply *reply = aiNetwork_.post(
            makeAiRequest(QStringLiteral("chat"), true, 60000),
            QJsonDocument(body).toJson(QJsonDocument::Compact));
        activeReply = reply;
        auto parser = std::make_shared<AiSseParser>();

        connect(reply, &QNetworkReply::readyRead, parent, [reply, targetEdit, statusLabel, parser, &activeReply] {
            if (activeReply != reply) return;
            const auto parsed = parser->feed(reply->readAll());
            if (!parsed.errorText.isEmpty()) statusLabel->setText(parsed.errorText);
            if (!parsed.deltaText.isEmpty()) {
                QTextCursor cursor = targetEdit->textCursor();
                cursor.movePosition(QTextCursor::End);
                cursor.insertText(parsed.deltaText);
                targetEdit->setTextCursor(cursor);
            }
        });
        connect(reply, &QNetworkReply::finished, parent,
                [reply, targetEdit, aiBtn, statusLabel, parser, &activeReply] {
            const bool isCurrent = (activeReply == reply);
            if (isCurrent) activeReply = nullptr;
            const auto err = reply->error();
            const QByteArray tail = (err == QNetworkReply::OperationCanceledError) ? QByteArray{} : reply->readAll();
            reply->deleteLater();
            if (!isCurrent) return;
            aiBtn->setText(QStringLiteral("AI 释义"));
            if (err == QNetworkReply::OperationCanceledError) return;
            if (err != QNetworkReply::NoError) {
                const QString msg = extractApiError(tail, reply->errorString());
                statusLabel->setText(msg.isEmpty() ? QStringLiteral("AI 释义失败") : msg);
                return;
            }
            const auto r1 = parser->feed(tail);
            const auto r2 = parser->flush();
            const QString rest = r1.deltaText + r2.deltaText;
            const QString errText = !r1.errorText.isEmpty() ? r1.errorText : r2.errorText;
            if (!rest.isEmpty()) {
                QTextCursor cursor = targetEdit->textCursor();
                cursor.movePosition(QTextCursor::End);
                cursor.insertText(rest);
                targetEdit->setTextCursor(cursor);
            }
            if (!errText.isEmpty()) {
                statusLabel->setText(errText);
                return;
            }
            statusLabel->setText(targetEdit->toPlainText().trimmed().isEmpty()
                                     ? QStringLiteral("未返回内容，请检查 AI 设置")
                                     : QStringLiteral("已生成，可编辑后保存"));
        });
    }

    void openVocabEditorDialog(int blockIdx, int selStart, int selEnd, const QString &selText) {
        const auto [srcStart, srcEnd] = bridge_.mapSelectionToBlockRange(blockIdx, selStart, selEnd);
        const QString paragraph = bridge_.blockPlainText(blockIdx);
        const QString initialTerm = selText.trimmed().isEmpty()
                                        ? paragraph.mid(srcStart, srcEnd - srcStart).trimmed()
                                        : selText.trimmed();
        const QString context = VocabStore::extractContextSentence(paragraph, srcStart, srcEnd);
        const int chapter = bridge_.blockChapterIndex(blockIdx);
        const QString chapterTitle = bridge_.chapterTitleForBlock(blockIdx);

        QDialog dlg(this);
        dlg.setObjectName(QStringLiteral("vocabEditorDialog"));
        dlg.setWindowTitle(QStringLiteral("添加释义并加入单词本"));
        dlg.resize(480, 380);
        dlg.setStyleSheet(vocabDialogStyle(bridge_.theme()));
        auto *vl = new QVBoxLayout(&dlg);
        vl->setContentsMargins(16, 16, 16, 14);
        vl->setSpacing(8);

        auto *termLabel = new QLabel(QStringLiteral("选中文本（单词 / 词组 / 句子）"), &dlg);
        termLabel->setObjectName(QStringLiteral("vocabSectionLabel"));
        auto *termEdit = new QLineEdit(initialTerm, &dlg);
        termEdit->setObjectName(QStringLiteral("vocabEditorTerm"));

        auto *defHeader = new QHBoxLayout();
        auto *defLabel = new QLabel(QStringLiteral("释义"), &dlg);
        defLabel->setObjectName(QStringLiteral("vocabSectionLabel"));
        auto *statusLabel = new QLabel(&dlg);
        statusLabel->setObjectName(QStringLiteral("vocabMuted"));
        auto *aiBtn = new QPushButton(QStringLiteral("AI 释义"), &dlg);
        aiBtn->setObjectName(QStringLiteral("vocabAiBtn"));
        defHeader->addWidget(defLabel);
        defHeader->addStretch(1);
        defHeader->addWidget(statusLabel);
        defHeader->addWidget(aiBtn);

        auto *defEdit = new QPlainTextEdit(&dlg);
        defEdit->setObjectName(QStringLiteral("vocabEditorDef"));
        useTransientScrollIndicators(defEdit);
        defEdit->setPlaceholderText(QStringLiteral("输入释义，或点击右侧「AI 释义」自动生成…"));

        auto *ctxLabel = new QLabel(QStringLiteral("上下文例句（自动捕获，可修改）"), &dlg);
        ctxLabel->setObjectName(QStringLiteral("vocabSectionLabel"));
        auto *ctxEdit = new QPlainTextEdit(&dlg);
        ctxEdit->setObjectName(QStringLiteral("vocabEditorCtx"));
        ctxEdit->setMaximumHeight(82);
        ctxEdit->setPlainText(context);

        auto *buttons = new QDialogButtonBox(QDialogButtonBox::Cancel, &dlg);
        if (auto *cancelBtn = buttons->button(QDialogButtonBox::Cancel)) {
            cancelBtn->setText(QStringLiteral("取消"));
        }
        auto *saveBtn = buttons->addButton(QStringLiteral("保存并加入单词本"), QDialogButtonBox::AcceptRole);
        saveBtn->setObjectName(QStringLiteral("primaryBtn"));
        saveBtn->setDefault(true);
        connect(buttons, &QDialogButtonBox::accepted, &dlg, &QDialog::accept);
        connect(buttons, &QDialogButtonBox::rejected, &dlg, &QDialog::reject);

        vl->addWidget(termLabel);
        vl->addWidget(termEdit);
        auto *voice = new WordVoice(&dlg);
        voice->setWord(termEdit->text());
        connect(termEdit, &QLineEdit::textEdited, voice, &WordVoice::setWord);
        vl->addWidget(voice);
        vl->addLayout(defHeader);
        vl->addWidget(defEdit, 1);
        vl->addWidget(ctxLabel);
        vl->addWidget(ctxEdit);
        vl->addWidget(buttons);

        QPointer<QNetworkReply> activeReply;
        connect(aiBtn, &QPushButton::clicked, &dlg, [&] {
            requestAiGloss(&dlg, termEdit->text(), ctxEdit->toPlainText(),
                           chapterTitle, defEdit, aiBtn, statusLabel, activeReply);
        });
        const auto gloss = wordGloss(initialTerm);
        if (!gloss.isEmpty()) {
            defEdit->setPlainText(gloss);
            statusLabel->setText(QStringLiteral("本地词典"));
            connect(termEdit, &QLineEdit::textEdited, &dlg, [=] {
                if (defEdit->toPlainText() == gloss) {
                    defEdit->clear();
                    statusLabel->clear();
                }
            });
        }
        defEdit->setFocus();

        const int result = dlg.exec();
        if (activeReply) {
            activeReply->abort();
            activeReply->deleteLater();
            activeReply = nullptr;
        }
        if (result == QDialog::Accepted) {
            const QString term = termEdit->text().trimmed();
            if (term.isEmpty()) return;
            VocabEntry entry;
            entry.bookId = bridge_.bookId();
            entry.bookTitle = bridge_.bookTitle();
            entry.blockIndex = blockIdx;
            entry.startOffset = srcStart;
            entry.endOffset = srcEnd;
            entry.docStart = bridge_.blockDocOffset(blockIdx) + srcStart;
            entry.docEnd = bridge_.blockDocOffset(blockIdx) + srcEnd;
            entry.chapter = chapter;
            entry.term = term;
            entry.definition = defEdit->toPlainText().trimmed();
            entry.context = ctxEdit->toPlainText().trimmed();
            vocabStore().addEntry(std::move(entry));
        }
    }

    void openVocabDetailDialog(const QString &vocabId) {
        const auto existing = vocabStore().entryById(vocabId);
        if (!existing) return;
        const QString chapterTitle = bridge_.chapterTitleForBlock(existing->blockIndex);

        QDialog dlg(this);
        dlg.setObjectName(QStringLiteral("vocabDetailDialog"));
        dlg.setWindowTitle(QStringLiteral("释义详情"));
        dlg.resize(480, 400);
        dlg.setStyleSheet(vocabDialogStyle(bridge_.theme()));
        auto *vl = new QVBoxLayout(&dlg);
        vl->setContentsMargins(16, 16, 16, 14);
        vl->setSpacing(8);

        auto *termLabel = new QLabel(QStringLiteral("词条"), &dlg);
        termLabel->setObjectName(QStringLiteral("vocabSectionLabel"));
        auto *termEdit = new QLineEdit(existing->term, &dlg);

        auto *defHeader = new QHBoxLayout();
        auto *defLabel = new QLabel(QStringLiteral("释义"), &dlg);
        defLabel->setObjectName(QStringLiteral("vocabSectionLabel"));
        auto *statusLabel = new QLabel(&dlg);
        statusLabel->setObjectName(QStringLiteral("vocabMuted"));
        auto *aiBtn = new QPushButton(QStringLiteral("AI 释义"), &dlg);
        defHeader->addWidget(defLabel);
        defHeader->addStretch(1);
        defHeader->addWidget(statusLabel);
        defHeader->addWidget(aiBtn);

        auto *defEdit = new QPlainTextEdit(&dlg);
        useTransientScrollIndicators(defEdit);
        defEdit->setPlainText(existing->definition);

        auto *ctxLabel = new QLabel(QStringLiteral("上下文例句"), &dlg);
        ctxLabel->setObjectName(QStringLiteral("vocabSectionLabel"));
        auto *ctxEdit = new QPlainTextEdit(&dlg);
        ctxEdit->setMaximumHeight(82);
        ctxEdit->setPlainText(existing->context);

        auto *masteredCheck = new QCheckBox(QStringLiteral("已掌握"), &dlg);
        masteredCheck->setChecked(existing->mastered);

        auto *actionRow = new QHBoxLayout();
        auto *deleteBtn = new QPushButton(QStringLiteral("删除"), &dlg);
        deleteBtn->setObjectName(QStringLiteral("dangerBtn"));
        auto *bookBtn = new QPushButton(QStringLiteral("打开单词本"), &dlg);
        auto *saveBtn = new QPushButton(QStringLiteral("保存"), &dlg);
        saveBtn->setObjectName(QStringLiteral("primaryBtn"));
        saveBtn->setDefault(true);
        auto *cancelBtn = new QPushButton(QStringLiteral("取消"), &dlg);
        actionRow->addWidget(deleteBtn);
        actionRow->addWidget(bookBtn);
        actionRow->addStretch(1);
        actionRow->addWidget(cancelBtn);
        actionRow->addWidget(saveBtn);

        vl->addWidget(termLabel);
        vl->addWidget(termEdit);
        auto *voice = new WordVoice(&dlg);
        voice->setWord(termEdit->text());
        connect(termEdit, &QLineEdit::textEdited, voice, &WordVoice::setWord);
        vl->addWidget(voice);
        vl->addLayout(defHeader);
        vl->addWidget(defEdit, 1);
        vl->addWidget(ctxLabel);
        vl->addWidget(ctxEdit);
        vl->addWidget(masteredCheck);
        vl->addLayout(actionRow);

        QPointer<QNetworkReply> activeReply;
        connect(aiBtn, &QPushButton::clicked, &dlg, [&] {
            requestAiGloss(&dlg, termEdit->text(), ctxEdit->toPlainText(),
                           chapterTitle, defEdit, aiBtn, statusLabel, activeReply);
        });
        connect(deleteBtn, &QPushButton::clicked, &dlg, [&] {
            if (activeReply) { activeReply->abort(); activeReply->deleteLater(); activeReply = nullptr; }
            vocabStore().removeEntry(vocabId);
            dlg.reject();
        });
        connect(bookBtn, &QPushButton::clicked, &dlg, [&] {
            if (activeReply) { activeReply->abort(); activeReply->deleteLater(); activeReply = nullptr; }
            dlg.reject();
            openVocabBookDialog(true);
        });
        connect(cancelBtn, &QPushButton::clicked, &dlg, &QDialog::reject);
        connect(saveBtn, &QPushButton::clicked, &dlg, &QDialog::accept);

        const int result = dlg.exec();
        if (activeReply) {
            activeReply->abort();
            activeReply->deleteLater();
            activeReply = nullptr;
        }
        if (result == QDialog::Accepted) {
            const QString term = termEdit->text().trimmed();
            if (!term.isEmpty()) {
                vocabStore().updateEntry(vocabId, term, defEdit->toPlainText(), ctxEdit->toPlainText(),
                                         masteredCheck->isChecked());
            }
        }
    }

    void openNoteEditorDialog(int startBlock, int startSel, int endBlock, int endSel, const QString &selText) {
        QDialog dlg(this);
        dlg.setWindowTitle(QStringLiteral("添加笔记"));
        dlg.resize(420, 260);
        auto *vl = new QVBoxLayout(&dlg);
        if (!selText.isEmpty()) {
            auto *quote = new QLabel(selText, &dlg);
            quote->setObjectName(QStringLiteral("noteQuote"));
            quote->setWordWrap(true);
            quote->setMaximumHeight(84);
            vl->addWidget(quote);
        }
        auto *editor = new QPlainTextEdit(&dlg);
        useTransientScrollIndicators(editor);
        editor->setPlaceholderText(QStringLiteral("写下你的想法…"));
        vl->addWidget(editor, 1);

        auto *buttons = new QDialogButtonBox(QDialogButtonBox::Save | QDialogButtonBox::Cancel, &dlg);
        connect(buttons, &QDialogButtonBox::accepted, &dlg, &QDialog::accept);
        connect(buttons, &QDialogButtonBox::rejected, &dlg, &QDialog::reject);
        vl->addWidget(buttons);

        if (dlg.exec() == QDialog::Accepted) {
            const QString body = editor->toPlainText().trimmed();
            if (!body.isEmpty()) {
                bridge_.addNoteRange(startBlock, startSel, endBlock, endSel, selText, body);
            }
        }
    }

    void openEditNoteDialog(const QString &noteId, const QString &currentText) {
        QDialog dlg(this);
        dlg.setWindowTitle(QStringLiteral("编辑笔记"));
        dlg.resize(420, 240);
        auto *vl = new QVBoxLayout(&dlg);
        auto *editor = new QPlainTextEdit(&dlg);
        useTransientScrollIndicators(editor);
        editor->setPlainText(currentText);
        vl->addWidget(editor, 1);

        auto *buttons = new QDialogButtonBox(QDialogButtonBox::Save | QDialogButtonBox::Cancel, &dlg);
        connect(buttons, &QDialogButtonBox::accepted, &dlg, &QDialog::accept);
        connect(buttons, &QDialogButtonBox::rejected, &dlg, &QDialog::reject);
        vl->addWidget(buttons);

        if (dlg.exec() == QDialog::Accepted) {
            const QString updated = editor->toPlainText().trimmed();
            if (!updated.isEmpty()) {
                bridge_.editNote(noteId, updated);
            }
        }
    }

    void exportMarkdown() {
        const QString md = bridge_.buildExportMarkdown();
        QString defaultDir = QStandardPaths::writableLocation(QStandardPaths::DownloadLocation);
        if (defaultDir.isEmpty()) defaultDir = QDir::homePath();
        const QString defaultPath = QDir(defaultDir).filePath(bridge_.bookTitle() + QStringLiteral(".reading.md"));
        const QString savePath = QFileDialog::getSaveFileName(
            this, QStringLiteral("导出阅读记录"), defaultPath, QStringLiteral("Markdown (*.md);;所有文件 (*)"));
        if (savePath.isEmpty()) return;

        QFile out(savePath);
        if (!out.open(QIODevice::WriteOnly | QIODevice::Truncate | QIODevice::Text)) {
            QMessageBox::warning(this, QStringLiteral("阅迹"), QStringLiteral("无法写入导出文件。"));
            return;
        }
        out.write(md.toUtf8());
        out.close();
    }

    QString polishKey() const {
        return QStringLiteral("polish/") + QString::fromLatin1(QUrl::toPercentEncoding(bridge_.bookId())) + '/';
    }

    QString polishProvider() const {
        return polishConfig_.value("provider").toString("api");
    }

    QString polishModelKey() const {
        return polishKey() + "model/" + polishProvider();
    }

    QString defaultPolishModel() const {
        return polishConfig_.value(polishProvider() == "codex" ? "codexModel" : "model").toString();
    }

    QString choosePolishModel(bool book) {
        const QString follow = QStringLiteral("跟随 AI 设置");
        const QString legacy = QStringLiteral("旧版缓存（只读）");
        QStringList choices;
        if (book) choices << follow;
        choices << defaultPolishModel();
        if (polishProvider() == "codex")
            for (const auto &m : codexModels_) choices << m.id;
        QSettings settings("readtrail", "desktop");
        choices << settings.value(polishModelKey() + "-recent").toStringList();
        choices.removeAll(QString{});
        choices.removeDuplicates();
        if (book) choices << legacy;
        bool ok = false;
        const auto name = QInputDialog::getItem(this, book ? "本书润色模型" : "仅润色本段",
            "选择或输入当前接入方式支持的模型 ID", choices, 0, true, &ok).trimmed();
        if (!ok || name.isEmpty()) return {};
        if (name == follow) return QStringLiteral("");
        if (name == legacy) return QStringLiteral("@legacy");
        auto recent = settings.value(polishModelKey() + "-recent").toStringList();
        recent.removeAll(name);
        recent.prepend(name);
        settings.setValue(polishModelKey() + "-recent", recent.mid(0, 12));
        return name;
    }

    struct DraftProfile { QString id, label; QJsonObject options; };
    DraftProfile draftProfile(QString model) const {
        if (model == "@legacy") return {"legacy", "旧版缓存（只读）", {}};
        if (model.isEmpty()) model = defaultPolishModel();
        const QString version = polishConfig_.value("polishVersion").toString();
        const QString provider = polishProvider();
        const QString effort = provider == "codex" && model == defaultPolishModel()
            ? polishConfig_.value("codexEffort").toString() : QString{};
        QJsonObject options{{"provider", provider}, {"model", model}, {"effort", effort}, {"version", version}};
        auto identity = options;
        if (provider == "api") identity.insert("url", polishConfig_.value("url"));
        const QString id = QCryptographicHash::hash(QJsonDocument(identity).toJson(QJsonDocument::Compact),
                                                     QCryptographicHash::Sha256).toHex();
        const auto label = provider + " · " + (model.isEmpty() ? QStringLiteral("自动") : model)
            + (effort.isEmpty() ? QString{} : " · " + effort) + " · 提示词 " + version.left(8);
        return {id, label, options};
    }

    void selectProfile() {
        if (!polishActive_ || polishConfig_.isEmpty()) return;
        QSettings settings("readtrail", "desktop");
        const auto key = polishKey();
        const auto prior = settings.value(key + "lastProfile").toString();
        if (prior.isEmpty() && !settings.contains(polishModelKey())) {
            const auto hash = QCryptographicHash::hash(bridge_.bookId().toUtf8(), QCryptographicHash::Sha256).toHex();
            const QDir old(QStandardPaths::writableLocation(QStandardPaths::AppLocalDataLocation)
                           + "/polish/v1/" + QString::fromLatin1(hash));
            if (old.exists() && !old.isEmpty()) settings.setValue(polishModelKey(), "@legacy");
        }
        const auto choice = settings.value(polishModelKey()).toString();
        const auto profile = draftProfile(choice);
        if (profile.id != "legacy" && polishConfig_.value("polishVersion").toString().isEmpty()) {
            polish_.reset();
            profileId_.clear();
            bridge_.refreshPolish();
            polishStatus_->setText("请重启 Reader 本地服务以启用多版本润色。");
            return;
        }
        if ((!prior.isEmpty() && prior != profile.id) || (prior.isEmpty() && polishScope_->currentIndex() >= 2)) {
            const QSignalBlocker guard(polishScope_);
            polishScope_->setCurrentIndex(0);
            settings.setValue(key + "scope", 0);
        }
        settings.setValue(key + "lastProfile", profile.id);
        profileId_ = profile.id;
        profileLabel_ = profile.label;
        profileOptions_ = profile.options;
        polish_.setProfile(profileId_, profileLabel_, profileOptions_);
        const auto title = (choice.isEmpty() ? QStringLiteral("本书模型 · 跟随设置 · ") : QStringLiteral("本书模型 · ")) + profileLabel_;
        polishModel_->setText(polishModel_->fontMetrics().elidedText(title, Qt::ElideRight, 245));
        polishModel_->setToolTip(title);
        polishProgress_->setText(profile.id == "legacy" ? "旧稿未记录模型。点击本书模型可启用新版润色。" : QString{});
        bridge_.refreshPolish();
        updatePolish();
    }

    void handlePolishAction(int row, const QString &action) {
        if (profileId_.isEmpty() || polishFirst_ < 0) return;
        if (action == "compare") {
            const auto versions = polish_.versions(row);
            if (versions.isEmpty()) {
                QMessageBox::information(this, "润色版本", "本段暂无已保存的润色稿。");
                return;
            }
            QDialog dlg(this);
            dlg.setWindowTitle("对比与恢复润色版本");
            dlg.resize(840, 520);
            auto *layout = new QVBoxLayout(&dlg);
            auto *columns = new QHBoxLayout;
            layout->addLayout(columns);
            const auto original = bridge_.model().blocks().at(row).text;
            auto addColumn = [&](int index) {
                auto *col = new QVBoxLayout;
                columns->addLayout(col, 1);
                auto *list = new QComboBox(&dlg);
                list->setMinimumWidth(0);
                list->setSizeAdjustPolicy(QComboBox::AdjustToMinimumContentsLengthWithIcon);
                list->addItem("原文");
                for (const auto &v : versions) list->addItem(v.first);
                auto *view = new QPlainTextEdit(&dlg);
                view->setReadOnly(true);
                col->addWidget(list);
                col->addWidget(view);
                connect(list, &QComboBox::currentIndexChanged, view, [&, view](int i) {
                    view->setPlainText(i > 0 ? versions.at(i-1).second : original);
                });
                view->setPlainText(original);
                list->setCurrentIndex(index);
                return list;
            };
            addColumn(versions.size() > 1 ? 2 : 0);
            auto *right = addColumn(1);
            auto *buttons = new QDialogButtonBox(QDialogButtonBox::Cancel, &dlg);
            auto *restore = buttons->addButton("使用右侧润色稿", QDialogButtonBox::AcceptRole);
            restore->setEnabled(profileId_ != "legacy");
            connect(right, &QComboBox::currentIndexChanged, restore, [this, restore](int i) {
                restore->setEnabled(i > 0 && profileId_ != "legacy");
            });
            connect(buttons, &QDialogButtonBox::accepted, &dlg, &QDialog::accept);
            connect(buttons, &QDialogButtonBox::rejected, &dlg, &QDialog::reject);
            layout->addWidget(buttons);
            if (dlg.exec() == QDialog::Accepted) {
                const auto latest = polish_.versions(row);
                const int index = latest.indexOf(versions.at(right->currentIndex()-1));
                if (index >= 0) polish_.restore(row, index);
            }
            return;
        }
        if (!aiConfigured_ || profileId_ == "legacy") {
            QMessageBox::information(this, "润色模型", "请先在阅读设置中选择可用的润色模型。");
            return;
        }
        if (action == "other") {
            const auto model = choosePolishModel(false);
            if (model.isEmpty()) return;
            const auto p = draftProfile(model);
            polish_.regenerate(row, p.id, p.label, p.options);
        } else if (action == "retry") {
            polish_.regenerate(row, profileId_, profileLabel_, profileOptions_);
        }
    }

    void restorePolishOptions() {
        polishActive_ = bridge_.blockCount() > 0 && !bridge_.bookId().isEmpty();
        polishFirst_ = polishLast_ = -1;
        profileId_.clear();
        polishProgress_->clear();
        polish_.reset();
        polishStatus_->clear();
        const QSignalBlocker modeGuard(polishMode_), scopeGuard(polishScope_);
        QSettings settings(QStringLiteral("readtrail"), QStringLiteral("desktop"));
        const auto key = polishKey();
        polishMode_->setCurrentIndex(polishActive_ ? settings.value(key + "mode", 0).toInt() : 0);
        polishScope_->setCurrentIndex(settings.value(key + "scope", 1).toInt());
        selectProfile();
        bridge_.setPolishMode(polishMode_->currentIndex());
        bridge_.refreshPolish();
    }

    void savePolishOptions() {
        if (!polishActive_) return;
        QSettings settings(QStringLiteral("readtrail"), QStringLiteral("desktop"));
        const auto key = polishKey();
        settings.setValue(key + "mode", polishMode_->currentIndex());
        settings.setValue(key + "scope", polishScope_->currentIndex());
        if (!bridge_.polishMode()) polishFirst_ = polishLast_ = -1;
        bridge_.setPolishMode(polishMode_->currentIndex());
        if (!bridge_.polishMode()) {
            polish_.pause();
            polishStatus_->clear();
        } else {
            updatePolish();
        }
    }

    void updatePolish() {
        if (!polishActive_ || profileId_.isEmpty() || !bridge_.polishMode() || polishFirst_ < 0) return;
        polish_.update(bridge_, polishFirst_, polishLast_, polishScope_->currentIndex(), aiConfigured_ && profileId_ != "legacy");
        polishProgress_->setText(polish_.progress());
    }

    // --- AI Settings & Streaming Chat ---

    QNetworkRequest makeAiRequest(const QString &apiPath, bool jsonContentType = false, int timeoutMs = 20000) const {
        const QUrl &orig = bridge_.origin();
        QNetworkRequest req(orig.resolved(QUrl(QStringLiteral("/api/ai/") + apiPath)));
        if (!orig.isEmpty()) {
            const QByteArray originHdr = (orig.scheme() + QStringLiteral("://") + orig.authority()).toUtf8();
            req.setRawHeader(QByteArrayLiteral("Origin"), originHdr);
        }
        req.setRawHeader(QByteArrayLiteral("Cache-Control"), QByteArrayLiteral("no-store"));
        if (jsonContentType) {
            req.setHeader(QNetworkRequest::ContentTypeHeader, QByteArrayLiteral("application/json"));
        }
        req.setTransferTimeout(timeoutMs);
        return req;
    }

    static QString extractApiError(const QByteArray &payload, const QString &fallback) {
        const QJsonDocument doc = QJsonDocument::fromJson(payload);
        if (doc.isObject()) {
            const QString msg = doc.object().value(QStringLiteral("error")).toString();
            if (!msg.isEmpty()) return msg;
        }
        return fallback;
    }

    void cancelReply(QPointer<QNetworkReply> &slot) {
        if (!slot) return;
        QNetworkReply *r = slot;
        slot = nullptr;
        r->disconnect(this);
        r->abort();
        r->deleteLater();
    }

    void cancelAiRequests() {
        abortAiChatReply();
        stopCodexLoginPolling();
        cancelReply(activeAiSettingsReply_);
        cancelReply(activeCodexModelsReply_);
        cancelReply(activeCodexStatusReply_);
        cancelReply(activeCodexLoginReply_);
    }

    void fetchAiSettings(bool reportError) {
        if (bridge_.origin().isEmpty()) return;
        cancelReply(activeAiSettingsReply_);
        auto *reply = aiNetwork_.get(makeAiRequest(QStringLiteral("settings"), false, 15000));
        activeAiSettingsReply_ = reply;
        connect(reply, &QNetworkReply::finished, this, [this, reply, reportError] {
            if (activeAiSettingsReply_ == reply) activeAiSettingsReply_ = nullptr;
            const auto err = reply->error();
            if (err == QNetworkReply::OperationCanceledError) {
                reply->deleteLater();
                return;
            }
            const int status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
            const QByteArray payload = reply->readAll();
            reply->deleteLater();
            if (err != QNetworkReply::NoError || status >= 400) {
                if (reportError) {
                    aiSettingsStatusLabel_->setText(extractApiError(payload, QStringLiteral("AI 请求失败。")));
                }
                return;
            }
            const QJsonDocument doc = QJsonDocument::fromJson(payload);
            if (!doc.isObject()) return;
            applyAiSettingsJson(doc.object());
            aiSettingsLoaded_ = true;
        });
    }

    void applyAiSettingsJson(const QJsonObject &obj) {
        syncingAiUi_ = true;
        const QString provider = (obj.value(QStringLiteral("provider")).toString() == QStringLiteral("codex"))
                                     ? QStringLiteral("codex")
                                     : QStringLiteral("api");
        const int provIdx = aiProviderCombo_->findData(provider);
        if (provIdx >= 0) aiProviderCombo_->setCurrentIndex(provIdx);

        aiUrlEdit_->setText(obj.value(QStringLiteral("url")).toString());
        aiModelEdit_->setText(obj.value(QStringLiteral("model")).toString());
        aiKeyEdit_->clear();
        aiKeyEdit_->setPlaceholderText(obj.value(QStringLiteral("hasKey")).toBool() ? QStringLiteral("已保存") : QString{});

        const QString savedCodexModel = obj.value(QStringLiteral("codexModel")).toString();
        const QString savedCodexEffort = obj.value(QStringLiteral("codexEffort")).toString();
        showCodexModel(savedCodexModel, savedCodexEffort);

        const QJsonObject prompts = obj.value(QStringLiteral("prompts")).toObject();
        aiPromptAskEdit_->setPlainText(prompts.value(QStringLiteral("ask")).toString());
        aiPromptTranslateEdit_->setPlainText(prompts.value(QStringLiteral("translate")).toString());

        const QJsonObject templates = obj.value(QStringLiteral("templates")).toObject();
        aiTemplateAskEdit_->setPlainText(templates.value(QStringLiteral("ask")).toString());
        aiTemplateTranslateEdit_->setPlainText(templates.value(QStringLiteral("translate")).toString());

        polishConfig_ = obj;
        aiConfigured_ = obj.value(QStringLiteral("configured")).toBool();
        selectProfile();
        syncingAiUi_ = false;
        updateAiProviderUi();
    }

    void updateAiProviderUi() {
        const bool useCodex = (aiProviderCombo_->currentData().toString() == QStringLiteral("codex"));
        aiApiFieldsWidget_->setVisible(!useCodex);
        aiCodexFieldsWidget_->setVisible(useCodex);
        aiUrlEdit_->setEnabled(!useCodex);
        if (useCodex && !aiSettingsBody_->isHidden()) {
            loadCodexModels();
            refreshCodexStatus();
        }
    }

    void showCodexEfforts(const QString &effort) {
        const bool prevSync = syncingAiUi_;
        syncingAiUi_ = true;
        const QString selectedModel = aiCodexModelCombo_->currentData().toString();
        QStringList efforts;
        for (const auto &m : codexModels_) {
            if (m.id == selectedModel) {
                efforts = m.efforts;
                break;
            }
        }
        if (efforts.isEmpty() && !selectedModel.isEmpty() && !effort.isEmpty()) {
            efforts.append(effort);
        }
        aiCodexEffortCombo_->clear();
        aiCodexEffortCombo_->addItem(QStringLiteral("模型默认"), QString{});
        for (const QString &val : efforts) {
            aiCodexEffortCombo_->addItem(val, val);
        }
        const int idx = efforts.contains(effort) ? aiCodexEffortCombo_->findData(effort) : 0;
        aiCodexEffortCombo_->setCurrentIndex(std::max(0, idx));
        aiCodexEffortCombo_->setEnabled(!efforts.isEmpty());
        syncingAiUi_ = prevSync;
    }

    void showCodexModel(const QString &model, const QString &effort) {
        const bool prevSync = syncingAiUi_;
        syncingAiUi_ = true;
        aiCodexModelCombo_->clear();
        aiCodexModelCombo_->addItem(QStringLiteral("自动选择"), QString{});
        bool found = model.isEmpty();
        for (const auto &m : codexModels_) {
            aiCodexModelCombo_->addItem(m.name, m.id);
            if (m.id == model) found = true;
        }
        if (!model.isEmpty() && !found) {
            aiCodexModelCombo_->addItem(model + QStringLiteral("（已保存）"), model);
        }
        const int idx = aiCodexModelCombo_->findData(model);
        aiCodexModelCombo_->setCurrentIndex(std::max(0, idx));
        showCodexEfforts(effort);
        syncingAiUi_ = prevSync;
    }

    void loadCodexModels() {
        if (codexModelsLoaded_ || activeCodexModelsReply_ || bridge_.origin().isEmpty()) return;
        aiCodexModelStatusLabel_->setText(QStringLiteral("正在加载 Codex 模型…"));
        aiCodexModelStatusLabel_->show();
        auto *reply = aiNetwork_.get(makeAiRequest(QStringLiteral("codex-models"), false, 15000));
        activeCodexModelsReply_ = reply;
        connect(reply, &QNetworkReply::finished, this, [this, reply] {
            if (activeCodexModelsReply_ == reply) activeCodexModelsReply_ = nullptr;
            const auto err = reply->error();
            if (err == QNetworkReply::OperationCanceledError) {
                reply->deleteLater();
                return;
            }
            const int status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
            const QByteArray payload = reply->readAll();
            reply->deleteLater();
            if (status == 404) {
                aiCodexModelStatusLabel_->setText(QStringLiteral("请重启 Reader 服务并刷新页面，以加载 Codex 模型列表。"));
                return;
            }
            if (err != QNetworkReply::NoError || status >= 400) {
                aiCodexModelStatusLabel_->setText(extractApiError(payload, QStringLiteral("无法读取 Codex 模型列表。")));
                return;
            }
            const QJsonDocument doc = QJsonDocument::fromJson(payload);
            if (!doc.isArray()) {
                aiCodexModelStatusLabel_->setText(QStringLiteral("无法读取 Codex 模型列表。"));
                return;
            }
            codexModels_.clear();
            for (const auto &val : doc.array()) {
                const QJsonObject m = val.toObject();
                CodexModelItem item;
                item.id = m.value(QStringLiteral("id")).toString();
                item.name = m.value(QStringLiteral("name")).toString();
                if (item.name.isEmpty()) item.name = item.id;
                for (const auto &e : m.value(QStringLiteral("efforts")).toArray()) {
                    const QString s = e.toString();
                    if (!s.isEmpty()) item.efforts.append(s);
                }
                if (!item.id.isEmpty()) codexModels_.append(std::move(item));
            }
            codexModelsLoaded_ = true;
            const QString curModel = aiCodexModelCombo_->currentData().toString();
            const QString curEffort = aiCodexEffortCombo_->currentData().toString();
            showCodexModel(curModel, curEffort);
            aiCodexModelStatusLabel_->hide();
        });
    }

    void refreshCodexStatus() {
        if (codexLoginPolling_ || activeCodexStatusReply_ || bridge_.origin().isEmpty()) return;
        aiCodexLoginBtn_->setEnabled(false);
        auto *reply = aiNetwork_.get(makeAiRequest(QStringLiteral("codex-status"), false, 15000));
        activeCodexStatusReply_ = reply;
        connect(reply, &QNetworkReply::finished, this, [this, reply] {
            if (activeCodexStatusReply_ == reply) activeCodexStatusReply_ = nullptr;
            const auto err = reply->error();
            if (err == QNetworkReply::OperationCanceledError) {
                reply->deleteLater();
                return;
            }
            const int status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
            const QByteArray payload = reply->readAll();
            reply->deleteLater();
            if (!codexLoginPolling_) aiCodexLoginBtn_->setEnabled(true);
            if (err != QNetworkReply::NoError || status >= 400) return;
            const QJsonDocument doc = QJsonDocument::fromJson(payload);
            if (doc.isObject()) {
                const bool signedIn = doc.object().value(QStringLiteral("signedIn")).toBool();
                aiCodexLoginBtn_->setText(signedIn ? QStringLiteral("切换账号") : QStringLiteral("登录 ChatGPT"));
            }
        });
    }

    void stopCodexLoginPolling() {
        codexLoginPolling_ = false;
        codexPollTimer_.stop();
        codexVerifyUrl_.clear();
        codexOpenedUrl_.clear();
        if (aiCodexVerifyBtn_) aiCodexVerifyBtn_->hide();
        if (aiCodexLoginBtn_) aiCodexLoginBtn_->setEnabled(true);
    }

    void startCodexLogin() {
        if (bridge_.origin().isEmpty() || codexLoginPolling_) return;
        codexLoginPolling_ = true;
        codexVerifyUrl_.clear();
        codexOpenedUrl_.clear();
        aiCodexLoginBtn_->setEnabled(false);
        aiCodexVerifyBtn_->hide();
        aiCodexLoginStatusLabel_->setText(QStringLiteral("正在请求设备授权…"));
        cancelReply(activeCodexLoginReply_);
        auto *reply = aiNetwork_.post(makeAiRequest(QStringLiteral("codex-login"), false, 15000), QByteArray{});
        activeCodexLoginReply_ = reply;
        connect(reply, &QNetworkReply::finished, this, [this, reply] {
            handleCodexLoginReply(reply);
        });
    }

    void pollCodexLogin() {
        if (!codexLoginPolling_ || bridge_.origin().isEmpty()) return;
        cancelReply(activeCodexLoginReply_);
        auto *reply = aiNetwork_.get(makeAiRequest(QStringLiteral("codex-login"), false, 15000));
        activeCodexLoginReply_ = reply;
        connect(reply, &QNetworkReply::finished, this, [this, reply] {
            handleCodexLoginReply(reply);
        });
    }

    void handleCodexLoginReply(QNetworkReply *reply) {
        if (activeCodexLoginReply_ == reply) activeCodexLoginReply_ = nullptr;
        const auto err = reply->error();
        if (!codexLoginPolling_ || err == QNetworkReply::OperationCanceledError) {
            reply->deleteLater();
            return;
        }
        const int httpStatus = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
        const QByteArray payload = reply->readAll();
        reply->deleteLater();
        if (err != QNetworkReply::NoError || httpStatus >= 400) {
            aiCodexLoginStatusLabel_->setText(extractApiError(payload, QStringLiteral("AI 请求失败。")));
            stopCodexLoginPolling();
            return;
        }
        const QJsonDocument doc = QJsonDocument::fromJson(payload);
        const QJsonObject state = doc.object();
        const QString status = state.value(QStringLiteral("status")).toString();
        if (status == QStringLiteral("pending")) {
            const QString url = state.value(QStringLiteral("url")).toString();
            const QString code = state.value(QStringLiteral("code")).toString();
            if (!url.isEmpty() && !code.isEmpty()) {
                codexVerifyUrl_ = url;
                aiCodexVerifyBtn_->show();
                aiCodexLoginStatusLabel_->setText(QStringLiteral("请打开授权页面并输入一次性代码 ") + code);
                if (codexOpenedUrl_ != url) {
                    codexOpenedUrl_ = url;
                    QDesktopServices::openUrl(QUrl(url));
                }
            }
            codexPollTimer_.start();
            return;
        }
        if (status == QStringLiteral("complete")) {
            aiCodexLoginBtn_->setText(QStringLiteral("切换账号"));
            aiCodexLoginStatusLabel_->clear();
            stopCodexLoginPolling();
            return;
        }
        const QString errMsg = state.value(QStringLiteral("error")).toString();
        aiCodexLoginStatusLabel_->setText(errMsg.isEmpty() ? QStringLiteral("设备授权已结束，请重试。") : errMsg);
        stopCodexLoginPolling();
    }

    void saveCodexSelection() {
        if (bridge_.origin().isEmpty()) return;
        const QJsonObject body{
            {QStringLiteral("codexModel"), aiCodexModelCombo_->currentData().toString()},
            {QStringLiteral("codexEffort"), aiCodexEffortCombo_->currentData().toString()},
        };
        aiSettingsStatusLabel_->setText(QStringLiteral("正在保存 Codex 选择…"));
        const int seq = ++codexSaveSeq_;
        auto *reply = aiNetwork_.sendCustomRequest(
            makeAiRequest(QStringLiteral("settings"), true, 15000),
            QByteArrayLiteral("PATCH"),
            QJsonDocument(body).toJson(QJsonDocument::Compact));
        connect(reply, &QNetworkReply::finished, this, [this, reply, seq, body] {
            const auto err = reply->error();
            if (seq != codexSaveSeq_ || err == QNetworkReply::OperationCanceledError) {
                reply->deleteLater();
                return;
            }
            const int status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
            const QByteArray payload = reply->readAll();
            reply->deleteLater();
            if (err != QNetworkReply::NoError || status >= 400) {
                aiSettingsStatusLabel_->setText(extractApiError(payload, QStringLiteral("AI 请求失败。")));
            } else {
                for (auto it = body.begin(); it != body.end(); ++it) polishConfig_.insert(it.key(), it.value());
                selectProfile();
                aiSettingsStatusLabel_->setText(QStringLiteral("已保存。"));
            }
        });
    }

    void saveAiSettings() {
        if (bridge_.origin().isEmpty()) return;
        cancelReply(activeAiSettingsReply_);
        aiSaveSettingsBtn_->setEnabled(false);
        aiCodexModelCombo_->setEnabled(false);
        aiCodexEffortCombo_->setEnabled(false);
        aiSettingsStatusLabel_->setText(QStringLiteral("正在保存…"));

        const QJsonObject body{
            {QStringLiteral("provider"), aiProviderCombo_->currentData().toString()},
            {QStringLiteral("url"), aiUrlEdit_->text().trimmed()},
            {QStringLiteral("key"), aiKeyEdit_->text().trimmed()},
            {QStringLiteral("model"), aiModelEdit_->text().trimmed()},
            {QStringLiteral("codexModel"), aiCodexModelCombo_->currentData().toString()},
            {QStringLiteral("codexEffort"), aiCodexEffortCombo_->currentData().toString()},
            {QStringLiteral("prompts"), QJsonObject{
                {QStringLiteral("ask"), aiPromptAskEdit_->toPlainText()},
                {QStringLiteral("translate"), aiPromptTranslateEdit_->toPlainText()},
            }},
            {QStringLiteral("templates"), QJsonObject{
                {QStringLiteral("ask"), aiTemplateAskEdit_->toPlainText()},
                {QStringLiteral("translate"), aiTemplateTranslateEdit_->toPlainText()},
            }},
        };

        auto *reply = aiNetwork_.put(
            makeAiRequest(QStringLiteral("settings"), true, 15000),
            QJsonDocument(body).toJson(QJsonDocument::Compact));
        connect(reply, &QNetworkReply::finished, this, [this, reply] {
            const auto err = reply->error();
            if (err == QNetworkReply::OperationCanceledError) {
                reply->deleteLater();
                return;
            }
            const int status = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
            const QByteArray payload = reply->readAll();
            reply->deleteLater();
            aiSaveSettingsBtn_->setEnabled(true);
            aiCodexModelCombo_->setEnabled(true);
            showCodexEfforts(aiCodexEffortCombo_->currentData().toString());
            if (err != QNetworkReply::NoError || status >= 400) {
                aiSettingsStatusLabel_->setText(extractApiError(payload, QStringLiteral("AI 请求失败。")));
                return;
            }
            const QJsonDocument doc = QJsonDocument::fromJson(payload);
            if (doc.isObject()) {
                applyAiSettingsJson(doc.object());
            }
            aiSettingsLoaded_ = true;
            aiSettingsStatusLabel_->setText(QStringLiteral("已保存。"));
        });
    }

    void openAiSettingsPanel(const QString &message) {
        toggleSidebar(PageSettings, true);
        aiSettingsToggleBtn_->setChecked(true);
        aiSettingsStatusLabel_->setText(message);
        if (aiProviderCombo_->currentData().toString() == QStringLiteral("codex")) {
            aiCodexModelCombo_->setFocus();
        } else if (!aiUrlEdit_->text().trimmed().isEmpty()) {
            aiModelEdit_->setFocus();
        } else {
            aiUrlEdit_->setFocus();
        }
    }

    void abortAiChatReply() {
        aiRenderTimer_.stop();
        if (activeAiChatReply_) {
            aiChatAbortRequested_ = true;
            cancelReply(activeAiChatReply_);
        }
        if (aiChatSendBtn_) aiChatSendBtn_->setText(QStringLiteral("发送"));
    }

    void endAiChat() {
        ++aiChatToken_;
        abortAiChatReply();
        aiChat_.reset();
        aiStreamingText_.clear();
        aiStreamError_.clear();
        aiSseParser_.reset();
        if (aiChatBrowser_) aiChatBrowser_->clear();
        if (aiChatExcerptLabel_) aiChatExcerptLabel_->clear();
        if (aiChatInput_) aiChatInput_->clear();
        if (aiChatStatusLabel_) aiChatStatusLabel_->clear();
        if (aiChatSaveBtn_) aiChatSaveBtn_->setEnabled(false);
        if (aiChatToggle_) {
            aiChatToggle_->setChecked(false);
            aiChatToggle_->hide();
        }
        if (sidebar_ && body_->currentPanel() == sidebar_ && sidebarStack_->currentIndex() == int(PageAiChat)) {
            closeSidebar();
        }
    }

    void startAiChat(const QString &action, int blockIndex, int selStart, int selEnd, const QString &selectedText) {
        const QString trimmed = selectedText.trimmed();
        if (trimmed.isEmpty()) return;
        const bool polish = action == QStringLiteral("polish");
        const QString normalizedAction = (polish || action == QStringLiteral("translate"))
                                             ? action : QStringLiteral("ask");
        const QString gloss = normalizedAction == QStringLiteral("translate") ? wordGloss(trimmed) : QString{};
        if (gloss.isEmpty() && !aiConfigured_) {
            openAiSettingsPanel(QStringLiteral("先填好 AI 地址和模型名。"));
            return;
        }
        endAiChat();

        AiChatSession session;
        session.action = normalizedAction;
        if (normalizedAction == QStringLiteral("translate") && quick_->rootObject()) {
            session.anchor = quick_->rootObject()->property("translationAnchor").toRectF().toAlignedRect();
            session.anchor.translate(quick_->mapTo(body_, QPoint{}));
        }
        session.blockIndex = blockIndex;
        session.selStart = selStart;
        session.selEnd = selEnd;
        session.excerpt = trimmed;
        session.book = TextBridge::displayBookName(bridge_.bookTitle());
        session.chapter = bridge_.chapterTitleForBlock(blockIndex);
        aiChat_ = std::move(session);

        aiChatSaveBtn_->setText(polish ? QStringLiteral("保存润色稿") : QStringLiteral("存为笔记"));
        aiChatHeadLabel_->setText(polish ? QStringLiteral("中文润色 · 原文对照") : normalizedAction == QStringLiteral("ask")
                                      ? QStringLiteral("询问")
                                      : QStringLiteral("翻译"));
        chatVoice_->setWord(normalizedAction == QStringLiteral("translate") ? trimmed : QString{});
        aiChatExcerptLabel_->setVisible(!polish);
        aiChatExcerptLabel_->setText(trimmed);
        aiChatBrowser_->clear();
        aiChatStatusLabel_->clear();
        aiChatSaveBtn_->setEnabled(false);

        aiChatToggle_->show();
        toggleSidebar(PageAiChat, true);

        if (!gloss.isEmpty()) {
            aiChatHeadLabel_->setText(QStringLiteral("本地词典"));
            aiChat_->messages.append(AiChatMessage{QStringLiteral("user"), QString{}});
            aiChat_->messages.append(AiChatMessage{QStringLiteral("assistant"), gloss});
            aiChatBrowser_->setPlainText(gloss.startsWith('/') ? gloss.section('\n', 1) : gloss);
            aiChatSaveBtn_->setEnabled(true);
            body_->updatePanelGeometry();
        } else if (normalizedAction != QStringLiteral("ask")) {
            sendAiMessage(QString{});
        } else {
            aiChatInput_->setFocus();
        }
    }

    void handleAiChatSubmit() {
        if (activeAiChatReply_) {
            abortAiChatReply();
            if (aiChat_ && aiChat_->polishing()) {
                aiStreamingText_.clear();
                aiChatSaveBtn_->setEnabled(!aiChat_->lastDraft().isEmpty());
            }
            if (aiChat_) {
                if (!aiStreamingText_.isEmpty()) {
                    aiChat_->messages.append(AiChatMessage{QStringLiteral("assistant"), aiStreamingText_});
                    aiStreamingText_.clear();
                    aiChatSaveBtn_->setEnabled(true);
                } else if (!aiChat_->messages.isEmpty() && aiChat_->messages.last().role == QStringLiteral("user")) {
                    const QString lastUser = aiChat_->messages.takeLast().content;
                    if (!lastUser.isEmpty() && aiChatInput_->toPlainText().isEmpty()) {
                        aiChatInput_->setPlainText(lastUser);
                    }
                }
                renderAiChatMarkdown(true);
            }
            return;
        }
        if (!aiChat_) return;
        const QString content = aiChatInput_->toPlainText().trimmed();
        if (!content.isEmpty()) {
            sendAiMessage(content);
        } else if (aiChat_->action != QStringLiteral("ask") && aiChat_->messages.isEmpty()) {
            sendAiMessage(QString{});
        }
    }

    void sendAiMessage(const QString &content) {
        if (!aiChat_ || activeAiChatReply_ || bridge_.origin().isEmpty()) return;
        if (!aiConfigured_) {
            openAiSettingsPanel(QStringLiteral("先填好 AI 地址和模型名。"));
            return;
        }
        const int token = aiChatToken_;
        aiChat_->messages.append(AiChatMessage{QStringLiteral("user"), content});
        aiChatInput_->clear();
        aiChatStatusLabel_->clear();
        aiStreamingText_.clear();
        aiStreamError_.clear();
        aiSseParser_.reset();
        aiChatAbortRequested_ = false;
        if (aiChat_->polishing()) aiChatSaveBtn_->setEnabled(false);
        aiChatSendBtn_->setText(QStringLiteral("停止"));
        renderAiChatMarkdown(true);

        QJsonArray msgArr;
        for (const auto &m : aiChat_->messages) {
            msgArr.append(QJsonObject{
                {QStringLiteral("role"), m.role},
                {QStringLiteral("content"), m.content},
            });
        }
        const QJsonObject payload{
            {QStringLiteral("action"), aiChat_->action},
            {QStringLiteral("book"), aiChat_->book},
            {QStringLiteral("chapter"), aiChat_->chapter},
            {QStringLiteral("excerpt"), aiChat_->excerpt},
            {QStringLiteral("messages"), msgArr},
        };

        auto *reply = aiNetwork_.post(
            makeAiRequest(QStringLiteral("chat"), true, 180000),
            QJsonDocument(payload).toJson(QJsonDocument::Compact));
        activeAiChatReply_ = reply;

        auto rawErrorBuf = std::make_shared<QByteArray>();

        connect(reply, &QNetworkReply::readyRead, this, [this, reply, token, rawErrorBuf] {
            if (token != aiChatToken_ || activeAiChatReply_ != reply) return;
            const QByteArray chunk = reply->readAll();
            if (chunk.isEmpty()) return;
            const int httpStatus = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
            if (httpStatus >= 400) {
                rawErrorBuf->append(chunk);
                return;
            }
            const auto res = aiSseParser_.feed(chunk);
            if (!res.errorText.isEmpty()) {
                aiStreamError_ = res.errorText;
            }
            if (!res.deltaText.isEmpty()) {
                aiStreamingText_ += res.deltaText;
                if (!aiChat_->polishing()) aiChatSaveBtn_->setEnabled(true);
                if (!aiRenderTimer_.isActive()) aiRenderTimer_.start();
            }
        });

        connect(reply, &QNetworkReply::finished, this, [this, reply, token, content, rawErrorBuf] {
            const auto netErr = reply->error();
            const bool wasAborted = aiChatAbortRequested_ || (netErr == QNetworkReply::OperationCanceledError);
            if (activeAiChatReply_ == reply) activeAiChatReply_ = nullptr;
            const int httpStatus = reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt();
            const QByteArray tail = wasAborted ? QByteArray{} : reply->readAll();
            reply->deleteLater();

            if (token != aiChatToken_ || !aiChat_) return;

            aiRenderTimer_.stop();
            aiChatSendBtn_->setText(QStringLiteral("发送"));

            if (httpStatus >= 400) {
                rawErrorBuf->append(tail);
            } else {
                if (!tail.isEmpty()) {
                    const auto res = aiSseParser_.feed(tail);
                    if (!res.errorText.isEmpty()) aiStreamError_ = res.errorText;
                    if (!res.deltaText.isEmpty()) aiStreamingText_ += res.deltaText;
                }
                const auto flushed = aiSseParser_.flush();
                if (!flushed.errorText.isEmpty()) aiStreamError_ = flushed.errorText;
                if (!flushed.deltaText.isEmpty()) aiStreamingText_ += flushed.deltaText;
            }

            if (!wasAborted) {
                if (httpStatus >= 400 || netErr != QNetworkReply::NoError) {
                    aiChatStatusLabel_->setText(
                        !aiStreamingText_.isEmpty()
                            ? QStringLiteral("回答没有收完。")
                            : extractApiError(*rawErrorBuf, QStringLiteral("AI 请求失败。")));
                } else if (!aiStreamError_.isEmpty()) {
                    aiChatStatusLabel_->setText(aiStreamError_);
                }
            }

            if (aiChat_->polishing() && (wasAborted || httpStatus >= 400 ||
                netErr != QNetworkReply::NoError || !aiStreamError_.isEmpty() || aiStreamingText_.trimmed().isEmpty()))
                aiStreamingText_.clear();
            if (!aiStreamingText_.isEmpty()) {
                aiChat_->messages.append(AiChatMessage{QStringLiteral("assistant"), aiStreamingText_});
                aiStreamingText_.clear();
                aiChatSaveBtn_->setEnabled(true);
            } else {
                if (!aiChat_->messages.isEmpty() && aiChat_->messages.last().role == QStringLiteral("user")) {
                    aiChat_->messages.removeLast();
                }
                if (!content.isEmpty()) aiChatInput_->setPlainText(content);
                if (!wasAborted && aiChatStatusLabel_->text().isEmpty()) {
                    aiChatStatusLabel_->setText(QStringLiteral("没有收到回答。"));
                }
                bool hasAssistant = false;
                for (const auto &m : aiChat_->messages) {
                    if (m.role == QStringLiteral("assistant") && !m.content.isEmpty()) {
                        hasAssistant = true;
                        break;
                    }
                }
                aiChatSaveBtn_->setEnabled(hasAssistant);
            }
            renderAiChatMarkdown(true);
        });
    }

    void renderAiChatMarkdown(bool scrollToBottom) {
        if (!aiChatBrowser_) return;
        if (!aiChat_) {
            aiChatBrowser_->clear();
            return;
        }
        if (aiChat_->polishing()) {
            const QString draft = aiStreamingText_.isEmpty() ? aiChat_->lastDraft() : aiStreamingText_;
            auto *scroll = aiChatBrowser_->verticalScrollBar();
            const int position = scroll->value();
            aiChatBrowser_->setPlainText(QStringLiteral("润色稿\n\n") + draft +
                                         QStringLiteral("\n\n原文\n\n") + aiChat_->excerpt);
            scroll->setValue(position);
            QTimer::singleShot(0, body_, &ReaderBody::updatePanelGeometry);
            return;
        }
        QStringList blocks;
        for (const auto &m : aiChat_->messages) {
            if (m.role == QStringLiteral("user")) {
                if (!m.content.trimmed().isEmpty()) {
                    QStringList qLines;
                    for (const QString &line : m.content.split(QLatin1Char('\n'))) {
                        qLines << QStringLiteral("> ") + line;
                    }
                    blocks << QStringLiteral("**提问**\n\n") + qLines.join(QLatin1Char('\n'));
                }
            } else if (!m.content.isEmpty()) {
                blocks << m.content;
            }
        }
        if (!aiStreamingText_.isEmpty()) {
            blocks << aiStreamingText_;
        }
        aiChatBrowser_->setMarkdown(blocks.join(QStringLiteral("\n\n---\n\n")));
        QTimer::singleShot(0, body_, &ReaderBody::updatePanelGeometry);
        if (scrollToBottom) {
            if (auto *sb = aiChatBrowser_->verticalScrollBar()) {
                sb->setValue(sb->maximum());
            }
        }
    }

    void saveAiChatAsNote() {
        if (!aiChat_) return;
        QString selected = aiChatBrowser_->textCursor().selectedText();
        selected.replace(QChar(0x2029), QLatin1Char('\n'));
        selected = selected.trimmed();

        QString noteText = selected;
        if (aiChat_->polishing()) {
            if (activeAiChatReply_) return;
            noteText = aiChat_->lastDraft();
            if (noteText.isEmpty()) return;
        }
        if (noteText.isEmpty()) {
            QVector<AiChatMessage> all = aiChat_->messages;
            if (!aiStreamingText_.isEmpty()) {
                all.append(AiChatMessage{QStringLiteral("assistant"), aiStreamingText_});
            }
            if (all.size() == 2 && all.at(0).role == QStringLiteral("user") &&
                all.at(0).content.trimmed().isEmpty() && all.at(1).role == QStringLiteral("assistant")) {
                noteText = all.at(1).content.trimmed();
            } else {
                QStringList parts;
                for (const auto &m : all) {
                    const QString c = m.content.trimmed();
                    if (c.isEmpty()) continue;
                    if (m.role == QStringLiteral("user")) {
                        parts << QStringLiteral("问：") + c;
                    } else {
                        parts << QStringLiteral("答：") + c;
                    }
                }
                noteText = parts.join(QStringLiteral("\n\n"));
            }
        }
        if (noteText.isEmpty()) return;

        const QString id = bridge_.addNote(
            aiChat_->blockIndex, aiChat_->selStart, aiChat_->selEnd, aiChat_->excerpt, noteText);
        if (!id.isEmpty()) {
            bridge_.syncNow();
            aiChatStatusLabel_->setText(QStringLiteral("已存为笔记。"));
        }
    }

    void applyThemeStyle(const ThemePalette &p) {
        WebButton::setTheme(p);
        setStyleSheet(QStringLiteral(
            "QWidget#nativeTextReader { background: %1; color: %7; }"
            "QWidget#textTopBar { background: transparent; border-bottom: none; }"
            "QPushButton#textBrandButton { background: transparent; border: none; color: %7; padding: 4px 8px; border-radius: 0; }"
            "QPushButton#textBrandButton:hover { background: %4; }"
            "QPushButton#textTopBtn { background: transparent; color: %7; border: 1px solid transparent; padding: 5px 10px; border-radius: 0; }"
            "QPushButton#textTopBtn:hover { background: %4; border-color: %5; }"
            "QPushButton#textTopBtn:checked { background: %10; color: %11; border-color: %10; }"
            "QWidget#textSidebar, QWidget#textSidePanel { background: %2; color: %7; }"
            "QWidget#textSidebar { border-right: 1px solid %5; }"
            "QSplitter::handle { background: %5; }"
            "QLabel#sideTitle { font-size: 15px; font-weight: 600; color: %7; }"
            "QLabel#sideSectionLabel { font-size: 12px; font-weight: 600; color: %8; padding-top: 4px; }"
            "QLabel#sideMuted { font-size: 12px; color: %8; }"
            "QFrame#sideCard, QLabel#sideCard { background: %3; border: 1px solid %5; border-radius: 0; padding: 8px; }"
            "QLabel#noteQuote { border-left: 2px solid %10; padding-left: 8px; color: %8; }"
            "QPushButton { background: %3; color: %7; border: 1px solid %6; padding: 5px 10px; border-radius: 0; }"
            "QPushButton:hover { background: %4; }"
            "QPushButton:disabled { color: %9; }"
            "QPushButton#choiceBtn:checked { background: %10; color: %11; border-color: %10; }"
            "QPushButton#primaryBtn { background: %10; color: %11; border-color: %10; }"
            "QPushButton#primaryBtn:hover { background: %12; border-color: %12; }"
            "QPushButton#aiCollapseBtn { background: transparent; border: none; color: %7; font-weight: 600; text-align: left; padding: 4px 0; }"
            "QPushButton#aiCollapseBtn:hover { color: %10; }"
            "QFrame#sideDivider { color: %5; background: %5; max-height: 1px; }"
            "QLineEdit#sideInput, QComboBox#sideCombo, QComboBox { background: %3; color: %7; border: 1px solid %6; padding: 5px 8px; border-radius: 0; }"
            "QComboBox { combobox-popup: 0; }"
            "QComboBox QFrame { background: %3; border: none; }"
            "QComboBox QAbstractItemView { background: %3; color: %7; selection-background-color: %10; selection-color: %12; padding: 0; margin: 0; }"
            "QComboBox QAbstractItemView::item { padding: 5px 8px; }"
            "QPlainTextEdit#aiInput, QTextBrowser#aiChatBrowser { background: %3; color: %7; border: 1px solid %5; padding: 6px 8px; border-radius: 0; }"
            "QListWidget#sideList { background: %3; color: %7; border: 1px solid %5; outline: none; }"
            "QListWidget#sideList::item { padding: 6px 8px; }"
            "QListWidget#sideList::item:hover { background: %4; }"
            "QListWidget#sideList::item:selected { background: %10; color: %11; }"
            "QWidget#recordPanel, QWidget#recordPanel QScrollArea { background: %3; }"
            "QTreeWidget#sideToc, QListView#recordSessions { background: %3; color: %8; border: none; }"
            "QTreeWidget#sideToc::branch { background: %3; image: none; }"
            "QTreeWidget#sideToc::item { padding: 6px 10px; }"
            "QTreeWidget#sideToc::item:hover { background: %4; color: %7; }"
            "QTreeWidget#sideToc::item:selected { background: %13; color: %12; font-weight: 600; }"
            "QListView#recordSessions::item, QLabel#historyDay, QFrame#recordNote { border-bottom: 1px solid %5; }"
            "QListView#recordSessions::item, QLabel#historyDay { padding: 10px 0; }"
            "QFrame#recordNote QLabel#noteQuote { padding-left: 12px; color: %7; font-family: 'Noto Serif CJK SC'; }"
            "QPushButton#recordNoteIcon { background: transparent; border: 1px solid transparent; padding: 0; }"
            "QPushButton#recordNoteIcon:focus, QPushButton#recordNoteIcon:hover { border-color: %10; }"
            "QLabel#recordNoteText { color: %8; font-size: 14px; }"
            "QPushButton#recordDisclosure { background: transparent; border: none; text-align: left; padding: 6px 0; color: %8; }"
            "QPushButton#recordDisclosure:hover { color: %10; }"
            "QScrollArea { background: %2; border: none; }")
            .arg(p.bg.name(),
                 p.paper.name(),
                 p.surface.name(),
                 p.surface2.name(),
                 p.line.name(),
                 p.lineStrong.name(),
                 p.ink.name(),
                 p.ink2.name(),
                 p.ink3.name(),
                 p.accent.name(),
                 p.onAccent.name(),
                 p.accentInk.name(),
                 p.isDark ? QStringLiteral("#2d3b30") : QStringLiteral("#e3ebe1")) + readerToolStyle(p));
    }

    std::shared_ptr<EpubImageStore> imageStore_;
    QPushButton *polishModel_ = nullptr;
    QLabel *polishProgress_ = nullptr;
    QJsonObject polishConfig_, profileOptions_;
    QString profileId_, profileLabel_;
    AutoPolish polish_;
    QComboBox *polishMode_ = nullptr;
    QComboBox *polishScope_ = nullptr;
    QLabel *polishStatus_ = nullptr;
    bool polishActive_ = false;
    int polishFirst_ = -1, polishLast_ = -1;
    TextBridge bridge_;

    ReaderChrome *chrome_ = nullptr;
    ReaderCaption *caption_ = nullptr;
    QWidget *topBar_ = nullptr;
    QPushButton *brandBtn_ = nullptr;
    QPushButton *backBtn_ = nullptr;
    QPushButton *settingsToggle_ = nullptr;
    QPushButton *searchToggle_ = nullptr;
    QPushButton *tocToggle_ = nullptr;
    QPushButton *recordsToggle_ = nullptr;
    std::unique_ptr<VocabStore> ownedVocabStore_;
    VocabStore *vocabStore_ = nullptr;
    QPushButton *aiChatToggle_ = nullptr;

    ReaderBody *body_ = nullptr;
    QQuickWidget *quick_ = nullptr;
    QWidget *sidebar_ = nullptr;
    QStackedWidget *sidebarStack_ = nullptr;

    // Settings panel widgets
    QLabel *settingsTitleLabel_ = nullptr;
    QLabel *settingsProgressLabel_ = nullptr;
    QPushButton *fontDecBtn_ = nullptr;
    QLabel *fontSizeLabel_ = nullptr;
    QPushButton *fontIncBtn_ = nullptr;
    QPushButton *fontResetBtn_ = nullptr;
    QPushButton *themeAutoBtn_ = nullptr;
    QPushButton *themeLightBtn_ = nullptr;
    QPushButton *themeDarkBtn_ = nullptr;
    QVector<QPushButton *> lineHeightBtns_;
    QVector<QPushButton *> fontPresetBtns_;
    QComboBox *fontFamilyCombo_ = nullptr;
    QVector<QPushButton *> ulColorBtns_;
    QPushButton *customUnderlineColorBtn_ = nullptr;
    QVector<QPushButton *> widthBtns_;
    bool syncingUi_ = false;

    // Search panel widgets
    QLineEdit *searchEdit_ = nullptr;
    QLabel *searchCountLabel_ = nullptr;
    QListWidget *searchList_ = nullptr;

    // TOC panel widgets
    QPushButton *prevChBtn_ = nullptr;
    QPushButton *nextChBtn_ = nullptr;
    TocTree *tocTree_ = nullptr;
    QLabel *tocEmptyLabel_ = nullptr;

    // Records panel widgets
    QPushButton *exportMdBtn_ = nullptr;
    QPushButton *historyToggleBtn_ = nullptr;
    QStackedWidget *recordsSubStack_ = nullptr;
    QWidget *notesView_ = nullptr;
    QScrollArea *notesScroll_ = nullptr;
    QWidget *notesContainer_ = nullptr;
    QVBoxLayout *notesLayout_ = nullptr;
    QSet<QString> openNoteGroups_;
    int noteFilter_ = 0; // 0: all, 1: notes, 2: underlines

    // History calendar widgets
    QWidget *historyView_ = nullptr;
    QComboBox *calYearCombo_ = nullptr;
    QComboBox *calMonthCombo_ = nullptr;
    CalendarGrid *calendarGrid_ = nullptr;
    QListView *sessionsList_ = nullptr;
    SessionListModel *sessionsModel_ = nullptr;

    // AI settings panel widgets & state
    QNetworkAccessManager aiNetwork_;
    QPushButton *aiSettingsToggleBtn_ = nullptr;
    QWidget *aiSettingsBody_ = nullptr;
    QComboBox *aiProviderCombo_ = nullptr;
    QWidget *aiApiFieldsWidget_ = nullptr;
    QLineEdit *aiUrlEdit_ = nullptr;
    QPushButton *aiOpenRouterBtn_ = nullptr;
    QLineEdit *aiKeyEdit_ = nullptr;
    QLineEdit *aiModelEdit_ = nullptr;
    QWidget *aiCodexFieldsWidget_ = nullptr;
    QComboBox *aiCodexModelCombo_ = nullptr;
    QComboBox *aiCodexEffortCombo_ = nullptr;
    QLabel *aiCodexModelStatusLabel_ = nullptr;
    QPushButton *aiCodexLoginBtn_ = nullptr;
    QPushButton *aiCodexVerifyBtn_ = nullptr;
    QLabel *aiCodexLoginStatusLabel_ = nullptr;
    QPushButton *aiTemplatesToggleBtn_ = nullptr;
    QWidget *aiTemplatesBody_ = nullptr;
    QPlainTextEdit *aiPromptAskEdit_ = nullptr;
    QPlainTextEdit *aiTemplateAskEdit_ = nullptr;
    QPlainTextEdit *aiPromptTranslateEdit_ = nullptr;
    QPlainTextEdit *aiTemplateTranslateEdit_ = nullptr;
    QPushButton *aiSaveSettingsBtn_ = nullptr;
    QLabel *aiSettingsStatusLabel_ = nullptr;
    bool syncingAiUi_ = false;
    bool aiSettingsLoaded_ = false;
    bool aiConfigured_ = false;
    QVector<CodexModelItem> codexModels_;
    bool codexModelsLoaded_ = false;
    int codexSaveSeq_ = 0;
    bool codexLoginPolling_ = false;
    QString codexVerifyUrl_;
    QString codexOpenedUrl_;
    QTimer codexPollTimer_;
    QPointer<QNetworkReply> activeAiSettingsReply_;
    QPointer<QNetworkReply> activeCodexModelsReply_;
    QPointer<QNetworkReply> activeCodexStatusReply_;
    QPointer<QNetworkReply> activeCodexLoginReply_;

    // AI chat panel widgets & state
    WordVoice *chatVoice_ = nullptr;
    QLabel *aiChatHeadLabel_ = nullptr;
    QLabel *aiChatExcerptLabel_ = nullptr;
    QTextBrowser *aiChatBrowser_ = nullptr;
    AiChatInputEdit *aiChatInput_ = nullptr;
    QPushButton *aiChatSendBtn_ = nullptr;
    QPushButton *aiChatSaveBtn_ = nullptr;
    QPushButton *aiChatEndBtn_ = nullptr;
    QLabel *aiChatStatusLabel_ = nullptr;
    std::optional<AiChatSession> aiChat_;
    QString aiStreamingText_;
    QString aiStreamError_;
    AiSseParser aiSseParser_;
    QTimer aiRenderTimer_;
    QPointer<QNetworkReply> activeAiChatReply_;
    bool aiChatAbortRequested_ = false;
    int aiChatToken_ = 0;
};

} // namespace readtrail
