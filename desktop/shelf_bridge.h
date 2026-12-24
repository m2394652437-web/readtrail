#pragma once

#include <QApplication>
#include <QBuffer>
#include <QColor>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QImageReader>
#include <QMetaObject>
#include <QNetworkAccessManager>
#include <QNetworkReply>
#include <QNetworkRequest>
#include <QObject>
#include <QPoint>
#include <QPointer>
#include <QRectF>
#include <QRegularExpression>
#include <QSaveFile>
#include <QSet>
#include <QSettings>
#include <QStandardPaths>
#include <QString>
#include <QThreadPool>
#include <QTimer>
#include <QUrl>
#include <QVariantList>
#include <algorithm>
#include <atomic>
#include <cmath>
#include <functional>
#include <utility>

namespace readtrail {

struct ThemePalette {
    QColor bg;
    QColor paper;
    QColor surface;
    QColor surface2;
    QColor line;
    QColor lineStrong;
    QColor ink;
    QColor ink2;
    QColor ink3;
    QColor accent;
    QColor accentInk;
    QColor onAccent;
    QColor placeholderTop;
    QColor placeholderBottom;
    QColor placeholderText;
    QColor emptyDashed;
    QColor shadow;
    bool isDark = false;
};

inline ThemePalette themePalette(bool dark) {
    if (dark) {
        return {
            QColor("#201f1c"), // --bg
            QColor("#292823"), // --paper
            QColor("#2a2925"), // --surface
            QColor("#34322d"), // --surface-2
            QColor("#3a3832"), // --line
            QColor("#4d4a42"), // --line-strong
            QColor("#eee9de"), // --ink
            QColor("#aaa596"), // --ink-2
            QColor("#7e796d"), // --ink-3
            QColor("#91c7ac"), // --accent
            QColor("#b4d2ba"), // --accent-ink
            QColor("#16201a"), // --on-accent
            QColor("#2e2c27"), // placeholder top
            QColor("#252420"), // placeholder bottom
            QColor("#aaa596"), // placeholder text
            QColor("#5a564d"), // empty dashed
            QColor(0, 0, 0, 96),
            true,
        };
    }
    return {
        QColor("#f8f6ef"), // --bg
        QColor("#efede4"), // --paper
        QColor("#fffefb"), // --surface
        QColor("#efebe2"), // --surface-2
        QColor("#e4dfd3"), // --line
        QColor("#d3ccbd"), // --line-strong
        QColor("#242a26"), // --ink
        QColor("#6f6a5e"), // --ink-2
        QColor("#9a9486"), // --ink-3
        QColor("#215940"), // --accent
        QColor("#2b4733"), // --accent-ink
        QColor("#ffffff"), // --on-accent
        QColor("#ebe6da"), // placeholder top
        QColor("#ddd6c5"), // placeholder bottom
        QColor("#453e35"), // placeholder text
        QColor("#a59d8a"), // empty dashed
        QColor(27, 20, 15, 29),
        false,
    };
}

class ShelfBridge final : public QObject {
    Q_OBJECT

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
    Q_PROPERTY(QColor placeholderTop READ placeholderTop NOTIFY themeChanged)
    Q_PROPERTY(QColor placeholderBottom READ placeholderBottom NOTIFY themeChanged)
    Q_PROPERTY(QColor placeholderText READ placeholderText NOTIFY themeChanged)
    Q_PROPERTY(QColor emptyDashed READ emptyDashed NOTIFY themeChanged)
    Q_PROPERTY(QColor shadow READ shadow NOTIFY themeChanged)
    Q_PROPERTY(bool isDark READ isDark NOTIFY themeChanged)

