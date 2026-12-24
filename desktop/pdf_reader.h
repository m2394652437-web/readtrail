#pragma once
#include "pdf_ink_export.h"

#include "shelf_bridge.h"
#include "live_session.h"
#include "web_button.h"
#include "reader_chrome.h"
#include "pdf_texture_store.h"

#include <QAction>
#include <QActionGroup>
#include <QAbstractSpinBox>
#include <QClipboard>
#include <QColor>
#include <QComboBox>
#include <QCoreApplication>
#include <QDateTime>
#include <QDir>
#include <QFile>
#include <QFileDialog>
#include <QFileInfo>
#include <QFont>
#include <QHash>
#include <QHBoxLayout>
#include <QImage>
#include <QInputDialog>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QKeySequence>
#include <QLabel>
#include <QLineEdit>
#include <QMenu>
#include <QMessageBox>
#include <QNetworkAccessManager>
#include <QNetworkReply>
#include <QNetworkRequest>
#include <QObject>
#include <QPainter>
#include <QPdfBookmarkModel>
#include <QPdfDocument>
#include <QPdfDocumentRenderOptions>
#include <QPdfLink>
#include <QPdfPageRenderer>
#include <QPdfSearchModel>
#include <QPdfSelection>
#include <QPointer>
#include <QPushButton>
#include <QQmlContext>
#include <QQmlEngine>
#include <QQmlError>
#include <QQuickImageProvider>
#include <QQuickWidget>
#include <QQuickItem>
#include "pdf_ink_overlay.h"
#include "pdf_ink_toolbar.h"
#include <QSettings>
#include <QShortcut>
#include <QSize>
#include <QSizeF>
#include <QSpinBox>
#include <QStandardPaths>
#include <QString>
#include <QStyle>
#include <QTemporaryFile>
#include <QTextStream>
#include <QTimeZone>
#include <QTimer>
#include <QTransform>
#include <QTreeWidget>
#include <QUrl>
#include <QVBoxLayout>
#include <QVariantList>
#include <QVariantMap>
#include <QWidget>
#include <algorithm>
#include <cmath>
#include <functional>
#include <limits>
#include <memory>
#include <utility>

namespace readtrail {

inline QString resolvePdfQmlPath() {
    const QString envPath = qEnvironmentVariable("READTRAIL_PDF_QML").trimmed();
    if (!envPath.isEmpty() && QFileInfo::exists(envPath)) return envPath;
    const QString appLocal = QDir(QCoreApplication::applicationDirPath()).filePath(QStringLiteral("PdfCanvas.qml"));
    if (QFileInfo::exists(appLocal)) return appLocal;
    const QString cwdPath = QDir::current().filePath(QStringLiteral("desktop/PdfCanvas.qml"));
    if (QFileInfo::exists(cwdPath)) return cwdPath;
    return envPath.isEmpty() ? cwdPath : envPath;
}

class PdfImageProvider final : public QQuickImageProvider {
public:
    explicit PdfImageProvider(std::shared_ptr<PdfTextureStore> store)
        : QQuickImageProvider(QQuickImageProvider::Image), store_(std::move(store)) {}

    QImage requestImage(const QString &id, QSize *size, const QSize &requestedSize) override {
        Q_UNUSED(requestedSize);
        // Expected format: base/<page>/<rot>/<rev> or hi/<page>/<rot>/<rev>
        const QStringList parts = id.split(QLatin1Char('/'));
        if (parts.size() >= 3 && store_) {
            const bool isBase = (parts[0] == QStringLiteral("base"));
            bool okPage = false;
            bool okRot = false;
            const int page = parts[1].toInt(&okPage);
            const int rot = parts[2].toInt(&okRot);
            if (okPage && okRot) {
                QImage img = store_->get(isBase, page, rot);
                if (!img.isNull()) {
                    if (size) *size = img.size();
                    return img;
                }
            }
        }
        QImage fallback(1, 1, QImage::Format_ARGB32_Premultiplied);
        fallback.fill(Qt::transparent);
        if (size) *size = fallback.size();
        return fallback;
    }

private:
    std::shared_ptr<PdfTextureStore> store_;
};

class PdfBridge final : public QObject {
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
    Q_PROPERTY(QColor shadow READ shadow NOTIFY themeChanged)
    Q_PROPERTY(bool isDark READ isDark NOTIFY themeChanged)

    Q_PROPERTY(int pageCount READ pageCount NOTIFY documentChanged)
    Q_PROPERTY(int documentGeneration READ documentGeneration NOTIFY documentChanged)
    Q_PROPERTY(int currentPage READ currentPage NOTIFY currentPageChanged)
    Q_PROPERTY(double zoom READ zoom NOTIFY zoomChanged)
    Q_PROPERTY(QString zoomMode READ zoomMode NOTIFY zoomModeChanged)
    Q_PROPERTY(int rotation READ rotation NOTIFY rotationChanged)
    Q_PROPERTY(QVariantList pages READ pages NOTIFY pagesChanged)
    Q_PROPERTY(QVariantList searchHighlights READ searchHighlights NOTIFY searchHighlightsChanged)
    Q_PROPERTY(bool loading READ loading NOTIFY statusChanged)
    Q_PROPERTY(QString statusText READ statusText NOTIFY statusChanged)
    Q_PROPERTY(bool mangaMode READ mangaMode NOTIFY mangaChanged)
    Q_PROPERTY(bool mangaPaged READ mangaPaged NOTIFY mangaChanged)
    Q_PROPERTY(bool mangaTiled READ mangaTiled NOTIFY mangaChanged)
    Q_PROPERTY(bool mangaCoverPairing READ mangaCoverPairing NOTIFY mangaChanged)
    Q_PROPERTY(bool singleCover READ singleCover NOTIFY mangaChanged)

public:
    static constexpr const char *kVol1CoverPairingBookId =
        "pdf-caa799cde7f8409f705638bd2258dd1bcd4b840095de747487f46db03746ce6a";
    explicit PdfBridge(std::shared_ptr<PdfTextureStore> textures, QObject *parent = nullptr)
        : QObject(parent), textures_(std::move(textures)), doc_(this), renderer_(this),
          bookmarks_(this), searchModel_(this) {
        renderer_.setRenderMode(QPdfPageRenderer::RenderMode::MultiThreaded);
        renderer_.setDocument(&doc_);
        bookmarks_.setDocument(&doc_);
        searchModel_.setDocument(&doc_);

        connect(&renderer_, &QPdfPageRenderer::pageRendered, this,
                [this](int pageNumber, QSize imageSize, const QImage &image,
                       QPdfDocumentRenderOptions options, quint64 requestId) {
                    handlePageRendered(pageNumber, imageSize, image, options, requestId);
                });

        connect(&searchModel_, &QPdfSearchModel::countChanged, this, [this] { rebuildSearchHighlights(); });
        connect(&searchModel_, &QPdfSearchModel::statusChanged, this, [this](QPdfSearchModel::Status) {
            rebuildSearchHighlights();
        });
        connect(&searchModel_, &QPdfSearchModel::modelReset, this, [this] { rebuildSearchHighlights(); });
        connect(&searchModel_, &QPdfSearchModel::rowsInserted, this, [this](const QModelIndex &, int, int) {
            rebuildSearchHighlights();
        });
    }