    Q_PROPERTY(QVariantList tiles READ tiles NOTIFY tilesChanged)
    Q_PROPERTY(QString folderId READ folderId NOTIFY stateChanged)
    Q_PROPERTY(bool selectionMode READ selectionMode NOTIFY stateChanged)
    Q_PROPERTY(bool manualSort READ manualSort NOTIFY stateChanged)
    Q_PROPERTY(QString emptyText READ emptyText NOTIFY stateChanged)
    Q_PROPERTY(int startDragDistance READ startDragDistance CONSTANT)
    Q_PROPERTY(bool benchmarking READ benchmarking NOTIFY benchmarkingChanged)
    Q_PROPERTY(double zoom READ zoom NOTIFY zoomChanged)

public:
    explicit ShelfBridge(QUrl origin, QObject *parent = nullptr)
        : QObject(parent), origin_(std::move(origin)), dragDistance_(QApplication::startDragDistance()) {
        network_.setTransferTimeout(20000);
        workers_.setMaxThreadCount(4);
        QString base = qEnvironmentVariable("XDG_CACHE_HOME").trimmed();
        if (base.isEmpty()) base = QStandardPaths::writableLocation(QStandardPaths::GenericCacheLocation);
        if (base.isEmpty()) base = QDir::homePath() + QStringLiteral("/.cache");
        cacheDir_ = QDir::cleanPath(base + QStringLiteral("/readtrail/covers-v2"));
        QDir().mkpath(cacheDir_);
        QSettings settings(QStringLiteral("readtrail"), QStringLiteral("desktop"));
        const double savedZoom = settings.value(QStringLiteral("shelfZoom"), 1.0).toDouble();
        zoom_ = std::clamp(savedZoom > 0.0 ? savedZoom : 1.0, 0.65, 1.65);
        zoomSaveTimer_.setSingleShot(true);
        zoomSaveTimer_.setInterval(300);
        connect(&zoomSaveTimer_, &QTimer::timeout, this, [this] {
            QSettings s(QStringLiteral("readtrail"), QStringLiteral("desktop"));
            s.setValue(QStringLiteral("shelfZoom"), zoom_);
        });
    }

    ~ShelfBridge() override {
        shuttingDown_.store(true);
        workers_.waitForDone();
    }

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
    QColor placeholderTop() const { return theme_.placeholderTop; }
    QColor placeholderBottom() const { return theme_.placeholderBottom; }
    QColor placeholderText() const { return theme_.placeholderText; }
    QColor emptyDashed() const { return theme_.emptyDashed; }
    QColor shadow() const { return theme_.shadow; }
    bool isDark() const { return theme_.isDark; }

    const QVariantList &tiles() const { return tiles_; }
    QString folderId() const { return folderId_; }
    bool selectionMode() const { return selectionMode_; }
    bool manualSort() const { return manualSort_; }
    QString emptyText() const { return emptyText_; }
    int startDragDistance() const { return dragDistance_; }
    bool benchmarking() const { return benchmarking_; }
    double zoom() const { return zoom_; }

    Q_INVOKABLE void setZoom(double value) {
        const double next = std::clamp(std::round(value * 20.0) / 20.0, 0.65, 1.65);
        if (std::abs(next - zoom_) < 0.001) return;
        zoom_ = next;
        zoomSaveTimer_.start();
        emit zoomChanged();
    }

    Q_INVOKABLE void adjustZoom(double delta) {
        setZoom(zoom_ + delta);
    }

    Q_INVOKABLE void resetZoom() {
        if (std::abs(zoom_ - 1.0) < 0.001) return;
        zoom_ = 1.0;
        zoomSaveTimer_.start();
        emit zoomChanged();
    }

    double scrollY() const { return scrollY_; }
    bool isDragging() const { return dragging_; }
    bool isTransitionActive() const { return transitionActive_; }

    void setTheme(const ThemePalette &next) {
        theme_ = next;
        emit themeChanged();
    }

    void setViewState(const QString &folderId, bool selectionMode, bool manualSort, const QString &emptyText) {
        const bool changed = folderId_ != folderId || selectionMode_ != selectionMode ||
                             manualSort_ != manualSort || emptyText_ != emptyText;
        folderId_ = folderId;
        selectionMode_ = selectionMode;
        manualSort_ = manualSort;
        emptyText_ = emptyText;
        if (changed) emit stateChanged();
    }