    ~PdfBridge() override {
        renderer_.setDocument(nullptr);
        sourcePath_.clear();
        doc_.close();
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
    QColor shadow() const { return theme_.shadow; }
    bool isDark() const { return theme_.isDark; }

    int pageCount() const { return doc_.status() == QPdfDocument::Status::Ready ? doc_.pageCount() : 0; }
    int documentGeneration() const { return documentGeneration_; }
    int currentPage() const { return currentPage_; }
    double zoom() const { return zoom_; }
    QString zoomMode() const { return zoomMode_; }
    int rotation() const { return rotation_; }
    const QVariantList &pages() const { return pages_; }
    const QVariantList &searchHighlights() const { return searchHighlights_; }
    bool loading() const { return loading_; }
    QString statusText() const { return statusText_; }
    bool mangaMode() const { return mangaMode_; }
    bool mangaPaged() const { return mangaPaged_; }
    bool mangaTiled() const { return mangaTiled_; }
    bool mangaCoverPairing() const { return mangaCoverPairing_; }
    bool singleCover() const { return singleCover_; }

    PdfInkOverlay *inkOverlay = nullptr;
    Q_INVOKABLE void setInkPages(const QVariantMap &visible) {
        if (!inkOverlay) return;
        QMap<int, QRectF> pages;
        QMap<int, QTransform> transforms;
        for (auto it = visible.cbegin(); it != visible.cend(); ++it) {
            const int page = it.key().toInt();
            const QRectF rect = it.value().toRectF();
            if (page < 0 || page >= pagePoints_.size() || rect.isEmpty()) continue;
            QTransform view;
            view.translate(rect.x(), rect.y());
            view.scale(rect.width(), rect.height());
            pages.insert(page, rect);
            transforms.insert(page, textToView(page) * view);
        }
        inkOverlay->layout(pages, transforms);
    }

    void setBookId(const QString &bookId) {
        bookId_ = bookId;
    }

    QString sourcePath() const { return sourcePath_; }
    QPdfDocument &document() { return doc_; }
    QPdfBookmarkModel &bookmarkModel() { return bookmarks_; }
    QPdfSearchModel &searchModel() { return searchModel_; }

    void setTheme(const ThemePalette &next) {
        theme_ = next;
        emit themeChanged();
    }

    void setLoadingState(bool loading, const QString &text) {
        if (loading_ == loading && statusText_ == text) return;
        loading_ = loading;
        statusText_ = text;
        emit statusChanged();
    }

    void closeDocument() {
        ++documentGeneration_;
        pendingRequests_.clear();
        inFlightBase_.clear();
        inFlightHiRes_.clear();
        renderedBaseSizes_.clear();
        renderedHiResAreas_.clear();
        baseRevs_.clear();
        hiResRevs_.clear();
        searchModel_.setSearchString({});
        currentMatchIndex_ = -1;
        searchHighlights_.clear();
        pages_.clear();
        pagePoints_.clear();
        currentPage_ = 0;
        rotation_ = 0;
        zoom_ = 1.0;
        zoomMode_ = kDefaultZoomMode;
        singleCover_ = false;
        mangaMode_ = false;
        mangaPaged_ = false;
        mangaTiled_ = false;
        mangaCoverPairing_ = false;
        sourcePath_.clear();
        doc_.close();
        if (textures_) textures_->clearAll();
        emit searchHighlightsChanged();
        emit pagesChanged();
        emit rotationChanged();
        emit zoomChanged();
        emit zoomModeChanged();
        emit currentPageChanged();
        emit mangaChanged();
        emit documentChanged();
    }

    QPdfDocument::Error loadFile(const QString &filePath, const QString &password = {}, int initialPage = 0) {
        ++documentGeneration_;
        pendingRequests_.clear();
        inFlightBase_.clear();
        inFlightHiRes_.clear();
        renderedBaseSizes_.clear();
        renderedHiResAreas_.clear();
        baseRevs_.clear();
        hiResRevs_.clear();
        searchModel_.setSearchString({});
        currentMatchIndex_ = -1;
        searchHighlights_.clear();
        pages_.clear();
        pagePoints_.clear();
        currentPage_ = 0;
        rotation_ = 0;
        zoom_ = 1.0;
        zoomMode_ = kDefaultZoomMode;
        singleCover_ = false;
        if (textures_) textures_->clearAll();

        sourcePath_.clear();
        doc_.close();
        doc_.setPassword(password);
        const QPdfDocument::Error err = doc_.load(filePath);
        if (err != QPdfDocument::Error::None) {
            emit mangaChanged();
            emit documentChanged();
            emit pagesChanged();
            emit searchHighlightsChanged();
            return err;
        }

        // Preserve unrotated PDF points. Display dimensions are scaled and clamped.
        sourcePath_ = QFileInfo(filePath).absoluteFilePath();
        const int count = doc_.pageCount();
        pagePoints_.reserve(count);
        for (int i = 0; i < count; ++i) pagePoints_.append(doc_.pagePointSize(i));
        if (count > 0) {
            currentPage_ = std::clamp(initialPage, 0, count - 1);
            const QSizeF coverPt = pagePoints_.first();
            singleCover_ = coverPt.width() > coverPt.height();
        }
        loadMangaPreferences();

        rebuildPages();
        setLoadingState(false, {});
        emit rotationChanged();
        emit zoomChanged();
        emit zoomModeChanged();
        emit currentPageChanged();
        emit pagesChanged();
        emit searchHighlightsChanged();
        emit mangaChanged();
        emit documentChanged();
        emit bookmarksReady();
        return QPdfDocument::Error::None;
    }

    void setSearchQuery(const QString &query) {
        if (query == searchModel_.searchString()) return;
        currentMatchIndex_ = -1;
        searchModel_.setSearchString(query);
        if (query.trimmed().isEmpty()) {
            searchHighlights_.clear();
            emit searchHighlightsChanged();
            emit searchSummaryChanged(0, 0);
        }
    }

    void nextSearchResult() {
        const int total = searchModel_.count();
        if (total <= 0) return;
        currentMatchIndex_ = (currentMatchIndex_ + 1) % total;
        jumpToCurrentMatch();
    }

    void prevSearchResult() {
        const int total = searchModel_.count();
        if (total <= 0) return;
        currentMatchIndex_ = (currentMatchIndex_ <= 0) ? (total - 1) : (currentMatchIndex_ - 1);
        jumpToCurrentMatch();
    }

    Q_INVOKABLE bool beginTextSelection(int page, const QPointF &position) {
        selectionTextBounds_.clear();
        if (page < 0 || page >= pageCount()) return false;
        const QPointF point = textToView(page).inverted().map(position);
        bool hitsText = false;
        for (const auto &polygon : doc_.getAllText(page).bounds()) {
            const QRectF bounds = polygon.boundingRect().normalized();
            if (bounds.isEmpty()) continue;
            selectionTextBounds_.append(bounds);
            if (bounds.adjusted(-2, -3, 2, 3).contains(point)) hitsText = true;
        }
        return hitsText;
    }

    Q_INVOKABLE QVariantMap selectText(int page, const QPointF &anchor, const QPointF &cursor) {
        if (page < 0 || page >= pageCount() || selectionTextBounds_.isEmpty()) return {};
        const QTransform toView = textToView(page);
        const auto fromView = toView.inverted();
        const QPointF start = pointOnText(fromView.map(anchor));
        const QPointF end = pointOnText(fromView.map(cursor));
        if (start == end) return {};

        // Qt tests the last glyph's edge using the second point even for a backwards drag.
        auto selection = doc_.getSelection(page, start, end);
        auto reverse = doc_.getSelection(page, end, start);
        if (reverse.text().size() > selection.text().size()) selection = std::move(reverse);
        if (!selection.isValid() || selection.text().isEmpty()) return {};

        QVariantList rectangles;
        for (const auto &polygon : selection.bounds()) {
            rectangles.append(toView.mapRect(polygon.boundingRect().normalized()));
        }
        return {{QStringLiteral("text"), selection.text()}, {QStringLiteral("rectangles"), rectangles}};
    }

    Q_INVOKABLE void copySelectedText(const QString &text) {
        if (!text.isEmpty()) QGuiApplication::clipboard()->setText(text);
    }

    // False asks the caller to retry detail using the latest viewport.
    Q_INVOKABLE bool requestPageRender(int page, int targetWidthPx, int targetHeightPx, bool isBase,
                                       const QRectF &visibleRegion = {}) {
        if (doc_.status() != QPdfDocument::Status::Ready) return true;
        if (page < 0 || page >= doc_.pageCount()) return true;
        if (targetWidthPx <= 0 || targetHeightPx <= 0) return true;

        QSize target(std::max(16, targetWidthPx), std::max(16, targetHeightPx));
        if (isBase && std::max(target.width(), target.height()) > 1200) {
            target.scale(1200, 1200, Qt::KeepAspectRatio);
        }
        const QRect fullPage(QPoint(), target);
        RenderArea area{target, fullPage};
        if (!isBase && std::max(target.width(), target.height()) > 3200) {
            area.region = visibleRegion.toRect().intersected(fullPage);
            if (area.region.isEmpty()) return true;
        }

        if (textures_ && textures_->contains(isBase, page, rotation_)) {
            if (isBase) {
                const QSize prev = renderedBaseSizes_.value(page);
                if (prev.isValid() && prev.width() >= target.width() - 16 && prev.height() >= target.height() - 16) {
                    emit baseReady(page, rotation_, baseRevs_.value(page));
                    return true;
                }
            } else if (renderedHiResAreas_.value(page) == area && !inFlightHiRes_.contains(page)) {
                emit hiResReady(page, rotation_, hiResRevs_.value(page), area.normalizedRegion());
                return true;
            }
        }

        auto &inFlight = isBase ? inFlightBase_ : inFlightHiRes_;
        const auto existing = inFlight.constFind(page);
        if (existing != inFlight.cend()) {
            if (existing->area == area) return true;
            if (!isBase) return false;
        }

        QPdfDocumentRenderOptions opts;
        opts.setRenderFlags(QPdfDocumentRenderOptions::RenderFlag::Annotations);
        QSize outputSize = target;
        const bool clipped = area.region != fullPage;
        if (clipped) {
            // Qt PDF crops before rotation. Use upright coordinates and rotate the result.
            const QRect upright = uprightRegion(area, rotation_);
            outputSize = upright.size();
            opts.setScaledSize(rotation_ % 180 == 0 ? target : target.transposed());
            // Qt PDF computes the span using right() - left() and bottom() - top().
            opts.setScaledClipRect(upright.adjusted(0, 0, 1, 1));
        } else {
            opts.setRotation(toPdfRotation(rotation_));
        }
        const quint64 reqId = renderer_.requestPage(page, outputSize, opts);
        pendingRequests_.insert(reqId, PendingRequest{documentGeneration_, page, rotation_, isBase, area, clipped});
        inFlight.insert(page, InFlightEntry{reqId, area});
        return true;
    }

    Q_INVOKABLE void setCurrentPage(int page) {
        const int count = pageCount();
        if (count <= 0) return;
        const int clamped = std::clamp(page, 0, count - 1);
        if (clamped == currentPage_) return;
        currentPage_ = clamped;
        emit currentPageChanged();
    }

    Q_INVOKABLE void setZoom(double value) {
        const double next = std::clamp(value, 0.1, 10.0);
        if (std::abs(next - zoom_) < 0.001) return;
        zoom_ = next;
        emit zoomChanged();
    }

    Q_INVOKABLE void applyZoomMode(const QString &mode) {
        QString normalized = mode;
        if (normalized != QStringLiteral("auto") &&
            normalized != QStringLiteral("page-actual") &&
            normalized != QStringLiteral("page-fit") &&
            normalized != QStringLiteral("page-width") &&
            normalized != QStringLiteral("custom")) {
            normalized = QStringLiteral("auto");
        }
        if (zoomMode_ != normalized) {
            zoomMode_ = normalized;
            emit zoomModeChanged();
        }
        if (zoomMode_ != QStringLiteral("custom")) {
            emit zoomModeRequested(zoomMode_);
        }
    }

    Q_INVOKABLE void setCustomZoom(double value) {
        if (zoomMode_ != QStringLiteral("custom")) {
            zoomMode_ = QStringLiteral("custom");
            emit zoomModeChanged();
        }
        setZoom(value);
    }

    Q_INVOKABLE void stepZoom(double factor) {
        if (factor <= 0.0) return;
        setCustomZoom(zoom_ * factor);
    }

    Q_INVOKABLE void fitWidth() {
        applyZoomMode(QStringLiteral("page-width"));
    }

    Q_INVOKABLE void rotateClockwise() {
        rotation_ = (rotation_ + 90) % 360;
        inFlightBase_.clear();
        inFlightHiRes_.clear();
        renderedBaseSizes_.clear();
        renderedHiResAreas_.clear();
        baseRevs_.clear();
        hiResRevs_.clear();
        rebuildPages();
        rebuildSearchHighlights();
        emit rotationChanged();
        emit pagesChanged();
        emit searchHighlightsChanged();
    }

    Q_INVOKABLE void jumpToPage(int page) {
        const int count = pageCount();
        if (count <= 0) return;
        const int clamped = std::clamp(page, 0, count - 1);
        setCurrentPage(clamped);
        emit scrollToPageRequested(clamped);
    }

    Q_INVOKABLE void reportActivity() {
        emit userActivity();
    }

    Q_INVOKABLE int baseRevFor(int page) const {
        return baseRevs_.value(page, 0);
    }

    Q_INVOKABLE int hiResRevFor(int page) const {
        return hiResRevs_.value(page, 0);
    }

    Q_INVOKABLE bool hasBaseTexture(int page) const {
        return textures_ && textures_->contains(true, page, rotation_);
    }

    Q_INVOKABLE void setMangaMode(bool enabled) {
        if (mangaMode_ == enabled) return;
        mangaMode_ = enabled;
        saveMangaPreferences();
        emit mangaChanged();
    }

    Q_INVOKABLE void setMangaPaged(bool enabled) {
        const bool nextTiled = enabled ? false : mangaTiled_;
        if (mangaPaged_ == enabled && mangaTiled_ == nextTiled) return;
        mangaPaged_ = enabled;
        mangaTiled_ = nextTiled;
        saveMangaPreferences();
        emit mangaChanged();
    }

    Q_INVOKABLE void setMangaTiled(bool enabled) {
        if (mangaTiled_ == enabled) return;
        mangaTiled_ = enabled;
        saveMangaPreferences();
        emit mangaChanged();
    }

    Q_INVOKABLE void setMangaCoverPairing(bool enabled) {
        if (mangaCoverPairing_ == enabled) return;
        mangaCoverPairing_ = enabled;
        saveMangaPreferences();
        emit mangaChanged();
    }

    Q_INVOKABLE bool keepsPairs() const {
        return singleCover_ && !mangaCoverPairing_;
    }

    Q_INVOKABLE int spreadIndexForPage(int page0Based) const {
        const int count = pageCount();
        if (count <= 0) return 0;
        const int p = std::clamp(page0Based, 0, count - 1);
        const int page1 = p + 1;
        if (keepsPairs()) {
            return page1 == 1 ? 0 : 1 + (page1 - 1) / 2;
        }
        return (page1 - 1 + (singleCover_ ? 1 : 0)) / 2;
    }

    Q_INVOKABLE int firstPageOfSpread(int spreadIdx) const {
        const int count = pageCount();
        if (count <= 0) return 0;
        const int idx = std::max(0, spreadIdx);
        int page1 = 1;
        if (keepsPairs()) {
            page1 = (idx < 2) ? (idx + 1) : (idx * 2 - 1);
        } else {
            page1 = std::max(1, idx * 2 + 1 - (singleCover_ ? 1 : 0));
        }
        return std::clamp(page1 - 1, 0, count - 1);
    }

    Q_INVOKABLE int spreadCount() const {
        const int count = pageCount();
        if (count <= 0) return 0;
        return spreadIndexForPage(count - 1) + 1;
    }

signals:
    void themeChanged();
    void documentChanged();
    void pagesChanged();
    void currentPageChanged();
    void zoomChanged();
    void zoomModeChanged();
    void zoomModeRequested(const QString &mode);
    void rotationChanged();
    void searchHighlightsChanged();
    void statusChanged();
    void mangaChanged();
    void bookmarksReady();
    void searchSummaryChanged(int currentIndex, int totalCount);
    void baseReady(int page, int rotation, int rev);
    void hiResReady(int page, int rotation, int rev, const QRectF &region);
    void scrollToPageRequested(int page);
    void fitWidthRequested();
    void userActivity();

private:
    struct RenderArea {
        QSize size;
        QRect region;

        bool operator==(const RenderArea &) const = default;

        QRectF normalizedRegion() const {
            return {double(region.x()) / size.width(), double(region.y()) / size.height(),
                    double(region.width()) / size.width(), double(region.height()) / size.height()};
        }
    };

    struct PendingRequest {
        int docGen = 0;
        int page = 0;
        int rotation = 0;
        bool isBase = false;
        RenderArea area;
        bool clipped = false;
    };

    struct InFlightEntry {
        quint64 requestId = 0;
        RenderArea area;
    };

    static QRect uprightRegion(const RenderArea &area, int rotation) {
        const QRect r = area.region;
        const int right = area.size.width() - r.x() - r.width();
        const int bottom = area.size.height() - r.y() - r.height();
        switch (rotation) {
        case 90: return {r.y(), right, r.height(), r.width()};
        case 180: return {right, bottom, r.width(), r.height()};
        case 270: return {bottom, r.x(), r.height(), r.width()};
        default: return r;
        }
    }

    static QPdfDocumentRenderOptions::Rotation toPdfRotation(int degrees) {
        switch (degrees % 360) {
        case 90: return QPdfDocumentRenderOptions::Rotation::Clockwise90;
        case 180: return QPdfDocumentRenderOptions::Rotation::Clockwise180;
        case 270: return QPdfDocumentRenderOptions::Rotation::Clockwise270;
        default: return QPdfDocumentRenderOptions::Rotation::None;
        }
    }

    // PDF text bounds are in page points. The canvas uses fractions of the rotated page.
    QTransform textToView(int page) const {
        const QSizeF size = pagePoints_.value(page);
        if (size.isEmpty()) return {};
        QTransform transform;
        switch (rotation_) {
        case 90: transform.translate(1, 0); break;
        case 180: transform.translate(1, 1); break;
        case 270: transform.translate(0, 1); break;
        }
        transform.rotate(rotation_);
        transform.scale(1.0 / size.width(), 1.0 / size.height());
        return transform;
    }

    QPointF pointOnText(const QPointF &point) const {
        QPointF nearest;
        double bestDistance = std::numeric_limits<double>::infinity();
        for (const QRectF &bounds : selectionTextBounds_) {
            const QPointF candidate(std::clamp(point.x(), bounds.left(), bounds.right()),
                                    std::clamp(point.y(), bounds.top(), bounds.bottom()));
            const QPointF delta = candidate - point;
            const double distance = QPointF::dotProduct(delta, delta);
            if (distance == 0.0) return point;
            if (distance < bestDistance) {
                nearest = candidate;
                bestDistance = distance;
            }
        }
        return nearest;
    }

    void rebuildPages() {
        pages_.clear();
        if (doc_.status() != QPdfDocument::Status::Ready) return;
        pages_.reserve(pagePoints_.size());
        const bool swapped = (rotation_ == 90 || rotation_ == 270);
        constexpr double ptToCssPx = 96.0 / 72.0;
        for (const QSizeF &pt : std::as_const(pagePoints_)) {
            const double w = std::max(100.0, (swapped ? pt.height() : pt.width()) * ptToCssPx);
            const double h = std::max(100.0, (swapped ? pt.width() : pt.height()) * ptToCssPx);
            QVariantMap entry;
            entry.insert(QStringLiteral("w"), w);
            entry.insert(QStringLiteral("h"), h);
            pages_.append(std::move(entry));
        }
    }

    void handlePageRendered(int pageNumber, QSize imageSize, const QImage &image,
                            QPdfDocumentRenderOptions, quint64 requestId) {
        const auto it = pendingRequests_.find(requestId);
        if (it == pendingRequests_.end()) return;
        const PendingRequest req = it.value();
        pendingRequests_.erase(it);

        auto &inFlight = req.isBase ? inFlightBase_ : inFlightHiRes_;
        const auto fit = inFlight.find(req.page);
        if (fit == inFlight.end() || fit->requestId != requestId) return;
        inFlight.erase(fit);

        if (req.docGen != documentGeneration_ || req.rotation != rotation_) return;
        if (image.isNull() || pageNumber != req.page) return;

        if (req.isBase) {
            if (textures_) textures_->put(true, pageNumber, req.rotation, image);
            renderedBaseSizes_.insert(pageNumber, imageSize.isValid() ? imageSize : image.size());
            const int rev = baseRevs_.value(pageNumber, 0) + 1;
            baseRevs_.insert(pageNumber, rev);
            emit baseReady(pageNumber, req.rotation, rev);
        } else {
            const QImage detail = req.clipped && req.rotation != 0
                ? image.transformed(QTransform().rotate(req.rotation)) : image;
            // Fill transparent PDF paper so the preview's antialiased edges cannot show through.
            QImage opaque(detail.size(), QImage::Format_RGB32);
            opaque.fill(Qt::white);
            QPainter painter(&opaque);
            painter.drawImage(0, 0, detail);
            painter.end();
            if (textures_) textures_->put(false, pageNumber, req.rotation, opaque);
            renderedHiResAreas_.insert(pageNumber, req.area);
            const int rev = hiResRevs_.value(pageNumber, 0) + 1;
            hiResRevs_.insert(pageNumber, rev);
            emit hiResReady(pageNumber, req.rotation, rev, req.area.normalizedRegion());
        }
    }

    void jumpToCurrentMatch() {
        const int total = searchModel_.count();
        if (currentMatchIndex_ < 0 || currentMatchIndex_ >= total) return;
        const QPdfLink link = searchModel_.resultAtIndex(currentMatchIndex_);
        rebuildSearchHighlights();
        if (link.isValid()) jumpToPage(link.page());
    }

    void rebuildSearchHighlights() {
        searchHighlights_.clear();
        const int total = searchModel_.count();
        if (total <= 0 || doc_.status() != QPdfDocument::Status::Ready) {
            currentMatchIndex_ = -1;
            emit searchHighlightsChanged();
            emit searchSummaryChanged(0, 0);
            return;
        }
        if (currentMatchIndex_ < 0 || currentMatchIndex_ >= total) {
            currentMatchIndex_ = 0;
        }

        const int limit = std::min(total, 500);
        for (int i = 0; i < limit; ++i) {
            const QPdfLink link = searchModel_.resultAtIndex(i);
            if (!link.isValid()) continue;
            const int page = link.page();
            const QSizeF pt = pagePoints_.value(page);
            if (pt.width() <= 0.0 || pt.height() <= 0.0) continue;
            for (const QRectF &r : link.rectangles()) {
                const double nx = r.x() / pt.width();
                const double ny = r.y() / pt.height();
                const double nw = r.width() / pt.width();
                const double nh = r.height() / pt.height();
                double rx = nx, ry = ny, rw = nw, rh = nh;
                if (rotation_ == 90) {
                    rx = 1.0 - ny - nh;
                    ry = nx;
                    rw = nh;
                    rh = nw;
                } else if (rotation_ == 180) {
                    rx = 1.0 - nx - nw;
                    ry = 1.0 - ny - nh;
                    rw = nw;
                    rh = nh;
                } else if (rotation_ == 270) {
                    rx = ny;
                    ry = 1.0 - nx - nw;
                    rw = nh;
                    rh = nw;
                }
                QVariantMap item;
                item.insert(QStringLiteral("page"), page);
                item.insert(QStringLiteral("x"), std::clamp(rx, 0.0, 1.0));
                item.insert(QStringLiteral("y"), std::clamp(ry, 0.0, 1.0));
                item.insert(QStringLiteral("w"), std::clamp(rw, 0.0, 1.0));
                item.insert(QStringLiteral("h"), std::clamp(rh, 0.0, 1.0));
                item.insert(QStringLiteral("current"), i == currentMatchIndex_);
                searchHighlights_.append(std::move(item));
            }
        }
        emit searchHighlightsChanged();
        emit searchSummaryChanged(currentMatchIndex_ + 1, total);
    }

    void loadMangaPreferences() {
        const bool defaultCoverPairing = (bookId_ == QLatin1String(kVol1CoverPairingBookId));
        if (bookId_.isEmpty()) {
            mangaMode_ = false;
            mangaPaged_ = false;
            mangaTiled_ = false;
            mangaCoverPairing_ = defaultCoverPairing;
            return;
        }
        QSettings settings(QStringLiteral("readtrail"), QStringLiteral("desktop"));
        mangaMode_ = settings.value(QStringLiteral("pdfMangaMode/") + bookId_, false).toBool();
        mangaPaged_ = settings.value(QStringLiteral("pdfMangaPagedMode/") + bookId_, false).toBool();
        mangaTiled_ = settings.value(QStringLiteral("pdfMangaTiledMode/") + bookId_, false).toBool();
        mangaCoverPairing_ =
            settings.value(QStringLiteral("pdfMangaCoverPairing/") + bookId_, defaultCoverPairing).toBool();
    }

    void saveMangaPreferences() const {
        if (bookId_.isEmpty()) return;
        QSettings settings(QStringLiteral("readtrail"), QStringLiteral("desktop"));
        settings.setValue(QStringLiteral("pdfMangaMode/") + bookId_, mangaMode_);
        settings.setValue(QStringLiteral("pdfMangaPagedMode/") + bookId_, mangaPaged_);
        settings.setValue(QStringLiteral("pdfMangaTiledMode/") + bookId_, mangaTiled_);
        settings.setValue(QStringLiteral("pdfMangaCoverPairing/") + bookId_, mangaCoverPairing_);
    }

    std::shared_ptr<PdfTextureStore> textures_;
    ThemePalette theme_ = themePalette(false);
    QString sourcePath_;
    QPdfDocument doc_;
    QPdfPageRenderer renderer_;
    QPdfBookmarkModel bookmarks_;
    QPdfSearchModel searchModel_;

    QString bookId_;
    bool mangaMode_ = false;
    bool mangaPaged_ = false;
    bool mangaTiled_ = false;
    bool mangaCoverPairing_ = false;
    bool singleCover_ = false;

    int documentGeneration_ = 0;
    int currentPage_ = 0;
    double zoom_ = 1.0;
    static inline const QString kDefaultZoomMode = QStringLiteral("page-fit");
    QString zoomMode_ = kDefaultZoomMode;
    int rotation_ = 0;
    bool loading_ = false;
    QString statusText_;
    QList<QSizeF> pagePoints_;
    QVariantList pages_;
    QVariantList searchHighlights_;
    QList<QRectF> selectionTextBounds_;
    int currentMatchIndex_ = -1;

    QHash<quint64, PendingRequest> pendingRequests_;
    QHash<int, InFlightEntry> inFlightBase_;
    QHash<int, InFlightEntry> inFlightHiRes_;
    QHash<int, QSize> renderedBaseSizes_;
    QHash<int, RenderArea> renderedHiResAreas_;
    QHash<int, int> baseRevs_;
    QHash<int, int> hiResRevs_;
};

class NativePdfReader final : public QWidget {
    Q_OBJECT

public:
    static constexpr qint64 kIdleLimitMs = 2LL * 60 * 1000;
    static constexpr qint64 kMinSessionMs = 10LL * 60 * 1000;

    explicit NativePdfReader(QUrl origin, QWidget *parent = nullptr)
        : QWidget(parent),
          origin_(std::move(origin)),
          textures_(std::make_shared<PdfTextureStore>()),
          bridge_(textures_, this) {
        setObjectName(QStringLiteral("nativePdfReader"));
        network_.setTransferTimeout(60000);

        auto *rootLayout = new QVBoxLayout(this);
        rootLayout->setContentsMargins(0, 0, 0, 0);
        rootLayout->setSpacing(0);

        // Keep page tools in the same row on a wide desktop.
        appHeader_ = new QWidget(this);
        appHeader_->setObjectName(QStringLiteral("pdfAppHeader"));
        headerLayout_ = new QBoxLayout(QBoxLayout::LeftToRight, appHeader_);
        headerLayout_->setContentsMargins(ReaderBrand::leftInset, ReaderBrand::topInset, 12, 6);
        headerLayout_->setSpacing(5);
        auto *brandRow = new QHBoxLayout();
        brandRow->setSpacing(5);
        headerLayout_->addLayout(brandRow, 1);

        brandButton_ = new ReaderBrand(appHeader_);
        brandButton_->setObjectName(QStringLiteral("pdfBrandButton"));
        brandButton_->setFlat(true);
        brandButton_->setCursor(Qt::PointingHandCursor);
        brandButton_->setToolTip(QStringLiteral("打开书架"));
        brandButton_->setAccessibleName(QStringLiteral("阅迹书架"));
        brandRow->addWidget(brandButton_, 0, Qt::AlignLeft | Qt::AlignTop);
        caption_ = new ReaderCaption(appHeader_);
        caption_->setObjectName("readerTitle");
        caption_->hide();
        brandRow->addWidget(caption_);
        brandRow->addStretch(1);
        auto *settingsButton = new ReaderTool(ReaderIcon::Settings, QStringLiteral("阅读设置"), appHeader_);
        auto *settingsMenu = new QMenu(settingsButton);
        auto *appearanceMenu = settingsMenu->addMenu(QStringLiteral("外观"));
        appearanceGroup_ = new QActionGroup(appearanceMenu);
        appearanceGroup_->setExclusive(true);
        const auto addAppearance = [this, appearanceMenu](const QString &label, const QString &mode) {
            auto *action = appearanceMenu->addAction(label);
            action->setCheckable(true);
            action->setData(mode);
            appearanceGroup_->addAction(action);
            connect(action, &QAction::triggered, this, [this, mode] {
                if (onThemeModeChanged) onThemeModeChanged(mode);
            });
        };
        addAppearance(QStringLiteral("跟随系统"), QString{});
        addAppearance(QStringLiteral("浅色"), QStringLiteral("light"));
        addAppearance(QStringLiteral("深色"), QStringLiteral("dark"));
        settingsMenu->addAction(QStringLiteral("手机连接"), this, [this] {
            if (onPhoneConnectionRequested) onPhoneConnectionRequested();
        });
        settingsMenu->addAction(QStringLiteral("AI 设置"), this, [this] {
            if (onAiSettingsRequested) onAiSettingsRequested();
        });
        settingsButton->setMenu(settingsMenu);
        rootLayout->addWidget(appHeader_);

        toolbar_ = new QWidget(appHeader_);
        toolbar_->setObjectName(QStringLiteral("pdfToolbar"));
        toolbar_->setFixedHeight(32);
        auto *bar = new QHBoxLayout(toolbar_);
        bar->setContentsMargins(8, 2, 8, 2);
        bar->setSpacing(4);

        // Left group: TOC toggle, Find toggle, Prev/Next page, Page input + total
        tocButton_ = new ReaderTool(ReaderIcon::Contents, QStringLiteral("目录"), appHeader_);
        tocButton_->setCheckable(true);
        findToggleButton_ = new ReaderTool(ReaderIcon::Search, QStringLiteral("查找 (Ctrl+F)"), appHeader_);
        findToggleButton_->setCheckable(true);

        prevPageButton_ = new readtrail::WebButton(QStringLiteral("‹"), toolbar_);
        prevPageButton_->setObjectName(QStringLiteral("pdfPrevPageButton"));
        prevPageButton_->setProperty("pdfIcon", true);
        prevPageButton_->setToolTip(QStringLiteral("上一页"));
        prevPageButton_->setFixedSize(28, 28);
        prevPageButton_->setEnabled(false);

        nextPageButton_ = new readtrail::WebButton(QStringLiteral("›"), toolbar_);
        nextPageButton_->setObjectName(QStringLiteral("pdfNextPageButton"));
        nextPageButton_->setProperty("pdfIcon", true);
        nextPageButton_->setToolTip(QStringLiteral("下一页"));
        nextPageButton_->setFixedSize(28, 28);
        nextPageButton_->setEnabled(false);

        pageSpin_ = new QSpinBox(toolbar_);
        pageSpin_->setObjectName(QStringLiteral("pdfPageSpin"));
        pageSpin_->setButtonSymbols(QAbstractSpinBox::NoButtons);
        pageSpin_->setAlignment(Qt::AlignRight | Qt::AlignVCenter);
        pageSpin_->setMinimum(1);
        pageSpin_->setMaximum(1);
        pageSpin_->setKeyboardTracking(false);
        pageSpin_->setFixedSize(54, 26);
        pageTotalLabel_ = new QLabel(QStringLiteral("/ 0"), toolbar_);
        pageTotalLabel_->setObjectName(QStringLiteral("pdfMutedLabel"));

        // Middle group: Zoom out | Zoom preset combo | Zoom in
        zoomOutButton_ = new readtrail::WebButton(QStringLiteral("−"), toolbar_);
        zoomOutButton_->setObjectName(QStringLiteral("pdfIconButton"));
        zoomOutButton_->setToolTip(QStringLiteral("缩小"));
        zoomOutButton_->setFixedSize(28, 28);

        zoomCombo_ = new QComboBox(toolbar_);
        zoomCombo_->setObjectName(QStringLiteral("pdfZoomCombo"));
        zoomCombo_->setFixedHeight(26);
        zoomCombo_->setMinimumWidth(104);
        zoomCombo_->addItem(QStringLiteral("自动缩放"), QStringLiteral("auto"));
        zoomCombo_->addItem(QStringLiteral("实际大小"), QStringLiteral("page-actual"));
        zoomCombo_->addItem(QStringLiteral("适合页面"), QStringLiteral("page-fit"));
        zoomCombo_->addItem(QStringLiteral("适合页宽"), QStringLiteral("page-width"));
        zoomCombo_->addItem(QStringLiteral("50%"), QStringLiteral("0.5"));
        zoomCombo_->addItem(QStringLiteral("75%"), QStringLiteral("0.75"));
        zoomCombo_->addItem(QStringLiteral("100%"), QStringLiteral("1.0"));
        zoomCombo_->addItem(QStringLiteral("125%"), QStringLiteral("1.25"));
        zoomCombo_->addItem(QStringLiteral("150%"), QStringLiteral("1.5"));
        zoomCombo_->addItem(QStringLiteral("200%"), QStringLiteral("2.0"));
        zoomCombo_->addItem(QStringLiteral("300%"), QStringLiteral("3.0"));
        zoomCombo_->addItem(QStringLiteral("400%"), QStringLiteral("4.0"));

        zoomInButton_ = new readtrail::WebButton(QStringLiteral("+"), toolbar_);
        zoomInButton_->setObjectName(QStringLiteral("pdfIconButton"));
        zoomInButton_->setToolTip(QStringLiteral("放大"));
        zoomInButton_->setFixedSize(28, 28);

        // Right group: Rotate CW, Secondary menu (manga options + export Markdown)
        rotateButton_ = new readtrail::WebButton(QStringLiteral("↻"), toolbar_);
        rotateButton_->setObjectName(QStringLiteral("pdfIconButton"));
        rotateButton_->setToolTip(QStringLiteral("顺时针旋转"));
        rotateButton_->setFixedSize(28, 28);

        secondaryButton_ = new readtrail::WebButton(QStringLiteral("»"), toolbar_);
        secondaryButton_->setObjectName(QStringLiteral("pdfSecondaryButton"));
        secondaryButton_->setToolTip(QStringLiteral("更多工具"));
        secondaryButton_->setFixedSize(28, 28);
        secondaryMenu_ = new QMenu(secondaryButton_);
        mangaEnableAction_ = secondaryMenu_->addAction(QStringLiteral("漫画模式"));
        mangaEnableAction_->setCheckable(true);
        mangaEnableAction_->setEnabled(false);
        mangaPagedAction_ = secondaryMenu_->addAction(QStringLiteral("仅显示当前双页"));
        mangaPagedAction_->setCheckable(true);
        mangaPagedAction_->setVisible(false);
        mangaTiledAction_ = secondaryMenu_->addAction(QStringLiteral("从右向左平铺"));
        mangaTiledAction_->setCheckable(true);
        mangaTiledAction_->setVisible(false);
        mangaCoverPairingAction_ = secondaryMenu_->addAction(QStringLiteral("从封套后的第一页配对"));
        mangaCoverPairingAction_->setCheckable(true);
        mangaCoverPairingAction_->setVisible(false);
        secondaryMenu_->addSeparator();
        secondaryMenu_->addAction(QStringLiteral("导出带笔记的 PDF…"), this, [this] { exportWithInk(); });
        exportAction_ = secondaryMenu_->addAction(QStringLiteral("导出 Markdown"));
        secondaryButton_->setMenu(secondaryMenu_);


        bar->addWidget(prevPageButton_);
        bar->addWidget(nextPageButton_);
        bar->addWidget(pageSpin_);
        bar->addWidget(pageTotalLabel_);
        bar->addStretch(1);
        bar->addWidget(zoomOutButton_);
        bar->addWidget(zoomCombo_);
        bar->addWidget(zoomInButton_);
        bar->addStretch(1);
        inkToggle_ = new ReaderTool(ReaderIcon::Ink, QStringLiteral("手写"), toolbar_);
        inkToggle_->setObjectName(QStringLiteral("pdfIconButton"));
        inkToggle_->setFixedSize(28, 28);
        inkToggle_->setCheckable(true);
        inkToggle_->setToolTip(QStringLiteral("打开手写批注工具条（P 钢笔 / H 荧光笔 / E 橡皮；阅读模式下数位笔可直接落笔书写）"));
        bar->addWidget(inkToggle_);
        bar->addWidget(rotateButton_);
        bar->addWidget(secondaryButton_);
        headerLayout_->addWidget(toolbar_);

        body_ = new ReaderBody(this);
        findBar_ = new QWidget(body_);
        findBar_->setObjectName(QStringLiteral("pdfFindBar"));
        auto *findPanelLayout = new QVBoxLayout(findBar_);
        auto *findLayout = new QHBoxLayout;
        findLayout->setContentsMargins(10, 4, 10, 4);
        findLayout->setSpacing(6);

        searchEdit_ = new QLineEdit(findBar_);
        searchEdit_->setObjectName(QStringLiteral("pdfSearchEdit"));
        searchEdit_->setPlaceholderText(QStringLiteral("在文档中查找…"));
        searchEdit_->setClearButtonEnabled(true);
        searchEdit_->setFixedHeight(26);

        searchCountLabel_ = new QLabel(QString{}, findBar_);
        searchCountLabel_->setObjectName(QStringLiteral("pdfMutedLabel"));

        prevMatchButton_ = new readtrail::WebButton(QStringLiteral("上一处"), findBar_);
        prevMatchButton_->setObjectName(QStringLiteral("pdfFindNavButton"));
        prevMatchButton_->setFixedHeight(26);
        prevMatchButton_->setEnabled(false);

        nextMatchButton_ = new readtrail::WebButton(QStringLiteral("下一处"), findBar_);
        nextMatchButton_->setObjectName(QStringLiteral("pdfFindNavButton"));
        nextMatchButton_->setFixedHeight(26);
        nextMatchButton_->setEnabled(false);

        findCloseButton_ = new readtrail::WebButton(QStringLiteral("×"), findBar_);
        findCloseButton_->setObjectName(QStringLiteral("pdfIconButton"));
        findCloseButton_->setToolTip(QStringLiteral("关闭查找 (Esc)"));
        findCloseButton_->setFixedSize(26, 26);

        findPanelLayout->addWidget(searchEdit_);
        findLayout->addWidget(searchCountLabel_);
        findLayout->addWidget(prevMatchButton_);
        findLayout->addWidget(nextMatchButton_);
        findLayout->addStretch(1);
        findLayout->addWidget(findCloseButton_);
        findPanelLayout->addLayout(findLayout);
        findPanelLayout->addStretch();
        findBar_->hide();


        tocPanel_ = new QWidget(body_);
        tocPanel_->setObjectName(QStringLiteral("pdfTocPanel"));
        auto *tocLayout = new QVBoxLayout(tocPanel_);
        tocLayout->setContentsMargins(8, 8, 8, 8);
        tocLayout->setSpacing(6);
        auto *tocTitle = new QLabel(QStringLiteral("目录"), tocPanel_);
        tocTitle->setObjectName(QStringLiteral("pdfTocTitle"));
        tocTree_ = new QTreeWidget(tocPanel_);
        useTransientScrollIndicators(tocTree_);
        tocTree_->setHeaderHidden(true);
        tocTree_->setIndentation(14);
        tocTree_->setUniformRowHeights(true);
        tocEmptyLabel_ = new QLabel(QStringLiteral("此文档没有内置目录"), tocPanel_);
        tocEmptyLabel_->setObjectName(QStringLiteral("pdfMutedLabel"));
        tocEmptyLabel_->setAlignment(Qt::AlignCenter);
        tocEmptyLabel_->hide();
        tocLayout->addWidget(tocTitle);
        tocLayout->addWidget(tocTree_, 1);
        tocLayout->addWidget(tocEmptyLabel_);
        tocPanel_->hide();

        quick_ = new QQuickWidget(body_);
        quick_->setResizeMode(QQuickWidget::SizeRootObjectToView);
        quick_->setFocusPolicy(Qt::StrongFocus);
        quick_->setClearColor(themePalette(false).bg);
        quick_->engine()->addImageProvider(QStringLiteral("pdf"), new PdfImageProvider(textures_));
        quick_->rootContext()->setContextProperty(QStringLiteral("pdf"), &bridge_);

        const QString qmlPath = resolvePdfQmlPath();
        quick_->setSource(QUrl::fromLocalFile(qmlPath));
        if (quick_->status() == QQuickWidget::Error) {
            QTextStream err(stderr);
            err << "PDF QML load error (" << qmlPath << "):" << Qt::endl;
            for (const auto &e : quick_->errors()) err << "  " << e.toString() << Qt::endl;
        }
        body_->setCanvas(quick_);
        auto *overlay = bridge_.inkOverlay = new PdfInkOverlay(quick_);
        inkToolbar_ = new PdfInkToolbar(body_, overlay);
        overlay->activity = [this] { bridge_.reportActivity(); };
        overlay->changed = [this](bool saved, bool canUndo, bool canRedo) {
            if (inkToolbar_) inkToolbar_->setHistoryState(canUndo, canRedo, bridge_.inkOverlay->hasInk(bridge_.currentPage()));
            if (!saved) QTimer::singleShot(0, this, [this] {
                QMessageBox::warning(this, "手写笔记", "无法保存本页笔迹，已还原此次操作。请检查本机存储空间和权限。");
            });
        };
        inkToolbar_->onToolSelected = [this](PdfInkOverlay::Tool tool) { setInkTool(tool); };
        inkToolbar_->onUndoRequested = [overlay] { overlay->undo(); };
        inkToolbar_->onRedoRequested = [overlay] { overlay->redo(); };
        inkToolbar_->onClearPageRequested = [this, overlay] { overlay->clearPage(bridge_.currentPage()); };
        inkToolbar_->onCloseRequested = [this] { setInkTool(PdfInkOverlay::Read); };
        connect(inkToggle_, &QPushButton::clicked, this, [this](bool on) {
            setInkTool(on ? bridge_.inkOverlay->lastDrawTool() : PdfInkOverlay::Read);
        });
        body_->dismissPanel = [this] {
            tocButton_->setChecked(false);
            setFindBarVisible(false);
        };
        body_->panelHeight = [this](int width) {
            QWidget *panel = body_->currentPanel();
            if (panel == findBar_) {
                auto *layout = findBar_->layout();
                const auto m = layout->contentsMargins();
                return m.top() + layout->itemAt(0)->sizeHint().height() + layout->spacing()
                    + layout->itemAt(1)->sizeHint().height() + m.bottom();
            }
            if (panel == tocPanel_) {
                auto *layout = tocPanel_->layout();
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
            Q_UNUSED(width);
            return body_->height();
        };
        connect(tocTree_, &QTreeWidget::itemExpanded, this, [this] {
            QTimer::singleShot(0, body_, &ReaderBody::updatePanelGeometry);
        });
        connect(tocTree_, &QTreeWidget::itemCollapsed, this, [this] {
            QTimer::singleShot(0, body_, &ReaderBody::updatePanelGeometry);
        });
        rootLayout->addWidget(body_, 1);

        chrome_ = new ReaderChrome(this, appHeader_, brandRow, rootLayout, quick_, [this] {
            tocButton_->setChecked(false);
            setFindBarVisible(false);
        }, caption_, "pdfToolOrder",
           {{"contents", tocButton_}, {"search", findToggleButton_}, {"appearance", settingsButton}});

        // Timers for debounced progress sync, reading session idle end, and leave flush
        saveTimer_.setSingleShot(true);
        saveTimer_.setInterval(550);
        connect(&saveTimer_, &QTimer::timeout, this, [this] { flushRecordSync(); });

        idleTimer_.setSingleShot(true);
        idleTimer_.setInterval(int(kIdleLimitMs));
        connect(&idleTimer_, &QTimer::timeout, this, [this] {
            if (!liveStartIso_.isEmpty()) {
                endLiveSession(lastActivityMs_);
                flushRecordSync();
            }
        });

        leaveTimer_.setSingleShot(true);
        leaveTimer_.setInterval(1500);
        connect(&leaveTimer_, &QTimer::timeout, this, [this] { finishLeave(); });

        searchDebounce_.setSingleShot(true);
        searchDebounce_.setInterval(180);
        connect(&searchDebounce_, &QTimer::timeout, this, [this] {
            bridge_.setSearchQuery(searchEdit_->text());
        });

        // Toolbar connections
        connect(brandButton_, &QPushButton::clicked, this, [this] {
            tocButton_->setChecked(false);
            setFindBarVisible(false);
            if (onShelfRequested) onShelfRequested();
        });
        connect(tocButton_, &QPushButton::toggled, this, [this](bool checked) {
            if (checked) {
                setFindBarVisible(false);
                body_->showPanel(tocPanel_);
            } else {
                body_->hidePanel(tocPanel_);
            }
        });
        connect(findToggleButton_, &QPushButton::toggled, this, [this](bool checked) {
            setFindBarVisible(checked);
        });
        connect(findCloseButton_, &QPushButton::clicked, this, [this] {
            setFindBarVisible(false);
        });
        connect(prevPageButton_, &QPushButton::clicked, this, [this] {
            if (bridge_.pageCount() <= 0) return;
            if (isMangaPagedActive()) {
                const int curSpread = bridge_.spreadIndexForPage(bridge_.currentPage());
                const int maxSpread = std::max(0, bridge_.spreadCount() - 1);
                if (curSpread < maxSpread) {
                    bridge_.jumpToPage(bridge_.firstPageOfSpread(curSpread + 1));
                    bridge_.reportActivity();
                }
            } else if (bridge_.currentPage() > 0) {
                bridge_.jumpToPage(bridge_.currentPage() - 1);
                bridge_.reportActivity();
            }
        });
        connect(nextPageButton_, &QPushButton::clicked, this, [this] {
            if (bridge_.pageCount() <= 0) return;
            if (isMangaPagedActive()) {
                const int curSpread = bridge_.spreadIndexForPage(bridge_.currentPage());
                if (curSpread > 0) {
                    bridge_.jumpToPage(bridge_.firstPageOfSpread(curSpread - 1));
                    bridge_.reportActivity();
                }
            } else if (bridge_.currentPage() < bridge_.pageCount() - 1) {
                bridge_.jumpToPage(bridge_.currentPage() + 1);
                bridge_.reportActivity();
            }
        });
        connect(pageSpin_, &QSpinBox::valueChanged, this, [this](int oneBased) {
            if (syncingPageSpin_) return;
            bridge_.jumpToPage(oneBased - 1);
        });
        connect(zoomOutButton_, &QPushButton::clicked, this, [this] { bridge_.stepZoom(1.0 / 1.1); });
        connect(zoomInButton_, &QPushButton::clicked, this, [this] { bridge_.stepZoom(1.1); });
        connect(zoomCombo_, &QComboBox::activated, this, [this](int index) {
            if (syncingZoomCombo_ || index < 0) return;
            const QString data = zoomCombo_->itemData(index).toString();
            if (data == QStringLiteral("auto") ||
                data == QStringLiteral("page-actual") ||
                data == QStringLiteral("page-fit") ||
                data == QStringLiteral("page-width")) {
                bridge_.applyZoomMode(data);
            } else {
                bool ok = false;
                const double val = data.toDouble(&ok);
                if (ok && val > 0.0) {
                    bridge_.setCustomZoom(val);
                }
            }
            if (quick_) quick_->setFocus();
        });
        connect(rotateButton_, &QPushButton::clicked, this, [this] { bridge_.rotateClockwise(); });
        connect(mangaEnableAction_, &QAction::triggered, this, [this](bool checked) {
            bridge_.setMangaMode(checked);
            if (quick_) quick_->setFocus();
        });
        connect(mangaPagedAction_, &QAction::triggered, this, [this](bool checked) {
            bridge_.setMangaPaged(checked);
            if (quick_) quick_->setFocus();
        });
        connect(mangaTiledAction_, &QAction::triggered, this, [this](bool checked) {
            bridge_.setMangaTiled(checked);
            if (quick_) quick_->setFocus();
        });
        connect(mangaCoverPairingAction_, &QAction::triggered, this, [this](bool checked) {
            bridge_.setMangaCoverPairing(checked);
            if (quick_) quick_->setFocus();
        });
        connect(exportAction_, &QAction::triggered, this, [this] { exportMarkdown(); });
        connect(searchEdit_, &QLineEdit::textChanged, this, [this](const QString &) {
            searchDebounce_.start();
        });
        connect(searchEdit_, &QLineEdit::returnPressed, this, [this] {
            searchDebounce_.stop();
            bridge_.setSearchQuery(searchEdit_->text());
            bridge_.nextSearchResult();
        });
        connect(prevMatchButton_, &QPushButton::clicked, this, [this] { bridge_.prevSearchResult(); });
        connect(nextMatchButton_, &QPushButton::clicked, this, [this] { bridge_.nextSearchResult(); });
        connect(tocTree_, &QTreeWidget::itemClicked, this, [this](QTreeWidgetItem *item, int) {
            if (!item) return;
            bool ok = false;
            const int page = item->data(0, Qt::UserRole).toInt(&ok);
            if (ok && page >= 0) bridge_.jumpToPage(page);
        });

        // Bridge signals
        connect(&bridge_, &PdfBridge::documentChanged, this, [this] {
            updatePageControls();
            updateMangaControls();
            syncZoomCombo();
        });
        connect(&bridge_, &PdfBridge::mangaChanged, this, [this] {
            updateMangaControls();
            updatePageControls();
        });
        connect(&bridge_, &PdfBridge::currentPageChanged, this, [this] {
            updatePageControls();
            handlePageChanged(bridge_.currentPage());
            if (inkToolbar_ && bridge_.inkOverlay) {
                inkToolbar_->setHistoryState(bridge_.inkOverlay->canUndo(),
                                             bridge_.inkOverlay->canRedo(),
                                             bridge_.inkOverlay->hasInk(bridge_.currentPage()));
            }
        });
        connect(&bridge_, &PdfBridge::zoomChanged, this, [this] { syncZoomCombo(); });
        connect(&bridge_, &PdfBridge::zoomModeChanged, this, [this] { syncZoomCombo(); });
        connect(&bridge_, &PdfBridge::bookmarksReady, this, [this] { populateBookmarks(); });
        connect(&bridge_, &PdfBridge::searchSummaryChanged, this, [this](int current, int total) {
            if (total <= 0) {
                searchCountLabel_->setText(searchEdit_->text().trimmed().isEmpty() ? QString{} : QStringLiteral("0/0"));
                prevMatchButton_->setEnabled(false);
                nextMatchButton_->setEnabled(false);
            } else {
                searchCountLabel_->setText(QStringLiteral("%1/%2").arg(current).arg(total));
                prevMatchButton_->setEnabled(true);
                nextMatchButton_->setEnabled(true);
            }
        });
        connect(&bridge_, &PdfBridge::userActivity, this, [this] { recordUserActivity(); });

        // Shortcuts
        auto *findShortcut = new QShortcut(QKeySequence::Find, this);
        findShortcut->setContext(Qt::WidgetWithChildrenShortcut);
        connect(findShortcut, &QShortcut::activated, this, [this] {
            setFindBarVisible(true);
        });
        auto *findEscShortcut = new QShortcut(QKeySequence(Qt::Key_Escape), findBar_);
        findEscShortcut->setContext(Qt::WidgetWithChildrenShortcut);
        connect(findEscShortcut, &QShortcut::activated, this, [this] {
            setFindBarVisible(false);
        });
        auto *zoomInShortcut = new QShortcut(QKeySequence::ZoomIn, this);
        zoomInShortcut->setContext(Qt::WidgetWithChildrenShortcut);
        connect(zoomInShortcut, &QShortcut::activated, this, [this] { bridge_.stepZoom(1.1); });
        auto *zoomOutShortcut = new QShortcut(QKeySequence::ZoomOut, this);
        zoomOutShortcut->setContext(Qt::WidgetWithChildrenShortcut);
        connect(zoomOutShortcut, &QShortcut::activated, this, [this] { bridge_.stepZoom(1.0 / 1.1); });
        auto *fitShortcut = new QShortcut(QKeySequence(Qt::CTRL | Qt::Key_0), this);
        fitShortcut->setContext(Qt::WidgetWithChildrenShortcut);
        connect(fitShortcut, &QShortcut::activated, this, [this] {
            bridge_.applyZoomMode(QStringLiteral("auto"));
        });

        auto inTextInput = [this] {
            QWidget *fw = QApplication::focusWidget();
            return fw && (qobject_cast<QLineEdit *>(fw) || qobject_cast<QAbstractSpinBox *>(fw));
        };
        auto *undoShortcut = new QShortcut(QKeySequence::Undo, this);
        undoShortcut->setContext(Qt::WidgetWithChildrenShortcut);
        connect(undoShortcut, &QShortcut::activated, this, [this, inTextInput] {
            if (inTextInput() || !bridge_.inkOverlay || !bridge_.inkOverlay->canUndo()) return;
            bridge_.inkOverlay->undo();
        });
        auto *redoShortcut = new QShortcut(QKeySequence::Redo, this);
        redoShortcut->setContext(Qt::WidgetWithChildrenShortcut);
        connect(redoShortcut, &QShortcut::activated, this, [this, inTextInput] {
            if (inTextInput() || !bridge_.inkOverlay || !bridge_.inkOverlay->canRedo()) return;
            bridge_.inkOverlay->redo();
        });
        auto *redoAltShortcut = new QShortcut(QKeySequence(Qt::CTRL | Qt::Key_Y), this);
        redoAltShortcut->setContext(Qt::WidgetWithChildrenShortcut);
        connect(redoAltShortcut, &QShortcut::activated, this, [this, inTextInput] {
            if (inTextInput() || !bridge_.inkOverlay || !bridge_.inkOverlay->canRedo()) return;
            bridge_.inkOverlay->redo();
        });
        auto bindInkKey = [&](Qt::Key key, PdfInkOverlay::Tool target) {
            auto *sc = new QShortcut(QKeySequence(key), this);
            sc->setContext(Qt::WidgetWithChildrenShortcut);
            connect(sc, &QShortcut::activated, this, [this, inTextInput, target] {
                if (inTextInput() || !bridge_.inkOverlay || bridge_.inkOverlay->tool() == PdfInkOverlay::Read) return;
                setInkTool(target);
            });
        };
        bindInkKey(Qt::Key_P, PdfInkOverlay::Pen);
        bindInkKey(Qt::Key_H, PdfInkOverlay::Highlighter);
        bindInkKey(Qt::Key_E, PdfInkOverlay::Eraser);
        auto *toggleEraserShortcut = new QShortcut(QKeySequence(Qt::CTRL | Qt::SHIFT | Qt::Key_F8), this);
        toggleEraserShortcut->setContext(Qt::WidgetWithChildrenShortcut);
        toggleEraserShortcut->setAutoRepeat(false);
        connect(toggleEraserShortcut, &QShortcut::activated, this, [this, inTextInput] {
            if (inTextInput() || !bridge_.inkOverlay) return;
            const auto tool = bridge_.inkOverlay->tool();
            setInkTool(tool == PdfInkOverlay::Eraser ? PdfInkOverlay::Pen : PdfInkOverlay::Eraser);
        });
        auto *inkEscShortcut = new QShortcut(QKeySequence(Qt::Key_Escape), this);
        inkEscShortcut->setContext(Qt::WidgetWithChildrenShortcut);
        connect(inkEscShortcut, &QShortcut::activated, this, [this] {
            if (body_->currentPanel() == findBar_) {
                setFindBarVisible(false);
                return;
            }
            if (bridge_.inkOverlay && bridge_.inkOverlay->tool() != PdfInkOverlay::Read) {
                setInkTool(PdfInkOverlay::Read);
            }
        });

        syncZoomCombo();
        setTheme(themePalette(false), QString{});
    }

    ~NativePdfReader() override {
        cancelActiveDownload();
        saveTimer_.stop();
        idleTimer_.stop();
        leaveTimer_.stop();
        if (quick_) quick_->setSource(QUrl());
        bridge_.closeDocument();
    }

    PdfBridge &bridge() { return bridge_; }
    QQuickWidget *quickWidget() const { return quick_; }

    void setTheme(const ThemePalette &palette, const QString &mode) {
        for (auto *action : appearanceGroup_->actions()) {
            if (action->data().toString() == mode) action->setChecked(true);
        }
        WebButton::setTheme(palette);
        bridge_.setTheme(palette);
        if (quick_) quick_->setClearColor(palette.bg);
        body_->setPanelTheme(palette);
        if (inkToolbar_) inkToolbar_->applyTheme(palette);
        setStyleSheet(QStringLiteral(
            "QWidget#nativePdfReader { background: %1; color: %7; border-radius: 0; }"
            "QWidget#pdfAppHeader { background: transparent; border-bottom: none; border-radius: 0; }"
            "QPushButton#pdfBrandButton {"
            "  background: transparent; color: %7; border: none; border-radius: 0; padding: 0 2px; text-align: left;"
            "}"
            "QPushButton#pdfBrandButton:hover { color: %10; background: transparent; }"
            "QWidget#pdfToolbar { background: transparent; border: none; border-radius: 0; }"
            "QWidget#pdfFindBar { background: %3; border-right: 1px solid %5; border-radius: 0; }"
            "QWidget#pdfTocPanel { background: %2; border-right: 1px solid %5; border-radius: 0; }"
            "QTreeWidget { background: %2; color: %7; border: none; border-radius: 0; }"
            "QTreeWidget::item { padding: 4px 6px; border-radius: 0; }"
            "QTreeWidget::item:selected { background: %4; color: %7; }"
            "QLabel#pdfTocTitle { color: %7; font-weight: 600; font-size: 13px; padding: 2px 4px; }"
            "QLabel#pdfMutedLabel { color: %8; font-size: 12px; }"
            "QPushButton {"
            "  background: %3; color: %7; border: 1px solid %6; border-radius: 0; padding: 4px 10px;"
            "}"
            "QPushButton:hover { background: %4; }"
            "QPushButton:disabled { color: %9; }"
            "QPushButton#pdfIconButton, QPushButton[pdfIcon=\"true\"], QPushButton#pdfSecondaryButton {"
            "  background: transparent; color: %7; border: 1px solid transparent; border-radius: 0; padding: 0;"
            "  font-size: 14px;"
            "}"
            "QPushButton#pdfIconButton:hover, QPushButton[pdfIcon=\"true\"]:hover, QPushButton#pdfSecondaryButton:hover {"
            "  background: %4; border-color: transparent;"
            "}"
            "QPushButton#pdfIconButton:checked, QPushButton[pdfIcon=\"true\"]:checked,"
            "QPushButton#pdfSecondaryButton[mangaActive=\"true\"] {"
            "  background: %4; color: %7; border-color: transparent;"
            "}"
            "QPushButton#pdfIconButton:disabled, QPushButton[pdfIcon=\"true\"]:disabled {"
            "  color: %9; background: transparent; border-color: transparent;"
            "}"
            "QPushButton#pdfSecondaryButton::menu-indicator { image: none; width: 0; }"
            "QPushButton#pdfFindNavButton {"
            "  background: %2; color: %7; border: 1px solid %6; border-radius: 0; padding: 2px 10px; font-size: 12px;"
            "}"
            "QPushButton#pdfFindNavButton:hover { background: %4; }"
            "QPushButton#pdfFindNavButton:disabled { color: %9; }"
            "QComboBox#pdfZoomCombo {"
            "  background: %3; color: %7; border: 1px solid %6; border-radius: 0; padding: 2px 20px 2px 8px;"
            "  font-size: 12px;"
            "}"
            "QComboBox#pdfZoomCombo:hover { background: %4; }"
            "QComboBox#pdfZoomCombo::drop-down {"
            "  subcontrol-origin: padding; subcontrol-position: top right; width: 18px;"
            "  border-left: 1px solid %5; border-radius: 0; background: transparent;"
            "}"
            "QComboBox#pdfZoomCombo QAbstractItemView {"
            "  background: %2; color: %7; border: 1px solid %6; border-radius: 0;"
            "  selection-background-color: %4; selection-color: %7; outline: 0;"
            "}"
            "QMenu { background: %2; color: %7; border: 1px solid %6; border-radius: 0; padding: 3px 0; }"
            "QMenu::item { padding: 6px 24px 6px 12px; border-radius: 0; }"
            "QMenu::item:selected { background: %4; }"
            "QMenu::separator { height: 1px; background: %5; margin: 4px 0; }"
            "QSpinBox#pdfPageSpin, QLineEdit#pdfSearchEdit {"
            "  background: %3; color: %7; border: 1px solid %6; border-radius: 0; padding: 2px 6px; font-size: 12px;"
            "}"
            "QSpinBox#pdfPageSpin:focus, QLineEdit#pdfSearchEdit:focus { border-color: %10; }"
            "QSplitter::handle { background: %5; }")
            .arg(palette.bg.name(),
                 palette.paper.name(),
                 palette.surface.name(),
                 palette.surface2.name(),
                 palette.line.name(),
                 palette.lineStrong.name(),
                 palette.ink.name(),
                 palette.ink2.name(),
                 palette.ink3.name(),
                 palette.accent.name()) + readerToolStyle(palette));
    }

    void openBook(const QString &id, const QString &title) {
        if (id.isEmpty()) return;
        cancelActiveDownload();
        saveTimer_.stop();
        idleTimer_.stop();

        if (!bookId_.isEmpty() && bookId_ != id) {
            if (!liveStartIso_.isEmpty()) endLiveSession(QDateTime::currentMSecsSinceEpoch());
            if (dirtyRecord_) flushRecordSync();
        }

        bookId_ = id;
        bookTitle_ = title.isEmpty() ? id : title;
        chrome_->setImmersive(false);
        caption_->showCaption(bookTitle_);
        if (onTitleChanged) onTitleChanged(bookTitle_);

        resetSessionAndRecord();
        tocTree_->clear();
        tocEmptyLabel_->hide();
        searchEdit_->clear();
        searchCountLabel_->clear();
        setFindBarVisible(false);
        openInk(id);
        bridge_.setBookId(id);
        bridge_.closeDocument();
        bridge_.setLoadingState(true, QStringLiteral("正在加载 PDF…"));

        ++openToken_;
        const int token = openToken_;

        // Fetch reading record in parallel with PDF stream download
        fetchRecordOnOpen(token);

        // Stream PDF from local server to a temporary file
        tempFile_ = std::make_unique<QTemporaryFile>(QDir::tempPath() + QStringLiteral("/readtrail-XXXXXX.pdf"));
        tempFile_->setAutoRemove(true);
        if (!tempFile_->open()) {
            bridge_.setLoadingState(false, QStringLiteral("无法创建临时文件"));
            return;
        }

        const QString encoded = QString::fromLatin1(QUrl::toPercentEncoding(id));
        const QUrl url = origin_.resolved(QUrl(QStringLiteral("/api/books/") + encoded + QStringLiteral("?format=pdf")));
        auto *reply = network_.get(QNetworkRequest(url));
        activeDownload_ = reply;

        connect(reply, &QNetworkReply::readyRead, this, [this, reply, token] {
            if (token != openToken_ || !tempFile_) return;
            const QByteArray chunk = reply->readAll();
            if (!chunk.isEmpty()) tempFile_->write(chunk);
        });
        connect(reply, &QNetworkReply::finished, this, [this, reply, token] {
            if (activeDownload_ == reply) activeDownload_ = nullptr;
            const auto err = reply->error();
            const QByteArray tail = reply->readAll();
            reply->deleteLater();
            if (token != openToken_) return;
            if (err != QNetworkReply::NoError || !tempFile_) {
                bridge_.setLoadingState(false, QStringLiteral("PDF 加载失败"));
                return;
            }
            if (!tail.isEmpty()) tempFile_->write(tail);
            tempFile_->flush();
            loadTempPdfWithPasswordPrompt(tempFile_->fileName());
        });
    }

    bool openLocalFile(const QString &filePath, const QString &title = {}) {
        cancelActiveDownload();
        bookId_.clear();
        bookTitle_ = title.isEmpty() ? QFileInfo(filePath).fileName() : title;
        chrome_->setImmersive(false);
        caption_->showCaption(bookTitle_);
        resetSessionAndRecord();
        tocTree_->clear();
        searchEdit_->clear();
        searchCountLabel_->clear();
        setFindBarVisible(false);
        openInk("local:" + QFileInfo(filePath).canonicalFilePath());
        bridge_.setBookId(QString{});
        bridge_.closeDocument();
        const auto err = bridge_.loadFile(filePath);
        if (err == QPdfDocument::Error::None) {
            documentReady_ = true;
            updatePageControls();
            return true;
        }
        bridge_.setLoadingState(false, QStringLiteral("无法打开本地 PDF"));
        return false;
    }

    void leave(std::function<void()> done) {
        cancelActiveDownload();
        saveTimer_.stop();
        idleTimer_.stop();

        if (!bookId_.isEmpty()) {
            if (!liveStartIso_.isEmpty()) {
                endLiveSession(QDateTime::currentMSecsSinceEpoch());
            }
            if (dirtyRecord_) {
                leaveCallback_ = std::move(done);
                leaveTimer_.start();
                flushRecordSync([this] { finishLeave(); });
                return;
            }
        }
        if (done) done();
    }

    std::function<void()> onShelfRequested;
    std::function<void(const QString &)> onTitleChanged;
    std::function<void(const QString &)> onThemeModeChanged;
    std::function<void()> onPhoneConnectionRequested;
    std::function<void()> onAiSettingsRequested;

private:
    static QString isoNow(qint64 ms = -1) {
        const QDateTime dt = (ms >= 0) ? QDateTime::fromMSecsSinceEpoch(ms, QTimeZone::utc())
                                       : QDateTime::currentDateTimeUtc();
        return dt.toString(Qt::ISODateWithMs);
    }

    static qint64 parseIsoMs(const QString &iso) {
        if (iso.isEmpty()) return 0;
        QDateTime dt = QDateTime::fromString(iso, Qt::ISODateWithMs);
        if (!dt.isValid()) dt = QDateTime::fromString(iso, Qt::ISODate);
        return dt.isValid() ? dt.toMSecsSinceEpoch() : 0;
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

    void resetSessionAndRecord() {
        liveSessionCursor_.reset();
        record_ = emptyRecord();
        documentReady_ = false;
        recordReady_ = false;
        userMoved_ = false;
        restoredPosition_ = false;
        dirtyRecord_ = false;
        liveStartIso_.clear();
        liveStartMs_ = 0;
        lastActivityMs_ = 0;
    }

    void cancelActiveDownload() {
        if (activeDownload_) {
            activeDownload_->abort();
            activeDownload_->deleteLater();
            activeDownload_ = nullptr;
        }
    }

    void loadTempPdfWithPasswordPrompt(const QString &filePath) {
        QString password;
        for (int attempt = 0; attempt < 4; ++attempt) {
            const bool restore = recordReady_ && !userMoved_;
            const auto err = bridge_.loadFile(filePath, password, restore ? savedPage() : 0);
            if (err == QPdfDocument::Error::None) {
                documentReady_ = true;
                restoredPosition_ = restore;
                updatePageControls();
                maybeRestoreSavedPage();
                return;
            }
            if (err == QPdfDocument::Error::IncorrectPassword) {
                bool ok = false;
                password = QInputDialog::getText(
                    this, QStringLiteral("输入 PDF 密码"),
                    attempt == 0 ? QStringLiteral("此 PDF 已加密，请输入打开密码：")
                                 : QStringLiteral("密码不正确，请重试："),
                    QLineEdit::Password, QString{}, &ok);
                if (!ok) {
                    bridge_.setLoadingState(false, QStringLiteral("已取消密码解锁"));
                    return;
                }
                continue;
            }
            bridge_.setLoadingState(false, QStringLiteral("无法解析 PDF 文件"));
            return;
        }
        bridge_.setLoadingState(false, QStringLiteral("密码错误次数过多"));
    }

    void fetchRecordOnOpen(int token) {
        if (bookId_.isEmpty()) return;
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
                QJsonObject merged = doc.object();
                if (userMoved_) {
                    merged.insert(QStringLiteral("position"), record_.value(QStringLiteral("position")));
                    merged.insert(QStringLiteral("positionAt"), record_.value(QStringLiteral("positionAt")));
                }
                if (!liveStartIso_.isEmpty()) {
                    bool hasLive = false;
                    for (const auto &val : merged.value(QStringLiteral("sessions")).toArray()) {
                        if (val.toObject().value(QStringLiteral("start")).toString() == liveStartIso_) {
                            hasLive = true;
                            break;
                        }
                    }
                    if (!hasLive) {
                        QJsonArray sessions = merged.value(QStringLiteral("sessions")).toArray();
                        for (const auto &val : record_.value(QStringLiteral("sessions")).toArray()) {
                            if (val.toObject().value(QStringLiteral("start")).toString() == liveStartIso_) {
                                sessions.append(val);
                                break;
                            }
                        }
                        merged.insert(QStringLiteral("sessions"), sessions);
                    }
                }
                liveSessionCursor_.reset();
                record_ = merged;
            }
            recordReady_ = true;
            maybeRestoreSavedPage();
        });
    }