    void setTileSelected(int index, const QString &key, bool selected) {
        auto entry = tiles_.at(index).toMap();
        entry.insert(QStringLiteral("selected"), selected);
        tiles_[index] = std::move(entry);
        emit tileSelectionChanged(index, key, selected);
    }

    void setTiles(QVariantList next) {
        tiles_ = std::move(next);
        emit tilesChanged();
    }

    void setBenchmarking(bool enabled) {
        if (benchmarking_ == enabled) return;
        benchmarking_ = enabled;
        emit benchmarkingChanged();
    }

    QString cachedCoverUrl(const QString &id) const {
        const QString path = diskPath(id);
        if (path.isEmpty()) return {};
        const QFileInfo info(path);
        if (!info.exists() || info.size() <= 0) return {};
        return QUrl::fromLocalFile(path).toString();
    }

    void invalidateCover(const QString &id) {
        if (id.isEmpty()) return;
        missing_.remove(id);
        const QString path = diskPath(id);
        if (!path.isEmpty()) QFile::remove(path);
    }

    Q_INVOKABLE void requestCover(const QString &id) {
        if (id.isEmpty() || missing_.contains(id) || active_.contains(id)) return;
        const QString cached = cachedCoverUrl(id);
        if (!cached.isEmpty()) {
            QPointer<ShelfBridge> self(this);
            QMetaObject::invokeMethod(this, [self, id, cached] {
                if (self) emit self->coverReady(id, cached);
            }, Qt::QueuedConnection);
            return;
        }
        active_.insert(id);
        fetchFromNetwork(id);
    }

    Q_INVOKABLE void activateTile(const QString &key, double x, double y, double w, double h) {
        if (onActivateTile) onActivateTile(key, QRectF(x, y, w, h));
    }

    Q_INVOKABLE void openContextMenu(const QString &key, double globalX, double globalY) {
        if (onOpenContextMenu) onOpenContextMenu(key, QPoint(qRound(globalX), qRound(globalY)));
    }

    Q_INVOKABLE void requestMoveIntoFolder(const QString &dragKey, const QString &targetFolderId) {
        if (onMoveIntoFolder) onMoveIntoFolder(dragKey, targetFolderId);
    }

    Q_INVOKABLE void requestReorder(int fromIndex, int toIndex) {
        if (onReorder) onReorder(fromIndex, toIndex);
    }

    Q_INVOKABLE bool canDropIntoFolder(const QString &dragKey, const QString &targetFolderId) const {
        return onCanDropIntoFolder ? onCanDropIntoFolder(dragKey, targetFolderId) : false;
    }

    Q_INVOKABLE void goBack() {
        if (onGoBack) onGoBack();
    }

    Q_INVOKABLE void setScrollY(double y) {
        scrollY_ = std::max(0.0, y);
    }

    Q_INVOKABLE void setDraggingState(bool dragging) {
        dragging_ = dragging;
    }

    Q_INVOKABLE void reportTransitionActive(bool active) {
        if (transitionActive_ == active) return;
        transitionActive_ = active;
        if (onTransitionActiveChanged) onTransitionActiveChanged(active);
    }

    Q_INVOKABLE void reportBenchmarkFrame(double elapsedMs, bool interactive, bool finished) {
        if (onBenchmarkFrame) onBenchmarkFrame(elapsedMs, interactive, finished);
    }

    std::function<void(const QString &, const QRectF &)> onActivateTile;
    std::function<void(const QString &, const QPoint &)> onOpenContextMenu;
    std::function<void(const QString &, const QString &)> onMoveIntoFolder;
    std::function<void(int, int)> onReorder;
    std::function<bool(const QString &, const QString &)> onCanDropIntoFolder;
    std::function<void()> onGoBack;
    std::function<void(bool)> onTransitionActiveChanged;
    std::function<void(double, bool, bool)> onBenchmarkFrame;

signals:
    void themeChanged();
    void tilesChanged();
    void tileSelectionChanged(int gridIndex, QString key, bool selected);
    void stateChanged();
    void benchmarkingChanged();
    void zoomChanged();
    void coverReady(const QString &bookId, const QString &fileUrl);
    void startFolderOpen(double sourceX, double sourceY, double sourceW, double sourceH, int pileCount, int sourceLean,
                         const QVariantList &remainingItems);
    void startFolderClose(const QString &targetKey, const QVariantList &leavingItems, double targetScrollY,
                          const QVariantMap &parentOrigin);
    void scrollToY(double y);
    void cancelDragRequested();
    void moveBooksToFolder(const QVariantList &keys, const QString &targetFolderKey);

private:
    QString diskPath(const QString &id) const {
        static const QRegularExpression validId(QStringLiteral("^[\\w-]{1,80}$"));
        if (cacheDir_.isEmpty() || !validId.match(id).hasMatch()) return {};
        return cacheDir_ + QLatin1Char('/') + id + QStringLiteral(".jpg");
    }

    void fetchFromNetwork(const QString &id) {
        const QUrl url = origin_.resolved(QUrl(QStringLiteral("/api/covers/") + id));
        auto *reply = network_.get(QNetworkRequest(url));
        connect(reply, &QNetworkReply::finished, this, [this, id, reply] {
            if (reply->error() != QNetworkReply::NoError) {
                active_.remove(id);
                if (reply->attribute(QNetworkRequest::HttpStatusCodeAttribute).toInt() == 404)
                    missing_.insert(id);
                reply->deleteLater();
                return;
            }
            QByteArray bytes = reply->readAll();
            reply->deleteLater();
            const QString path = diskPath(id);
            QPointer<ShelfBridge> self(this);
            workers_.start([this, self, id, path, bytes = std::move(bytes)]() mutable {
                if (shuttingDown_.load()) return;
                QBuffer buffer(&bytes);
                buffer.open(QIODevice::ReadOnly);
                QImageReader decoder(&buffer);
                const QSize size = decoder.size();
                if (!size.isEmpty()) {
                    QSize coverSize = size.scaled(QSize(512, 700), Qt::KeepAspectRatioByExpanding);
                    if (std::max(coverSize.width(), coverSize.height()) > 1280) {
                        coverSize = size.scaled(QSize(1280, 1280), Qt::KeepAspectRatio);
                    }
                    const QSize boundedSize = coverSize.expandedTo(QSize(1, 1));
                    if (boundedSize.width() <= size.width() && boundedSize.height() <= size.height() &&
                        boundedSize != size) {
                        decoder.setScaledSize(boundedSize);
                    }
                }
                const QImage image = decoder.read();
                bool saved = false;
                if (!image.isNull() && !path.isEmpty()) {
                    QSaveFile out(path);
                    if (out.open(QIODevice::WriteOnly) && image.save(&out, "JPG", 90))
                        saved = out.commit();
                }
                if (shuttingDown_.load()) return;
                const QString fileUrl = saved ? QUrl::fromLocalFile(path).toString() : QString{};
                QMetaObject::invokeMethod(this, [self, id, fileUrl] {
                    if (!self) return;
                    self->active_.remove(id);
                    if (fileUrl.isEmpty()) {
                        self->missing_.insert(id);
                        return;
                    }
                    emit self->coverReady(id, fileUrl);
                }, Qt::QueuedConnection);
            });
        });
    }

    QUrl origin_;
    QString cacheDir_;
    ThemePalette theme_ = themePalette(false);
    QVariantList tiles_;
    QString folderId_;
    bool selectionMode_ = false;
    bool manualSort_ = true;
    QString emptyText_;
    int dragDistance_ = 10;
    bool benchmarking_ = false;
    double zoom_ = 1.0;
    QTimer zoomSaveTimer_;
    double scrollY_ = 0.0;
    bool dragging_ = false;
    bool transitionActive_ = false;

    QNetworkAccessManager network_;
    QThreadPool workers_;
    QSet<QString> active_;
    QSet<QString> missing_;
    std::atomic<bool> shuttingDown_{false};
};

} // namespace readtrail