    int savedPage() const {
        return record_.value(QStringLiteral("position")).toObject().value(QStringLiteral("block")).toInt(0);
    }

    void maybeRestoreSavedPage() {
        if (!documentReady_ || !recordReady_ || restoredPosition_ || userMoved_) return;
        restoredPosition_ = true;
        const int savedBlock = savedPage();
        const int count = bridge_.pageCount();
        if (count > 0 && savedBlock > 0) {
            restoringNow_ = true;
            bridge_.jumpToPage(std::clamp(savedBlock, 0, count - 1));
            restoringNow_ = false;
        }
    }

    void handlePageChanged(int page) {
        if (!documentReady_ || restoringNow_ || bookId_.isEmpty()) return;
        const int prevBlock = record_.value(QStringLiteral("position")).toObject()
                                  .value(QStringLiteral("block")).toInt(-1);
        if (prevBlock == page) return;

        userMoved_ = true;
        const QString now = isoNow();
        const QJsonObject pos{{QStringLiteral("block"), page}, {QStringLiteral("offset"), 0}};
        record_.insert(QStringLiteral("position"), pos);
        record_.insert(QStringLiteral("positionAt"), now);
        updateLiveSessionTo(pos);
        dirtyRecord_ = true;
        saveTimer_.start();
        recordUserActivity();
    }

    void recordUserActivity() {
        if (!documentReady_ || bookId_.isEmpty()) return;
        const qint64 nowMs = QDateTime::currentMSecsSinceEpoch();
        lastActivityMs_ = nowMs;
        if (liveStartIso_.isEmpty()) {
            liveStartMs_ = nowMs;
            liveSessionCursor_.reset();
            liveStartIso_ = isoNow(nowMs);
            const QJsonObject pos{{QStringLiteral("block"), bridge_.currentPage()}, {QStringLiteral("offset"), 0}};
            QJsonArray sessions = record_.value(QStringLiteral("sessions")).toArray();
            sessions.append(QJsonObject{
                {QStringLiteral("start"), liveStartIso_},
                {QStringLiteral("end"), QJsonValue::Null},
                {QStringLiteral("from"), pos},
                {QStringLiteral("to"), pos},
            });
            record_.insert(QStringLiteral("sessions"), sessions);
        }
        idleTimer_.start();
    }

    void updateLiveSessionTo(const QJsonObject &pos) {
        if (liveStartIso_.isEmpty()) return;
        liveSessionCursor_.update(record_, liveStartIso_, pos);
    }

    void endLiveSession(qint64 endMs) {
        if (liveStartIso_.isEmpty()) return;
        const QString startIso = std::exchange(liveStartIso_, {});
        const qint64 startMs = std::exchange(liveStartMs_, 0);
        const qint64 clampedEnd = std::max(endMs, startMs);
        const bool qualified = (clampedEnd - startMs) >= kMinSessionMs;
        const QString endIso = isoNow(clampedEnd);

        QJsonArray sessions = record_.value(QStringLiteral("sessions")).toArray();
        QJsonArray next;
        for (const auto &val : sessions) {
            QJsonObject s = val.toObject();
            if (s.value(QStringLiteral("start")).toString() == startIso) {
                if (qualified) {
                    s.insert(QStringLiteral("end"), endIso);
                    next.append(s);
                    dirtyRecord_ = true;
                }
            } else {
                next.append(s);
            }
        }
        record_.insert(QStringLiteral("sessions"), next);
    }

    QJsonObject storedRecordSnapshot() const {
        QJsonObject copy = record_;
        if (liveStartIso_.isEmpty()) return copy;
        const qint64 nowMs = QDateTime::currentMSecsSinceEpoch();
        if ((nowMs - liveStartMs_) >= kMinSessionMs) return copy;
        QJsonArray filtered;
        for (const auto &val : copy.value(QStringLiteral("sessions")).toArray()) {
            const QJsonObject s = val.toObject();
            if (s.value(QStringLiteral("start")).toString() != liveStartIso_) {
                filtered.append(s);
            }
        }
        copy.insert(QStringLiteral("sessions"), filtered);
        return copy;
    }

    void flushRecordSync(std::function<void()> onDone = {}) {
        if (bookId_.isEmpty()) {
            if (onDone) onDone();
            return;
        }
        if (documentReady_) rememberShelfProgress(bookId_, bridge_.currentPage(), bridge_.pageCount());
        dirtyRecord_ = false;
        const QString id = bookId_;
        const QString encoded = QString::fromLatin1(QUrl::toPercentEncoding(id));
        const QJsonObject payload = storedRecordSnapshot();
        const QString now = isoNow();

        auto pending = std::make_shared<int>(2);
        auto doneShared = std::make_shared<std::function<void()>>(std::move(onDone));
        auto markOne = [pending, doneShared] {
            if (--(*pending) == 0 && *doneShared) {
                auto cb = std::exchange(*doneShared, {});
                cb();
            }
        };

        QNetworkRequest recReq(origin_.resolved(QUrl(QStringLiteral("/api/records/") + encoded)));
        recReq.setHeader(QNetworkRequest::ContentTypeHeader, QByteArrayLiteral("application/json"));
        auto *recReply = network_.post(recReq, QJsonDocument(payload).toJson(QJsonDocument::Compact));
        connect(recReply, &QNetworkReply::finished, this, [this, recReply, id, markOne] {
            const auto doc = QJsonDocument::fromJson(recReply->readAll());
            if (recReply->error() == QNetworkReply::NoError && doc.isObject() && bookId_ == id) {
                // Keep live session if active while merging server's notes/sessions
                QJsonObject merged = doc.object();
                if (!liveStartIso_.isEmpty()) {
                    bool hasLive = false;
                    for (const auto &val : merged.value(QStringLiteral("sessions")).toArray()) {
                        if (val.toObject().value(QStringLiteral("start")).toString() == liveStartIso_) {
                            hasLive = true;
                            break;
                        }
                    }
                    if (!hasLive) {
                        QJsonArray sessions = merged.value(QStringLiteral("sessions")).toArray();
                        for (const auto &val : record_.value(QStringLiteral("sessions")).toArray()) {
                            if (val.toObject().value(QStringLiteral("start")).toString() == liveStartIso_) {
                                sessions.append(val);
                                break;
                            }
                        }
                        merged.insert(QStringLiteral("sessions"), sessions);
                    }
                }
                liveSessionCursor_.reset();
                record_ = merged;
            }
            recReply->deleteLater();
            markOne();
        });

        QNetworkRequest lastReq(origin_.resolved(QUrl(QStringLiteral("/api/last"))));
        lastReq.setHeader(QNetworkRequest::ContentTypeHeader, QByteArrayLiteral("application/json"));
        const QJsonObject lastBody{{QStringLiteral("id"), id}, {QStringLiteral("at"), now}};
        auto *lastReply = network_.put(lastReq, QJsonDocument(lastBody).toJson(QJsonDocument::Compact));
        connect(lastReply, &QNetworkReply::finished, this, [lastReply, markOne] {
            lastReply->deleteLater();
            markOne();
        });
    }

    void finishLeave() {
        leaveTimer_.stop();
        if (leaveCallback_) {
            auto cb = std::exchange(leaveCallback_, {});
            cb();
        }
    }

    bool isMangaPagedActive() const {
        return bridge_.mangaMode() && bridge_.mangaPaged() && !bridge_.mangaTiled();
    }

    void resizeEvent(QResizeEvent *event) override {
        QWidget::resizeEvent(event);
        headerLayout_->setDirection(width() < 880 ? QBoxLayout::TopToBottom : QBoxLayout::LeftToRight);
    }

    void setFindBarVisible(bool visible) {
        if (visible) chrome_->setImmersive(false);
        if (findToggleButton_->isChecked() != visible) {
            const bool prevBlocked = findToggleButton_->blockSignals(true);
            findToggleButton_->setChecked(visible);
            findToggleButton_->blockSignals(prevBlocked);
        }
        if (visible) {
            tocButton_->setChecked(false);
            body_->showPanel(findBar_);
            searchEdit_->setFocus();
            searchEdit_->selectAll();
        } else {
            body_->hidePanel(findBar_);
            if (quick_) quick_->setFocus();
        }
    }

    void syncZoomCombo() {
        static constexpr int kStaticZoomItems = 12;
        if (!zoomCombo_) return;
        syncingZoomCombo_ = true;
        const QString mode = bridge_.zoomMode();
        if (mode != QStringLiteral("custom")) {
            while (zoomCombo_->count() > kStaticZoomItems) {
                zoomCombo_->removeItem(zoomCombo_->count() - 1);
            }
            const int idx = zoomCombo_->findData(mode);
            if (idx >= 0) zoomCombo_->setCurrentIndex(idx);
        } else {
            const double z = bridge_.zoom();
            int matchIdx = -1;
            for (int i = 4; i < kStaticZoomItems; ++i) {
                bool ok = false;
                const double itemVal = zoomCombo_->itemData(i).toDouble(&ok);
                if (ok && std::abs(itemVal - z) < 0.002) {
                    matchIdx = i;
                    break;
                }
            }
            if (matchIdx >= 0) {
                while (zoomCombo_->count() > kStaticZoomItems) {
                    zoomCombo_->removeItem(zoomCombo_->count() - 1);
                }
                zoomCombo_->setCurrentIndex(matchIdx);
            } else {
                const QString label = QStringLiteral("%1%").arg(qRound(z * 100.0));
                if (zoomCombo_->count() > kStaticZoomItems) {
                    zoomCombo_->setItemText(kStaticZoomItems, label);
                } else {
                    zoomCombo_->addItem(label, QStringLiteral("custom"));
                }
                zoomCombo_->setCurrentIndex(kStaticZoomItems);
            }
        }
        syncingZoomCombo_ = false;
    }

    void updatePageControls() {
        const int count = bridge_.pageCount();
        syncingPageSpin_ = true;
        pageSpin_->setMaximum(std::max(1, count));
        pageSpin_->setValue(count > 0 ? bridge_.currentPage() + 1 : 1);
        pageSpin_->setEnabled(count > 0);
        syncingPageSpin_ = false;
        pageTotalLabel_->setText(QStringLiteral("/ %1").arg(count));
        const int page = bridge_.currentPage() + 1;
        chrome_->progress->showCaption(count > 0
            ? QStringLiteral("%1%    ·    %2 / %3").arg(qRound(100.0 * page / count)).arg(page).arg(count)
            : QString{});

        if (count <= 0) {
            prevPageButton_->setEnabled(false);
            nextPageButton_->setEnabled(false);
            prevPageButton_->setToolTip(QStringLiteral("上一页"));
            nextPageButton_->setToolTip(QStringLiteral("下一页"));
            return;
        }
        if (isMangaPagedActive()) {
            const int curSpread = bridge_.spreadIndexForPage(bridge_.currentPage());
            const int maxSpread = std::max(0, bridge_.spreadCount() - 1);
            prevPageButton_->setEnabled(curSpread < maxSpread);
            prevPageButton_->setToolTip(QStringLiteral("下一跨页"));
            nextPageButton_->setEnabled(curSpread > 0);
            nextPageButton_->setToolTip(QStringLiteral("上一跨页"));
        } else {
            prevPageButton_->setEnabled(bridge_.currentPage() > 0);
            prevPageButton_->setToolTip(QStringLiteral("上一页"));
            nextPageButton_->setEnabled(bridge_.currentPage() < count - 1);
            nextPageButton_->setToolTip(QStringLiteral("下一页"));
        }
    }

    void updateMangaControls() {
        const bool ready = bridge_.pageCount() > 0;
        const bool enabled = bridge_.mangaMode();
        const bool tiled = enabled && bridge_.mangaTiled();
        const bool paged = enabled && bridge_.mangaPaged() && !bridge_.mangaTiled();
        const bool showCoverPairing = enabled && bridge_.singleCover() && !bridge_.mangaTiled();

        secondaryButton_->setProperty("mangaActive", enabled);
        secondaryButton_->style()->unpolish(secondaryButton_);
        secondaryButton_->style()->polish(secondaryButton_);
        secondaryButton_->update();

        mangaEnableAction_->setEnabled(ready);
        mangaEnableAction_->setChecked(enabled);
        mangaPagedAction_->setVisible(enabled);
        mangaPagedAction_->setChecked(paged);
        mangaTiledAction_->setVisible(enabled);
        mangaTiledAction_->setChecked(tiled);
        mangaCoverPairingAction_->setVisible(showCoverPairing);
        mangaCoverPairingAction_->setChecked(bridge_.mangaCoverPairing());
    }

    void populateBookmarks() {
        tocTree_->clear();
        auto &model = bridge_.bookmarkModel();
        std::function<void(const QModelIndex &, QTreeWidgetItem *)> walk =
            [&](const QModelIndex &parentIdx, QTreeWidgetItem *parentItem) {
                const int rows = model.rowCount(parentIdx);
                for (int r = 0; r < rows; ++r) {
                    const QModelIndex idx = model.index(r, 0, parentIdx);
                    const QString title = model.data(idx, int(QPdfBookmarkModel::Role::Title)).toString().trimmed();
                    const int page = model.data(idx, int(QPdfBookmarkModel::Role::Page)).toInt();
                    auto *item = parentItem
                        ? new QTreeWidgetItem(parentItem, QStringList{title.isEmpty() ? QStringLiteral("第 %1 页").arg(page + 1) : title})
                        : new QTreeWidgetItem(tocTree_, QStringList{title.isEmpty() ? QStringLiteral("第 %1 页").arg(page + 1) : title});
                    item->setData(0, Qt::UserRole, page);
                    walk(idx, item);
                }
            };
        walk(QModelIndex{}, nullptr);
        const bool empty = (tocTree_->topLevelItemCount() == 0);
        tocTree_->setVisible(!empty);
        tocEmptyLabel_->setVisible(empty);
        if (!empty) tocTree_->expandToDepth(1);
        QTimer::singleShot(0, body_, &ReaderBody::updatePanelGeometry);
    }

    void exportWithInk() {
        if (!documentReady_ || !bridge_.pageCount()) {
            QMessageBox::information(this, "导出 PDF", "请等待 PDF 加载完成。");
            return;
        }
        QString dir = QStandardPaths::writableLocation(QStandardPaths::DownloadLocation);
        if (dir.isEmpty()) dir = QDir::homePath();
        QString name = QFileInfo(bookTitle_).fileName();
        if (name.endsWith(".pdf", Qt::CaseInsensitive)) name.chop(4);
        QFileDialog dialog(this, "导出带笔记的 PDF", dir, "PDF (*.pdf)");
        dialog.setAcceptMode(QFileDialog::AcceptSave);
        dialog.setDefaultSuffix("pdf");
        dialog.selectFile(name + "-带笔记.pdf");
        if (!dialog.exec()) return;
        const QString path = dialog.selectedFiles().first();
        QApplication::setOverrideCursor(Qt::WaitCursor);
        const auto error = exportInkPdf(bridge_.inkOverlay->inkForExport(), bridge_.document(),
                                        bridge_.sourcePath(), path);
        QApplication::restoreOverrideCursor();
        if (!error.isEmpty()) QMessageBox::warning(this, "导出 PDF", error);
        else QMessageBox::information(this, "导出成功", "已保存到\n" + path);
    }

    void exportMarkdown() {
        const int count = bridge_.pageCount();
        const int page = bridge_.currentPage();
        const int pct = count > 0 ? std::min(100, qRound((page + 1) * 100.0 / count)) : 0;
        auto posLabel = [](const QJsonObject &pos) {
            return QStringLiteral("第 %1 页").arg(pos.value(QStringLiteral("block")).toInt(0) + 1);
        };

        QStringList lines;
        lines << QStringLiteral("# 阅读记录") << QString{}
              << QStringLiteral("文档：") + bookTitle_
              << QStringLiteral("文档 ID：") + bookId_
              << QStringLiteral("当前位置：第 %1 页（约 %2%）").arg(page + 1).arg(pct)
              << QString{} << QStringLiteral("## 阅读会话") << QString{};

        const qint64 nowMs = QDateTime::currentMSecsSinceEpoch();
        for (const auto &val : record_.value(QStringLiteral("sessions")).toArray()) {
            const QJsonObject s = val.toObject();
            const QString start = s.value(QStringLiteral("start")).toString();
            const QString end = s.value(QStringLiteral("end")).toString();
            if (start == liveStartIso_ && (nowMs - liveStartMs_) < kMinSessionMs) continue;
            const QString endLabel = !end.isEmpty() ? end
                : (start == liveStartIso_ ? QStringLiteral("进行中") : QStringLiteral("结束时间缺失"));
            lines << QStringLiteral("- %1 → %2 · %3 → %4")
                         .arg(start, endLabel,
                              posLabel(s.value(QStringLiteral("from")).toObject()),
                              posLabel(s.value(QStringLiteral("to")).toObject()));
        }

        lines << QString{} << QStringLiteral("## 笔记与画线") << QString{};
        for (const auto &val : record_.value(QStringLiteral("notes")).toArray()) {
            const QJsonObject n = val.toObject();
            const bool isFree = n.contains(QStringLiteral("free")) && n.value(QStringLiteral("free")).isObject();
            const bool isUnderline = n.value(QStringLiteral("underline")).toBool();
            const QString prefix = isFree ? QStringLiteral("自由便签 · ")
                                          : (isUnderline ? QStringLiteral("画线 · ") : QString{});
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

        QString defaultDir = QStandardPaths::writableLocation(QStandardPaths::DownloadLocation);
        if (defaultDir.isEmpty()) defaultDir = QDir::homePath();
        const QString defaultPath = QDir(defaultDir).filePath(bookTitle_ + QStringLiteral(".reading.md"));
        const QString savePath = QFileDialog::getSaveFileName(
            this, QStringLiteral("导出阅读记录"), defaultPath, QStringLiteral("Markdown (*.md);;所有文件 (*)"));
        if (savePath.isEmpty()) return;

        QFile out(savePath);
        if (!out.open(QIODevice::WriteOnly | QIODevice::Truncate | QIODevice::Text)) {
            QMessageBox::warning(this, QStringLiteral("阅迹"), QStringLiteral("无法写入导出文件。"));
            return;
        }
        out.write(lines.join(QLatin1Char('\n')).toUtf8());
        out.close();
    }

    QUrl origin_;
    std::shared_ptr<PdfTextureStore> textures_;
    PdfBridge bridge_;
    QNetworkAccessManager network_;
    QPointer<QNetworkReply> activeDownload_;
    std::unique_ptr<QTemporaryFile> tempFile_;

    ReaderChrome *chrome_ = nullptr;
    ReaderCaption *caption_ = nullptr;
    QBoxLayout *headerLayout_ = nullptr;
    QWidget *appHeader_ = nullptr;
    QPushButton *brandButton_ = nullptr;
    QActionGroup *appearanceGroup_ = nullptr;
    QWidget *toolbar_ = nullptr;
    QPushButton *tocButton_ = nullptr;
    QPushButton *findToggleButton_ = nullptr;
    QPushButton *prevPageButton_ = nullptr;
    QPushButton *nextPageButton_ = nullptr;
    QSpinBox *pageSpin_ = nullptr;
    QLabel *pageTotalLabel_ = nullptr;
    QPushButton *zoomOutButton_ = nullptr;
    QComboBox *zoomCombo_ = nullptr;
    QPushButton *zoomInButton_ = nullptr;
    QPushButton *inkToggle_ = nullptr;
    PdfInkToolbar *inkToolbar_ = nullptr;
    void setInkTool(PdfInkOverlay::Tool tool) {
        inkToggle_->setChecked(tool != PdfInkOverlay::Read);
        bridge_.inkOverlay->setTool(tool);
        if (tool == PdfInkOverlay::Pen || tool == PdfInkOverlay::Highlighter) {
            QSettings(QStringLiteral("readtrail"), QStringLiteral("desktop")).setValue(
                QStringLiteral("pdfInk/lastDrawTool"),
                tool == PdfInkOverlay::Highlighter ? QStringLiteral("highlighter") : QStringLiteral("pen"));
        }
        if (inkToolbar_) {
            inkToolbar_->syncTool(tool);
            inkToolbar_->setHistoryState(bridge_.inkOverlay->canUndo(),
                                         bridge_.inkOverlay->canRedo(),
                                         bridge_.inkOverlay->hasInk(bridge_.currentPage()));
        }
        if (auto *root = quick_->rootObject()) {
            root->setProperty("writing", tool != PdfInkOverlay::Read);
            root->setProperty("erasing", tool == PdfInkOverlay::Eraser);
        }
        quick_->setFocus();
    }
    void openInk(const QString &id) {
        setInkTool(PdfInkOverlay::Read);
        bridge_.inkOverlay->open(id);
    }

    QPushButton *rotateButton_ = nullptr;
    QPushButton *secondaryButton_ = nullptr;
    QMenu *secondaryMenu_ = nullptr;
    QAction *mangaEnableAction_ = nullptr;
    QAction *mangaPagedAction_ = nullptr;
    QAction *mangaTiledAction_ = nullptr;
    QAction *mangaCoverPairingAction_ = nullptr;
    QAction *exportAction_ = nullptr;
    QWidget *findBar_ = nullptr;
    QLineEdit *searchEdit_ = nullptr;
    QLabel *searchCountLabel_ = nullptr;
    QPushButton *prevMatchButton_ = nullptr;
    QPushButton *nextMatchButton_ = nullptr;
    QPushButton *findCloseButton_ = nullptr;

    ReaderBody *body_ = nullptr;
    QWidget *tocPanel_ = nullptr;
    QTreeWidget *tocTree_ = nullptr;
    QLabel *tocEmptyLabel_ = nullptr;
    QQuickWidget *quick_ = nullptr;

    QString bookId_;
    QString bookTitle_;
    QJsonObject record_;
    int openToken_ = 0;
    bool documentReady_ = false;
    bool recordReady_ = false;
    bool userMoved_ = false;
    bool restoredPosition_ = false;
    bool restoringNow_ = false;
    bool dirtyRecord_ = false;
    bool syncingPageSpin_ = false;
    bool syncingZoomCombo_ = false;

    LiveSessionCursor liveSessionCursor_;
    QString liveStartIso_;
    qint64 liveStartMs_ = 0;
    qint64 lastActivityMs_ = 0;

    QTimer saveTimer_;
    QTimer idleTimer_;
    QTimer leaveTimer_;
    QTimer searchDebounce_;
    std::function<void()> leaveCallback_;
};

} // namespace readtrail
