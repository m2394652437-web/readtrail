#include "pdf_reader.h"
#include "text_reader.h"
#include "shelf_bridge.h"
#include "file_picker.h"
#include "vocab_dialog.h"
#include "web_button.h"

#include <QActionGroup>
#include <QFontComboBox>
#include <QLineEdit>
#include <QDialogButtonBox>
#include <QApplication>
#include <QCloseEvent>
#include <QCollator>
#include <QCoreApplication>
#include <QDateTime>
#include <QDialog>
#include <QDir>
#include <QDirIterator>
#include <QElapsedTimer>
#include <QFile>
#include <QFileDialog>
#include <QFileInfo>
#include <QGuiApplication>
#include <QHBoxLayout>
#include <QHash>
#include <QInputDialog>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QLabel>
#include <QLocale>
#include <QMenu>
#include <QMessageBox>
#include <QNetworkAccessManager>
#include <QNetworkReply>
#include <QPixmap>
#include <QPushButton>
#include <QQmlContext>
#include <QQmlError>
#include <QQuickItem>
#include <QQuickWidget>
#include <QRegularExpression>
#include <QScrollArea>
#include <QSet>
#include <QSettings>
#include <QShortcut>
#include <QStackedWidget>
#include <QStyleHints>
#include <QSurfaceFormat>
#include <QTextStream>
#include <QTimer>
#include <QTreeWidget>
#include <QUuid>
#include <QVBoxLayout>
#include <QWidgetAction>
#include <algorithm>
#include <cmath>
#include <functional>
#include <utility>

namespace {

enum class SortMode { Manual, Name, Recent };

QString sortModeToString(SortMode mode) {
    switch (mode) {
    case SortMode::Name: return QStringLiteral("name");
    case SortMode::Recent: return QStringLiteral("recent");
    case SortMode::Manual:
    default:
        return QStringLiteral("manual");
    }
}

SortMode defaultSortMode(const QString &folderId) {
    return folderId.isEmpty() ? SortMode::Manual : SortMode::Name;
}

SortMode sortModeFromString(const QString &value, SortMode fallback = SortMode::Manual) {
    if (value == QStringLiteral("manual")) return SortMode::Manual;
    if (value == QStringLiteral("name")) return SortMode::Name;
    if (value == QStringLiteral("recent")) return SortMode::Recent;
    return fallback;
}

QString sortSettingsKey(const QString &folderId) {
    return folderId.isEmpty() ? QStringLiteral("shelfSortRoot")
                              : QStringLiteral("shelfSort/") + folderId;
}

int folderLean(const QString &id) {
    quint32 seed = 2166136261u;
    for (const QChar ch : id) seed = (seed ^ ch.unicode()) * 16777619u;
    return int((seed >> 24) % 5) - 2;
}

QString resolveQmlPath() {
    const QString envPath = qEnvironmentVariable("READTRAIL_QML").trimmed();
    if (!envPath.isEmpty() && QFileInfo::exists(envPath)) return envPath;
    const QString appLocal = QDir(QCoreApplication::applicationDirPath()).filePath(QStringLiteral("ShelfCanvas.qml"));
    if (QFileInfo::exists(appLocal)) return appLocal;
    const QString cwdPath = QDir::current().filePath(QStringLiteral("desktop/ShelfCanvas.qml"));
    if (QFileInfo::exists(cwdPath)) return cwdPath;
    return envPath.isEmpty() ? cwdPath : envPath;
}

struct Tile {
    QString id;
    QString title;
    QString parent;
    bool folder = false;

    QString key() const { return (folder ? QStringLiteral("group:") : QStringLiteral("book:")) + id; }
};

struct Library {
    QHash<QString, Tile> items;
    QHash<QString, QString> searchText;
    QHash<QString, int> bookCounts;

    QString folderPath(QString id) const {
        QStringList names;
        QSet<QString> seen;
        while (!id.isEmpty() && !seen.contains(id)) {
            seen.insert(id);
            auto folder = items.value("group:" + id);
            names.prepend(folder.title);
            id = folder.parent;
        }
        return names.isEmpty() ? QStringLiteral("我的书架") : names.join(" / ");
    }
    QHash<QString, QVector<QString>> manualChildren;
    QHash<QString, QVector<QString>> children;
    QHash<QString, QVector<QString>> piles;
    QHash<QString, qint64> recentMs;
    QHash<QString, qint64> folderRecentMs;
    QHash<QString, SortMode> sortModes;

    const QVector<QString> &entries(const QString &folder) const {
        static const QVector<QString> empty;
        const auto it = children.constFind(folder);
        return it == children.cend() ? empty : it.value();
    }

    SortMode sortModeFor(const QString &folder) const {
        return sortModes.value(folder, defaultSortMode(folder));
    }

    bool isDescendant(const QString &candidateId, const QString &ancestorId) const {
        if (candidateId.isEmpty() || ancestorId.isEmpty()) return false;
        QString node = candidateId;
        QSet<QString> seen;
        while (!node.isEmpty() && !seen.contains(node)) {
            if (node == ancestorId) return true;
            seen.insert(node);
            const auto it = items.constFind(QStringLiteral("group:") + node);
            if (it == items.cend()) break;
            node = it.value().parent;
        }
        return false;
    }

    static qint64 parseIsoMs(const QString &iso) {
        if (iso.isEmpty()) return 0;
        auto dt = QDateTime::fromString(iso, Qt::ISODateWithMs);
        if (!dt.isValid()) dt = QDateTime::fromString(iso, Qt::ISODate);
        return dt.isValid() ? dt.toMSecsSinceEpoch() : 0;
    }

    qint64 computeFolderRecent(const QString &folderId, QSet<QString> &visiting) {
        const auto cached = folderRecentMs.constFind(folderId);
        if (cached != folderRecentMs.cend()) return cached.value();
        if (visiting.contains(folderId)) return 0;
        visiting.insert(folderId);
        qint64 best = 0;
        for (const auto &key : manualChildren.value(folderId)) {
            const auto &tile = items[key];
            const qint64 ts = tile.folder ? computeFolderRecent(tile.id, visiting) : recentMs.value(tile.id, 0);
            if (ts > best) best = ts;
        }
        visiting.remove(folderId);
        folderRecentMs.insert(folderId, best);
        return best;
    }

    void applySort(const QString &folderId, SortMode mode) {
        sortModes.insert(folderId, mode);
        auto list = manualChildren.value(folderId);
        if (mode != SortMode::Manual && list.size() > 1) {
            QCollator collator(QLocale(QLocale::Chinese, QLocale::China));
            collator.setNumericMode(true);
            collator.setCaseSensitivity(Qt::CaseInsensitive);
            // Resolve each title and timestamp once, outside the comparison loop.
            struct SortEntry {
                QString key;
                QString title;
                qint64 stamp;
            };
            QVector<SortEntry> entries;
            entries.reserve(list.size());
            for (const auto &key : std::as_const(list)) {
                const auto &tile = items[key];
                qint64 stamp = 0;
                if (mode == SortMode::Recent)
                    stamp = tile.folder ? folderRecentMs.value(tile.id) : recentMs.value(tile.id);
                entries.append({key, tile.title, stamp});
            }
            std::sort(entries.begin(), entries.end(), [&](const SortEntry &a, const SortEntry &b) {
                if (a.stamp != b.stamp) return a.stamp > b.stamp;
                const int cmp = collator.compare(a.title, b.title);
                return cmp != 0 ? cmp < 0 : a.key < b.key;
            });
            list.clear();
            list.reserve(entries.size());
            for (auto &entry : entries) list.append(std::move(entry.key));
        }
        children.insert(folderId, std::move(list));
    }

    void rebuildPiles() {
        piles.clear();
        auto buildPile = [&](const QString &folderId) {
            auto &pile = piles[folderId];
            const auto &keys = entries(folderId);
            pile.reserve(keys.size());
            // Match the web shelf: each immediate child contributes one layer.
            for (const auto &key : keys) {
                const auto it = items.constFind(key);
                if (it == items.cend() || !it->folder) {
                    pile.append(it == items.cend() ? QString{} : it->id);
                    continue;
                }
                QSet<QString> seen;
                if (!folderId.isEmpty()) seen.insert(folderId);
                pile.append(firstBook(*it, seen));
            }
        };
        buildPile(QString{});
        for (const auto &tile : std::as_const(items)) {
            if (tile.folder) buildPile(tile.id);
        }
    }

    void resortFolder(const QString &folderId, SortMode mode) {
        applySort(folderId, mode);
        rebuildPiles();
    }

    QString firstBook(const Tile &tile, QSet<QString> &seen) const {
        if (!tile.folder) return tile.id;
        if (seen.contains(tile.id)) return {};
        seen.insert(tile.id);
        for (const auto &child : entries(tile.id)) {
            const auto it = items.constFind(child);
            if (it == items.cend()) continue;
            const auto id = firstBook(*it, seen);
            if (!id.isEmpty()) return id;
        }
        return {};
    }

    void load(const QJsonArray &books, const QJsonObject &layout, const QJsonObject &recentObj = {}) {
        items.clear();
        searchText.clear();
        bookCounts.clear();
        manualChildren.clear();
        children.clear();
        piles.clear();
        recentMs.clear();
        folderRecentMs.clear();
        sortModes.clear();

        const auto recentMap = recentObj.value("recent").toObject();
        for (auto it = recentMap.cbegin(); it != recentMap.cend(); ++it) {
            const qint64 ms = parseIsoMs(it.value().toString());
            if (ms > 0) recentMs.insert(it.key(), ms);
        }

        QVector<QString> input;
        const auto groups = layout.value("groups").toObject();
        for (auto it = groups.cbegin(); it != groups.cend(); ++it) {
            const auto group = it.value().toObject().value("value").toObject();
            if (group.isEmpty()) continue;
            const Tile item{it.key(), group.value("name").toString(), group.value("parentId").toString(), true};
            items.insert(item.key(), item);
            input.append(item.key());
        }
        const auto placement = layout.value("placements").toObject();
        for (const auto book : books) {
            const auto record = book.toObject();
            const auto id = record.value("id").toString();
            if (id.isEmpty() || items.contains("book:" + id)) continue;
            auto name = record.value("name").toString().section('/', -1);
            static const QRegularExpression documentSuffix(QStringLiteral("\\.(?:txt|md|markdown|epub|pdf)$"),
                                                            QRegularExpression::CaseInsensitiveOption);
            static const QRegularExpression downloadSuffix(
                QStringLiteral("\\s+\\(z-library\\.sk,\\s*1lib\\.sk,\\s*z-lib\\.sk\\)(?:\\s+\\([0-9]+\\))?$"),
                QRegularExpression::CaseInsensitiveOption);
            const auto title = name.trimmed().remove(documentSuffix).remove(downloadSuffix).trimmed();
            if (!title.isEmpty()) name = title;
            if (name.isEmpty()) name = id;
            const auto parent = placement.value(id).toObject().value("value").toString();
            const auto metaTitle = record.value("title").toString().trimmed();
            searchText[id] = QStringList{name, metaTitle, record.value("author").toString(),
                                         record.value("name").toString().section('/', -1)}.join('\n');
            const Tile item{id, metaTitle.isEmpty() ? name : metaTitle, parent, false};
            items.insert(item.key(), item);
            input.append(item.key());
        }
        for (const auto &key : input) {
            auto &tile = items[key];
            if (!items.contains("group:" + tile.parent)) tile.parent.clear();
            manualChildren[tile.parent].append(key);
            if (!tile.folder) {
                QSet<QString> seen;
                auto parent = tile.parent;
                while (!parent.isEmpty() && !seen.contains(parent)) {
                    seen.insert(parent);
                    ++bookCounts[parent];
                    parent = items.value("group:" + parent).parent;
                }
            }
        }
        const auto orders = layout.value("orders").toObject();
        for (auto it = manualChildren.begin(); it != manualChildren.end(); ++it) {
            const auto order = orders.value(it.key()).toObject();
            const auto saved = order.value("value").toArray();
            const auto orderedAt = order.value("at").toDouble();
            QSet<QString> pending(it->cbegin(), it->cend());
            QVector<QString> sorted;
            sorted.reserve(it->size());
            for (const auto entry : saved) {
                const auto key = entry.toString();
                if (key.startsWith("book:") &&
                    placement.value(key.mid(5)).toObject().value("at").toDouble() > orderedAt) continue;
                if (pending.remove(key)) sorted.append(key);
            }
            for (const auto &key : *it) {
                if (pending.remove(key)) sorted.append(key);
            }
            *it = std::move(sorted);
        }
        QSet<QString> visiting;
        for (const auto &tile : std::as_const(items)) {
            if (tile.folder) computeFolderRecent(tile.id, visiting);
        }
        QSettings settings(QStringLiteral("readtrail"), QStringLiteral("desktop"));
        auto readMode = [&](const QString &folderId) {
            return sortModeFromString(settings.value(sortSettingsKey(folderId)).toString(), defaultSortMode(folderId));
        };
        applySort(QString{}, readMode(QString{}));
        for (const auto &tile : std::as_const(items)) {
            if (tile.folder) applySort(tile.id, readMode(tile.id));
        }
        rebuildPiles();
    }
};

class ShelfCanvas final : public QWidget {
public:
    ShelfCanvas(QUrl origin, QWidget *parent = nullptr)
        : QWidget(parent), bridge(std::move(origin), this) {
        auto *layout = new QVBoxLayout(this);
        layout->setContentsMargins(0, 0, 0, 0);
        layout->setSpacing(0);

        quick = new QQuickWidget(this);
        auto format = quick->format();
        format.setSamples(4);
        quick->setFormat(format);
        quick->setResizeMode(QQuickWidget::SizeRootObjectToView);
        quick->setClearColor(readtrail::themePalette(false).bg);
        quick->rootContext()->setContextProperty(QStringLiteral("bridge"), &bridge);
        quick->rootContext()->setContextProperty(QStringLiteral("filePicker"), &filePicker);
        connect(&filePicker, &readtrail::FilePickerModel::accepted, this, [this](const QStringList &paths) {
            if (importRequested) importRequested(paths);
        });

        const QString qmlPath = resolveQmlPath();
        quick->setSource(QUrl::fromLocalFile(qmlPath));
        if (quick->status() == QQuickWidget::Error) {
            QTextStream err(stderr);
            err << "QML load error (" << qmlPath << "):" << Qt::endl;
            for (const auto &e : quick->errors()) err << "  " << e.toString() << Qt::endl;
        }
        layout->addWidget(quick, 1);

        bridge.onActivateTile = [this](const QString &key, const QRectF &sourceRect) {
            activateTile(key, sourceRect);
        };
        bridge.onOpenContextMenu = [this](const QString &key, const QPoint &globalPos) {
            if (!contextActions || !library.items.contains(key)) return;
            contextActions(library.items.value(key), globalPos);
        };
        bridge.onMoveIntoFolder = [this](const QString &dragKey, const QString &targetFolderId) {
            if (!moveIntoFolderRequested || !library.items.contains(dragKey)) return;
            moveIntoFolderRequested(library.items.value(dragKey), targetFolderId);
        };
        bridge.onReorder = [this](int fromIndex, int toIndex) {
            if (filtered()) return;
            const int offset = currentFolder().isEmpty() ? 0 : 1;
            const int from = fromIndex - offset;
            const int to = toIndex - offset;
            auto nextOrder = library.entries(currentFolder());
            if (from < 0 || from >= nextOrder.size()) return;
            const QString key = nextOrder.takeAt(from);
            const int targetPos = std::clamp(to > from ? to - 1 : to,
                                             0, int(nextOrder.size()));
            nextOrder.insert(targetPos, key);
            if (reorderRequested) reorderRequested(currentFolder(), nextOrder);
        };
        bridge.onCanDropIntoFolder = [this](const QString &dragKey, const QString &targetFolderId) {
            if (!library.items.contains(dragKey)) return false;
            const auto &dragTile = library.items[dragKey];
            if (targetFolderId == dragTile.parent) return false;
            if (targetFolderId.isEmpty()) return true;
            if (!dragTile.folder) return true;
            return targetFolderId != dragTile.id && !library.isDescendant(targetFolderId, dragTile.id);
        };
        bridge.onGoBack = [this] { reopenOrBack(); };
        bridge.onTransitionActiveChanged = [this](bool) {
            if (navigationChanged) navigationChanged();
        };
        bridge.onBenchmarkFrame = [this](double, bool isInteractive, bool finished) {
            handleBenchmarkFrame(isInteractive, finished);
        };
    }

    void load(const QJsonArray &books, const QJsonObject &layout, const QJsonObject &recentObj = {}) {
        const double prevScroll = bridge.scrollY();
        const QString prevFolder = currentFolder();
        abortDrag();
        library.load(books, layout, recentObj);

        QString parent;
        for (qsizetype i = 0; i < navigation.size(); ++i) {
            const QString key = QStringLiteral("group:") + navigation[i].folder;
            if (!library.entries(parent).contains(key)) {
                navigation.resize(i);
                break;
            }
            parent = navigation[i].folder;
        }

        if (selectionMode) {
            if (currentFolder() != prevFolder) {
                selectedBooks.clear();
            } else {
                const auto currentIds = currentFolderBookIds();
                QSet<QString> valid(currentIds.cbegin(), currentIds.cend());
                selectedBooks.intersect(valid);
            }
        }

        syncToBridge();
        if (selectionMode && selectionChanged) selectionChanged();
        emit bridge.scrollToY(currentFolder() == prevFolder ? prevScroll : 0.0);
        if (navigationChanged) navigationChanged();
    }

    bool filtered() const { return recentOnly || !query.isEmpty(); }
    bool inRecent() const { return recentOnly; }
    double folderScroll() const { return filtered() ? savedScroll : bridge.scrollY(); }
    void restoreScroll(double y) { emit bridge.scrollToY(y); }

    void filter(QString text, bool recent) {
        text = text.trimmed();
        if (query == text && recentOnly == recent) return;
        abortDrag();
        if (selectionMode) setSelectionMode(false);
        if (!filtered()) savedScroll = bridge.scrollY();
        if (recentOnly && query.isEmpty()) recentScroll = bridge.scrollY();
        if (!recentOnly) recentScroll = 0;
        recentOnly = recent;
        query = text;
        syncToBridge();
        restoreScroll(!query.isEmpty() ? 0 : recentOnly ? recentScroll : savedScroll);
        if (navigationChanged) navigationChanged();
    }

    SortMode currentSortMode() const { return library.sortModeFor(currentFolder()); }
    SortMode sortModeFor(const QString &folderId) const { return library.sortModeFor(folderId); }

    Tile bookForId(const QString &id) const {
        return library.items.value(QStringLiteral("book:") + id);
    }

    void setSortMode(SortMode mode) {
        const QString folderId = currentFolder();
        QSettings settings(QStringLiteral("readtrail"), QStringLiteral("desktop"));
        settings.setValue(sortSettingsKey(folderId), sortModeToString(mode));
        abortDrag();
        library.resortFolder(folderId, mode);
        syncToBridge();
        if (navigationChanged) navigationChanged();
    }

    bool isSelectionMode() const { return selectionMode; }

    void setSelectionMode(bool enabled) {
        if (selectionMode == enabled) return;
        abortDrag();
        selectionMode = enabled;
        selectedBooks.clear();
        syncToBridge();
        if (selectionChanged) selectionChanged();
    }

    const QSet<QString> &selectedBookIds() const { return selectedBooks; }

    QVector<QString> currentFolderBookIds() const {
        QVector<QString> ids;
        for (const auto &key : filtered() ? results : library.entries(currentFolder())) {
            const auto &tile = library.items[key];
            if (!tile.folder) ids.append(tile.id);
        }
        return ids;
    }

    bool hasCurrentBooks() const { return !selectionSlots.isEmpty(); }

    bool allCurrentBooksSelected() const {
        return hasCurrentBooks() && selectedInView == selectionSlots.size();
    }

    void toggleSelectAll() {
        if (!selectionMode) return;
        const auto ids = currentFolderBookIds();
        if (allCurrentBooksSelected()) {
            selectedBooks.clear();
        } else {
            for (const auto &id : ids) selectedBooks.insert(id);
        }
        syncToBridge();
        if (selectionChanged) selectionChanged();
    }

    void navigateToFolder(const QString &targetFolderId) {
        if (targetFolderId == currentFolder()) return;
        abortDrag();
        if (selectionMode && !selectedBooks.isEmpty()) {
            selectedBooks.clear();
            if (selectionChanged) selectionChanged();
        }
        navigation.clear();
        if (!targetFolderId.isEmpty() && library.items.contains(QStringLiteral("group:") + targetFolderId)) {
            QStringList path;
            QSet<QString> seen;
            QString node = targetFolderId;
            while (!node.isEmpty() && !seen.contains(node)) {
                const auto it = library.items.constFind(QStringLiteral("group:") + node);
                if (it == library.items.cend() || !it.value().folder) break;
                seen.insert(node);
                path.prepend(node);
                node = it.value().parent;
            }
            for (const auto &id : path) {
                navigation.append({id, 0.0});
            }
        }
        syncToBridge();
        emit bridge.scrollToY(0.0);
        if (navigationChanged) navigationChanged();
    }

    const Library &model() const { return library; }
    bool isDragging() const { return bridge.isDragging(); }
    void notifyMoveToFolder(const QStringList &keys, const QString &targetFolderKey) {
        QVariantList list;
        list.reserve(keys.size());
        for (const auto &key : keys) list.append(key);
        emit bridge.moveBooksToFolder(list, targetFolderKey);
    }

    void abortDrag() { emit bridge.cancelDragRequested(); }

    void reopenOrBack() {
        if (navigation.isEmpty()) return;
        closeFolder();
    }

    QString title() const {
        if (!query.isEmpty()) return QStringLiteral("搜索结果 · %1").arg(results.size());
        if (recentOnly) return QStringLiteral("最近阅读");
        const QString id = currentFolder();
        if (id.isEmpty()) return QStringLiteral("我的书架");
        return library.items.value(QStringLiteral("group:") + id).title;
    }

    bool canGoBack() const { return !navigation.isEmpty(); }
    QString folder() const { return currentFolder(); }
    bool stable() const { return !bridge.isTransitionActive(); }

    void setTheme(const readtrail::ThemePalette &next) {
        bridge.setTheme(next);
        if (quick) quick->setClearColor(next.bg);
    }

    void invalidateCover(const QString &bookId) {
        bridge.invalidateCover(bookId);
    }

    void adjustZoom(double delta) { bridge.adjustZoom(delta); }
    void resetZoom() { bridge.resetZoom(); }

    void benchmark(const QString &requested) {
        QString targetFolder;
        QStringList path;
        qsizetype most = -1;
        for (const auto &tile : std::as_const(library.items)) {
            if (!tile.folder || (!requested.isEmpty() && tile.id != requested)) continue;
            const auto count = library.entries(tile.id).size();
            if (count < most || (count == most && tile.id >= targetFolder)) continue;
            QSet<QString> visited{tile.id};
            QStringList ancestors;
            QString parent = tile.parent;
            while (!parent.isEmpty() && !visited.contains(parent)) {
                visited.insert(parent);
                ancestors.prepend(parent);
                parent = library.items.value(QStringLiteral("group:") + parent).parent;
            }
            if (!parent.isEmpty()) continue;
            targetFolder = tile.id;
            most = count;
            path = ancestors;
        }
        if (most <= 0) {
            QTextStream(stderr) << "No nonempty benchmark folder found." << Qt::endl;
            QCoreApplication::exit(2);
            return;
        }
        navigation.clear();
        for (const auto &parent : path) navigation.append({parent, 0.0});
        syncToBridge();
        benchmarkIndex = int(library.entries(currentFolder()).indexOf(QStringLiteral("group:") + targetFolder));
        double scrollY = 0.0;
        if (auto *root = quick->rootObject()) {
            QVariant scrollVar;
            QMetaObject::invokeMethod(root, "scrollForIndex",
                                      Q_RETURN_ARG(QVariant, scrollVar),
                                      Q_ARG(QVariant, benchmarkIndex));
            scrollY = scrollVar.toDouble();
        }
        emit bridge.scrollToY(scrollY);
        QTextStream(stdout) << "folder_id=" << targetFolder << " cards=" << most
                            << " viewport=" << quick->width() << "x" << quick->height() << Qt::endl;
        benchmarking = true;
        bridge.setBenchmarking(true);
        QTimer::singleShot(30, this, [this] { benchmarkNext(); });
    }

    bool isFilePickerOpen() const { return filePicker.isOpen(); }
    void openFilePicker() { filePicker.openPicker(); }
    void closeFilePicker() { filePicker.closePicker(); }

    std::function<void()> navigationChanged;
    std::function<void()> selectionChanged;
    std::function<void(const Tile &, QPoint)> contextActions;
    std::function<void(const Tile &)> openBookRequested;
    std::function<void(const Tile &, const QString &)> moveIntoFolderRequested;
    std::function<void(const QString &, const QVector<QString> &)> reorderRequested;
    std::function<void(const QStringList &)> importRequested;

private:
    struct Visit {
        QString folder;
        double parentScroll = 0.0;
    };

    QString currentFolder() const { return navigation.isEmpty() ? QString{} : navigation.constLast().folder; }

    void syncToBridge() {
        const QString folderId = currentFolder();
        results.clear();
        if (filtered()) {
            for (const auto &tile : std::as_const(library.items)) {
                if (tile.folder) continue;
                if (query.isEmpty() ? library.recentMs.contains(tile.id)
                                    : library.searchText.value(tile.id).contains(query, Qt::CaseInsensitive))
                    results.append(tile.key());
            }
            std::sort(results.begin(), results.end(), [this](const QString &a, const QString &b) {
                const auto left = library.recentMs.value(a.mid(5));
                const auto right = library.recentMs.value(b.mid(5));
                return left == right ? a < b : left > right;
            });
        }
        const auto &keys = filtered() ? results : library.entries(folderId);
        const bool hasParentPile = !filtered() && !folderId.isEmpty();
        QSettings prefs("readtrail", "desktop");
        QVariantList list;
        list.reserve(keys.size() + (hasParentPile ? 1 : 0));
        if (hasParentPile) {
            const QString parentId = navigation.size() >= 2 ? navigation[navigation.size() - 2].folder : QString{};
            const QString parentName = parentId.isEmpty()
                ? QStringLiteral("书架")
                : library.items.value(QStringLiteral("group:") + parentId).title;
            QVariantMap parentEntry;
            parentEntry.insert(QStringLiteral("key"), QStringLiteral("__parent__"));
            parentEntry.insert(QStringLiteral("id"), parentId);
            parentEntry.insert(QStringLiteral("title"), QStringLiteral("↑ ") + parentName);
            parentEntry.insert(QStringLiteral("folder"), true);
            parentEntry.insert(QStringLiteral("parentPile"), true);
            parentEntry.insert(QStringLiteral("selected"), false);
            parentEntry.insert(QStringLiteral("index"), 0);
            parentEntry.insert(QStringLiteral("lean"), folderLean(parentId));
            parentEntry.insert(QStringLiteral("coverUrl"), QString{});
            QVariantList pileList;
            const auto pile = library.piles.value(parentId);
            pileList.reserve(pile.size());
            for (const auto &bookId : pile) {
                QVariantMap p;
                p.insert(QStringLiteral("id"), bookId);
                p.insert(QStringLiteral("url"), bridge.cachedCoverUrl(bookId));
                pileList.append(std::move(p));
            }
            parentEntry.insert(QStringLiteral("pileCovers"), std::move(pileList));
            list.append(std::move(parentEntry));
        }
        auto homeFolderKeyFor = [&](const Tile &tile) -> QString {
            if (tile.folder || tile.parent == folderId) return {};
            QString cur = tile.parent;
            QSet<QString> visited;
            while (!cur.isEmpty() && !visited.contains(cur)) {
                visited.insert(cur);
                const QString parentOfCur = library.items.value(QStringLiteral("group:") + cur).parent;
                if (parentOfCur == folderId) return QStringLiteral("group:") + cur;
                cur = parentOfCur;
            }
            return folderId.isEmpty() ? QString{} : QStringLiteral("__parent__");
        };
        // A filtered view can contain many siblings. Resolve their shared path
        // and animation origin once per parent, scoped to this view update.
        struct FolderInfo {
            QString subtitle;
            QString homeKey;
        };
        QHash<QString, FolderInfo> folderInfo;
        bool reusedFolder = false;
        auto infoFor = [&](const Tile &tile) -> FolderInfo {
            if (tile.folder)
                return {QStringLiteral("%1 本").arg(library.bookCounts.value(tile.id)), {}};
            if (!filtered()) return {{}, homeFolderKeyFor(tile)};
            // Stop growing the cache when the first 256 books all have distinct parents.
            if (folderInfo.size() == 256 && !reusedFolder)
                return {library.folderPath(tile.parent), homeFolderKeyFor(tile)};
            const auto found = folderInfo.constFind(tile.parent);
            if (found != folderInfo.cend()) {
                reusedFolder = true;
                return *found;
            }
            FolderInfo info{library.folderPath(tile.parent), homeFolderKeyFor(tile)};
            folderInfo.insert(tile.parent, info);
            return info;
        };
        selectionSlots.clear();
        selectedInView = 0;
        const int offset = hasParentPile ? 1 : 0;
        for (int i = 0; i < keys.size(); ++i) {
            const auto &tile = library.items[keys[i]];
            QVariantMap entry;
            entry.insert(QStringLiteral("key"), tile.key());
            entry.insert(QStringLiteral("id"), tile.id);
            entry.insert(QStringLiteral("title"), tile.title);
            const auto info = infoFor(tile);
            entry["subtitle"] = info.subtitle;
            entry["progress"] = prefs.value("progress/" + tile.id, 0).toDouble();
            entry.insert(QStringLiteral("folder"), tile.folder);
            entry.insert(QStringLiteral("parentPile"), false);
            const bool selected = !tile.folder && selectedBooks.contains(tile.id);
            entry.insert(QStringLiteral("selected"), selected);
            if (selectionMode && !tile.folder) {
                selectionSlots.insert(tile.id, i + offset);
                if (selected) ++selectedInView;
            }
            entry.insert(QStringLiteral("index"), i + offset);
            entry.insert(QStringLiteral("lean"), tile.folder ? folderLean(tile.id) : 0);
            entry.insert(QStringLiteral("homeFolderKey"), info.homeKey);
            if (!tile.folder) {
                entry.insert(QStringLiteral("coverUrl"), bridge.cachedCoverUrl(tile.id));
            } else {
                entry.insert(QStringLiteral("coverUrl"), QString{});
                QVariantList pileList;
                const auto pile = library.piles.value(tile.id);
                pileList.reserve(pile.size());
                for (const auto &bookId : pile) {
                    QVariantMap p;
                    p.insert(QStringLiteral("id"), bookId);
                    p.insert(QStringLiteral("url"), bridge.cachedCoverUrl(bookId));
                    pileList.append(std::move(p));
                }
                entry.insert(QStringLiteral("pileCovers"), std::move(pileList));
            }
            list.append(std::move(entry));
        }
        bridge.setViewState(folderId, selectionMode, !filtered(),
                            !query.isEmpty() ? QStringLiteral("没有匹配的书籍") :
                            recentOnly ? QStringLiteral("还没有阅读记录") :
                            folderId.isEmpty() ? QStringLiteral("书架为空") : QStringLiteral("空文件夹"));
        bridge.setTiles(std::move(list));
    }

    void activateTile(const QString &key, const QRectF &sourceRect) {
        if (key == QStringLiteral("__parent__")) {
            closeFolder();
            return;
        }
        if (!library.items.contains(key)) return;
        const auto &tile = library.items[key];
        if (tile.folder) {
            openFolder(tile, sourceRect);
            return;
        }
        if (selectionMode) {
            const int index = selectionSlots.value(tile.id, -1);
            if (index < 0) return;
            const bool selected = !selectedBooks.remove(tile.id);
            if (selected) selectedBooks.insert(tile.id);
            selectedInView += selected ? 1 : -1;
            bridge.setTileSelected(index, key, selected);
            if (selectionChanged) selectionChanged();
            return;
        }
        if (openBookRequested) openBookRequested(tile);
    }

    QVariantList captureVisibleItems(const QString &excludedKey = {}) const {
        QVariant items;
        if (auto *root = quick->rootObject()) {
            QMetaObject::invokeMethod(root, "captureVisibleItems", Q_RETURN_ARG(QVariant, items),
                                      Q_ARG(QVariant, excludedKey));
        }
        return items.toList();
    }

    void openFolder(const Tile &tile, const QRectF &sourceRect) {
        abortDrag();
        if (selectionMode && !selectedBooks.isEmpty()) {
            selectedBooks.clear();
            if (selectionChanged) selectionChanged();
        }
        if (benchmarking) startBenchmarkSample();
        const double parentScroll = bridge.scrollY();
        const int pileCount = int(library.piles.value(tile.id).size());
        const int lean = folderLean(tile.id);
        const auto remainingItems = captureVisibleItems(tile.key());
        navigation.append({tile.id, parentScroll});
        syncToBridge();
        emit bridge.startFolderOpen(sourceRect.x(), sourceRect.y(), sourceRect.width(), sourceRect.height(),
                                    pileCount, lean, remainingItems);
        if (navigationChanged) navigationChanged();
    }

    void closeFolder() {
        if (navigation.isEmpty()) return;
        abortDrag();
        if (selectionMode && !selectedBooks.isEmpty()) {
            selectedBooks.clear();
            if (selectionChanged) selectionChanged();
        }
        if (benchmarking) startBenchmarkSample();
        const auto leavingItems = captureVisibleItems();
        QVariant parentOrigin;
        if (auto *root = quick->rootObject()) {
            QMetaObject::invokeMethod(root, "parentPileOrigin", Q_RETURN_ARG(QVariant, parentOrigin));
        }
        const Visit visit = navigation.takeLast();
        syncToBridge();
        emit bridge.startFolderClose(QStringLiteral("group:") + visit.folder, leavingItems, visit.parentScroll,
                                     parentOrigin.toMap());
        if (navigationChanged) navigationChanged();
    }

    void startBenchmarkSample() {
        operation.start();
        firstPaint = false;
        firstFrame = 0;
        lastFrame = 0;
        maxGap = 0;
        interactive = 0;
    }

    void handleBenchmarkFrame(bool isInteractive, bool finished) {
        if (!benchmarking || !operation.isValid()) return;
        const qint64 now = operation.nsecsElapsed();
        maxGap = std::max(maxGap, now - lastFrame);
        lastFrame = now;
        if (!firstPaint) {
            firstPaint = true;
            firstFrame = now;
        }
        if (!interactive && isInteractive) interactive = now;
        if (!finished) return;
        if (!interactive) interactive = firstFrame > 0 ? firstFrame : now;
        QTextStream out(stdout);
        out << (sample == 0 ? "cold" : "warm") << " " << sample
            << " first_frame_ms=" << firstFrame / 1e6
            << " interactive_ms=" << interactive / 1e6
            << " max_frame_gap_ms=" << maxGap / 1e6 << Qt::endl;
        warm.append(interactive);
        ++sample;
        QTimer::singleShot(40, this, [this] { benchmarkNext(); });
    }

    void benchmarkNext() {
        if (sample == 22) {
            const auto within = std::count_if(warm.cbegin() + 2, warm.cend(),
                                              [](qint64 n) { return n > 0 && n <= 100000000; });
            QTextStream(stdout) << "warm_within_100ms=" << within << "/20" << Qt::endl;
            QCoreApplication::quit();
            return;
        }
        if (sample % 2 == 0) {
            const auto &entries = library.entries(currentFolder());
            if (benchmarkIndex < 0 || benchmarkIndex >= entries.size()) {
                QCoreApplication::exit(2);
                return;
            }
            const QString key = entries[benchmarkIndex];
            QRectF rect(0, 0, 120, 164);
            if (auto *root = quick->rootObject()) {
                QVariant rectVar;
                QMetaObject::invokeMethod(root, "tileViewportRect",
                                          Q_RETURN_ARG(QVariant, rectVar),
                                          Q_ARG(QVariant, benchmarkIndex));
                const QVariantMap m = rectVar.toMap();
                if (!m.isEmpty()) {
                    rect = QRectF(m.value(QStringLiteral("x")).toDouble(),
                                  m.value(QStringLiteral("y")).toDouble(),
                                  m.value(QStringLiteral("width")).toDouble(),
                                  m.value(QStringLiteral("height")).toDouble());
                }
            }
            openFolder(library.items.value(key), rect);
        } else {
            closeFolder();
        }
    }

    readtrail::ShelfBridge bridge;
    readtrail::FilePickerModel filePicker;
    QQuickWidget *quick = nullptr;
    Library library;
    QVector<Visit> navigation;
    bool recentOnly = false;
    QString query;
    double savedScroll = 0;
    double recentScroll = 0;
    QVector<QString> results;
    bool selectionMode = false;
    QSet<QString> selectedBooks;
    QHash<QString, int> selectionSlots;
    int selectedInView = 0;

    bool benchmarking = false;
    bool firstPaint = false;
    int sample = 0;
    int benchmarkIndex = 0;
    QElapsedTimer operation;
    qint64 lastFrame = 0;
    qint64 maxGap = 0;
    qint64 firstFrame = 0;
    qint64 interactive = 0;
    QVector<qint64> warm;
};

class Window : public QWidget {
public:
    Window(QUrl origin, bool benchmark, QString folder)
        : origin(std::move(origin)), view(this->origin, this), benchmark(benchmark), benchmarkFolder(std::move(folder)) {
        setWindowTitle(QStringLiteral("阅迹"));
        setObjectName("readerWindow");
        resize(1054, 730);
        setMinimumSize(340, 285);

        auto *rootLayout = new QVBoxLayout(this);
        rootLayout->setContentsMargins(0, 0, 0, 0);
        rootLayout->setSpacing(0);

        stack = new QStackedWidget(this);
        rootLayout->addWidget(stack, 1);

        shelfPage = new QWidget(stack);
        shelfPage->setObjectName("shelfPage");
        auto *layout = new QVBoxLayout(shelfPage);
        layout->setContentsMargins(0, 0, 0, 0);
        layout->setSpacing(0);

        auto *toolbar = new QWidget(shelfPage);
        auto *shelfHeader = new QVBoxLayout(toolbar);
        shelfHeader->setContentsMargins(readtrail::ReaderBrand::leftInset, readtrail::ReaderBrand::topInset, 32, 0);
        shelfHeader->setSpacing(14);
        titleButton = new readtrail::WebButton(QStringLiteral("书架"), toolbar);
        titleButton->setObjectName("shelfTitleButton");
        titleButton->setFlat(true);
        titleButton->setAccessibleName(QStringLiteral("浏览文件夹"));
        titleButton->setCursor(Qt::PointingHandCursor);
        titleButton->setSizePolicy(QSizePolicy::Maximum, QSizePolicy::Preferred);
        QFont headingFont(readtrail::defaultReadingFont());
        headingFont.setWeight(QFont::DemiBold);
        headingFont.setPixelSize(26);
        headingFont.setLetterSpacing(QFont::AbsoluteSpacing, 2.5);
        titleButton->setFont(headingFont);
        connect(titleButton, &QPushButton::clicked, this, [this] { showFolderTree(); });
        auto *heading = new QHBoxLayout;
        shelfBrand = new readtrail::ReaderBrand(toolbar);
        shelfBrand->setObjectName(QStringLiteral("shelfBrandButton"));
        shelfBrand->setToolTip(QStringLiteral("收起书架，返回阅读"));
        shelfBrand->setAccessibleName(shelfBrand->toolTip());
        shelfBrand->setEnabled(false);
        connect(shelfBrand, &QPushButton::clicked, this, [this] { showOpenReader(); });
        heading->addWidget(shelfBrand, 0, Qt::AlignTop);
        heading->addSpacing(10);
        titleButton->setMaximumWidth(330);
        heading->addWidget(titleButton);
        heading->addStretch(1);
        search = new QLineEdit(toolbar);
        search->setPlaceholderText("搜索书名、作者、文件名   Ctrl+K");
        search->setClearButtonEnabled(true);
        search->setMaximumWidth(360);
        heading->addWidget(search, 2);
        shelfHeader->addLayout(heading);
        connect(search, &QLineEdit::textChanged, this, [this](const QString &text) {
            view.filter(text, view.inRecent());
        });
        auto *find = new QShortcut(QKeySequence("Ctrl+K"), shelfPage);
        find->setContext(Qt::WidgetWithChildrenShortcut);
        connect(find, &QShortcut::activated, this, [this] { search->setFocus(); search->selectAll(); });

        auto *tools = new QHBoxLayout;
        tools->setSpacing(8);
        back = new readtrail::WebButton(QStringLiteral("‹ 返回"), toolbar);
        back->setEnabled(false);
        recentButton = new readtrail::WebButton(QStringLiteral("最近阅读"), toolbar);
        recentButton->setObjectName("recentButton");
        recentButton->setCheckable(true);
        recentButton->setToolTip(QStringLiteral("切换最近阅读与正常排序"));
        auto *backShortcut = new QShortcut(QKeySequence(Qt::Key_Escape), shelfPage);
        backShortcut->setContext(Qt::WidgetWithChildrenShortcut);
        connect(backShortcut, &QShortcut::activated, this, [this] {
            if (stack->currentWidget() != shelfPage) return;
            if (view.isFilePickerOpen()) {
                view.closeFilePicker();
            } else if (view.isDragging()) {
                view.abortDrag();
            } else if (view.isSelectionMode()) {
                view.setSelectionMode(false);
            } else if (search->hasFocus() || !search->text().isEmpty()) {
                search->clear();
                back->setFocus();
            } else if (view.inRecent()) {
                view.filter({}, false);
            } else if (back->isEnabled()) {
                view.reopenOrBack();
            }
        });
        auto *zoomInShortcut = new QShortcut(QKeySequence::ZoomIn, shelfPage);
        zoomInShortcut->setContext(Qt::WidgetWithChildrenShortcut);
        connect(zoomInShortcut, &QShortcut::activated, this, [this] {
            if (stack->currentWidget() == shelfPage) view.adjustZoom(0.1);
        });
        auto *zoomOutShortcut = new QShortcut(QKeySequence::ZoomOut, shelfPage);
        zoomOutShortcut->setContext(Qt::WidgetWithChildrenShortcut);
        connect(zoomOutShortcut, &QShortcut::activated, this, [this] {
            if (stack->currentWidget() == shelfPage) view.adjustZoom(-0.1);
        });
        auto *zoomResetShortcut = new QShortcut(QKeySequence(Qt::CTRL | Qt::Key_0), shelfPage);
        zoomResetShortcut->setContext(Qt::WidgetWithChildrenShortcut);
        connect(zoomResetShortcut, &QShortcut::activated, this, [this] {
            if (stack->currentWidget() == shelfPage) view.resetZoom();
        });
        auto *import = new readtrail::WebButton(QStringLiteral("导入文档"), toolbar);
        import->setObjectName("importButton");
        auto *add = new readtrail::WebButton(QStringLiteral("新建文件夹"), toolbar);
        auto *more = new readtrail::WebButton(QStringLiteral("⋯"), toolbar);
        more->setObjectName("shelfMoreButton");
        more->setMinimumWidth(42);
        more->setAccessibleName(QStringLiteral("更多操作"));
        auto *menu = new QMenu(more);
        resumeAction = menu->addAction(QStringLiteral("继续阅读"), this, [this] {
            openBook(resumeBook());
        });
        resumeAction->setEnabled(false);
        menu->addSeparator();
        auto *sortMenu = menu->addMenu(QStringLiteral("排序"));
        auto *sortGroup = new QActionGroup(sortMenu);
        sortGroup->setExclusive(true);
        auto addSortAction = [&](const QString &label, SortMode mode) {
            auto *act = sortMenu->addAction(label);
            act->setCheckable(true);
            sortGroup->addAction(act);
            connect(act, &QAction::triggered, this, [this, mode] { view.setSortMode(mode); });
            return act;
        };
        sortManualAction = addSortAction(QStringLiteral("手动排序"), SortMode::Manual);
        sortNameAction = addSortAction(QStringLiteral("按名称"), SortMode::Name);
        sortRecentAction = addSortAction(QStringLiteral("最近阅读"), SortMode::Recent);
        sortManualAction->setChecked(true);
        menu->addSeparator();
        menu->addAction(QStringLiteral("选择文档"), this, [this] {
            if (canEdit()) view.setSelectionMode(true);
        });
        menu->addAction(QStringLiteral("单词本"), this, [this] { openVocabBook(); });
        menu->addAction(QStringLiteral("手机连接"), this, [this] { showPhoneConnection(); });
        menu->addAction("外观设置", this, [this] { appearance(); });
        menu->addAction(QStringLiteral("刷新"), this, [this] { refresh(); });
        more->setMenu(menu);
        auto *vocabButton = new readtrail::WebButton(QStringLiteral("单词本"), toolbar);
        vocabButton->setObjectName(QStringLiteral("vocabButton"));
        vocabButton->setToolTip(QStringLiteral("打开全局单词本"));
        connect(vocabButton, &QPushButton::clicked, this, [this] { openVocabBook(); });
        tools->addWidget(back);
        tools->addWidget(recentButton);
        tools->addWidget(vocabButton);
        tools->addStretch();
        tools->addWidget(import);
        tools->addWidget(add);
        tools->addWidget(more);
        shelfHeader->addLayout(tools);

        selectionBar = new QWidget(toolbar);
        selectionBar->setObjectName("selectionBar");
        auto *selLayout = new QHBoxLayout(selectionBar);
        selLayout->setContentsMargins(10, 8, 10, 8);
        selLayout->setSpacing(8);
        selectAllButton = new readtrail::WebButton(QStringLiteral("全选当前视图"), selectionBar);
        selectionCountLabel = new QLabel(QStringLiteral("已选 0 项"), selectionBar);
        moveSelectedButton = new readtrail::WebButton(QStringLiteral("移动所选"), selectionBar);
        deleteSelectedButton = new readtrail::WebButton(QStringLiteral("删除所选"), selectionBar);
        deleteSelectedButton->setObjectName("deleteSelectedButton");
        auto *finishSelectButton = new readtrail::WebButton(QStringLiteral("完成"), selectionBar);
        selLayout->addWidget(selectAllButton);
        selLayout->addWidget(selectionCountLabel);
        selLayout->addStretch();
        selLayout->addWidget(moveSelectedButton);
        selLayout->addWidget(deleteSelectedButton);
        selLayout->addWidget(finishSelectButton);
        selectionBar->hide();
        shelfHeader->addWidget(selectionBar);

        connect(selectAllButton, &QPushButton::clicked, this, [this] { view.toggleSelectAll(); });
        connect(moveSelectedButton, &QPushButton::clicked, this, [this] { moveSelectedBooks(); });
        connect(deleteSelectedButton, &QPushButton::clicked, this, [this] { deleteSelectedBooks(); });
        connect(finishSelectButton, &QPushButton::clicked, this, [this] { view.setSelectionMode(false); });

        auto *divider = new QFrame(toolbar);
        divider->setObjectName("shelfDivider");
        divider->setFixedHeight(1);
        shelfHeader->addWidget(divider);
        layout->addWidget(toolbar);
        layout->addWidget(&view, 1);
        status = new QLabel(QStringLiteral("正在读取书架…"), shelfPage);
        status->setObjectName("statusLabel");
        status->setAlignment(Qt::AlignCenter);
        status->setMargin(7);
        layout->addWidget(status);

        stack->addWidget(shelfPage);

        if (!benchmark) {
            textReader = new readtrail::NativeTextReader(this->origin, stack);
            textReader->setVocabStore(&vocabStore);
            textReader->onVocabChanged = [this] {
                if (!applyingRemoteVocab) scheduleVocabSync();
            };
            textReader->onShelfRequested = [this] { showShelf(); };
            textReader->onOpenVocabBookRequested = [this](const QString &bookId, int blockIndex) {
                jumpToVocabEntry(bookId, blockIndex);
            };
            textReader->onTitleChanged = [this](const QString &bookTitle) {
                if (activeReader != textReader || bookTitle.isEmpty()) return;
                readerWindowTitle = bookTitle + QStringLiteral(" — 阅迹");
                if (stack->currentWidget() == textReader) setWindowTitle(readerWindowTitle);
            };
            textReader->onThemeModeChanged = [this](const QString &mode) { setThemeMode(mode); };
            textReader->onPhoneConnectionRequested = [this] { showPhoneConnection(); };
            stack->addWidget(textReader);

            pdfReader = new readtrail::NativePdfReader(this->origin, stack);
            pdfReader->onShelfRequested = [this] { showShelf(); };
            pdfReader->onTitleChanged = [this](const QString &bookTitle) {
                if (activeReader != pdfReader || bookTitle.isEmpty()) return;
                readerWindowTitle = bookTitle + QStringLiteral(" — 阅迹");
                if (stack->currentWidget() == pdfReader) setWindowTitle(readerWindowTitle);
            };
            pdfReader->onThemeModeChanged = [this](const QString &mode) { setThemeMode(mode); };
            pdfReader->onPhoneConnectionRequested = [this] { showPhoneConnection(); };
            pdfReader->onAiSettingsRequested = [this] { textReader->showAiSettingsDialog(pdfReader); };
            stack->addWidget(pdfReader);
        }

        themeMode = loadThemeMode();
        applyTheme();
        connect(QGuiApplication::styleHints(), &QStyleHints::colorSchemeChanged, this, [this](Qt::ColorScheme) {
            if (themeMode.isEmpty()) applyTheme();
        });

        view.navigationChanged = [this, sortMenu, add] {
            sortMenu->setEnabled(!view.filtered());
            add->setEnabled(!view.filtered());
            titleButton->setToolTip(view.title());
            titleButton->setText(titleButton->fontMetrics().elidedText(view.title(), Qt::ElideRight, 305));
            back->setEnabled(view.canGoBack() || view.filtered());
            recentButton->setChecked(view.inRecent());
            updateSortMenuChecked();
            updateSelectionBar();
        };
        view.selectionChanged = [this] { updateSelectionBar(); };
        connect(back, &QPushButton::clicked, &view, [this] {
            if (!search->text().isEmpty()) search->clear();
            else if (view.inRecent()) view.filter({}, false);
            else view.reopenOrBack();
        });
        connect(recentButton, &QPushButton::clicked, &view, [this] {
            if (view.inRecent()) {
                view.filter({}, false);
            } else {
                search->clear();
                view.filter({}, true);
            }
        });
        connect(import, &QPushButton::clicked, this, [this] { openImportPicker(); });
        connect(add, &QPushButton::clicked, this, [this] { addFolder(); });
        view.importRequested = [this](const QStringList &paths) { startImports(paths); };
        view.contextActions = [this](const Tile &tile, QPoint at) { showTileActions(tile, at); };
        view.openBookRequested = [this](const Tile &tile) { openBook(tile); };
        view.moveIntoFolderRequested = [this](const Tile &dragged, const QString &targetFolderId) {
            handleDropIntoFolder(dragged, targetFolderId);
        };
        view.reorderRequested = [this](const QString &folderId, const QVector<QString> &newOrder) {
            handleReorder(folderId, newOrder);
        };
        network.setTransferTimeout(5000);
        QTimer::singleShot(0, this, [this] { refresh(); });
    }

protected:
    void closeEvent(QCloseEvent *event) override {
        if (loaded && !benchmark) {
            prefs.setValue("folder", view.folder());
            prefs.setValue("scroll", view.folderScroll());
            const bool readingNow = activeReader && stack->currentWidget() == activeReader;
            prefs.setValue("resumeOnStart", readingNow);
            if (!lastOpenedBookId.isEmpty()) prefs.setValue("lastBookId", lastOpenedBookId);
        }
        if (switchingBook) {
            event->ignore();
            closeAfterSwitch = true;
            return;
        }
        if (!closing && activeReader) {
            event->ignore();
            closing = true;
            leaveOpenReader([this] { QTimer::singleShot(0, this, [this] { close(); }); });
            return;
        }
        QWidget::closeEvent(event);
    }

private:
    QSettings prefs{"readtrail", "desktop"};
    readtrail::VocabStore vocabStore;
    bool vocabSyncInFlight = false;
    bool vocabSyncQueued = false;
    bool vocabSyncScheduled = false;
    bool applyingRemoteVocab = false;
    bool loaded = false;
    QLineEdit *search = nullptr;

    void browse(const QString &id) {
        search->clear();
        view.filter({}, false);
        view.navigateToFolder(id);
    }

    void openVocabBook() {
        syncVocab();
        auto *dlg = new readtrail::VocabDialog(
            vocabStore, QString{}, this,
            [this](const QString &bookId, int blockIndex, int) {
                jumpToVocabEntry(bookId, blockIndex);
            },
            readtrail::themePalette(resolveDark()));
        dlg->setAttribute(Qt::WA_DeleteOnClose);
        dlg->show();
        dlg->raise();
        dlg->activateWindow();
    }

    void jumpToVocabEntry(const QString &bookId, int blockIndex) {
        if (bookId.isEmpty() || !textReader) return;
        Tile target;
        target.id = bookId;
        target.title = bookId;
        for (const auto &entry : vocabStore.entries()) {
            if (entry.bookId == bookId && !entry.bookTitle.isEmpty()) {
                target.title = entry.bookTitle;
                break;
            }
        }
        const bool sameBook = (activeReader == textReader && lastOpenedBookId == bookId);
        openBook(target);
        if (sameBook) {
            textReader->bridge().jumpToBlock(blockIndex);
        } else {
            QTimer::singleShot(400, this, [this, bookId, blockIndex] {
                if (activeReader == textReader && lastOpenedBookId == bookId) {
                    textReader->bridge().jumpToBlock(blockIndex);
                }
            });
        }
    }

    void appearance() {
        QDialog dialog(this);
        dialog.setWindowTitle("外观设置");
        dialog.setMinimumWidth(350);
        auto *layout = new QVBoxLayout(&dialog);
        layout->setContentsMargins(24, 24, 24, 24);
        layout->setSpacing(12);
        layout->addWidget(new QLabel("主题"));
        auto *theme = new QComboBox;
        theme->addItems({"跟随系统", "暖白", "暖炭灰"});
        const QStringList modes{"", "light", "dark"};
        theme->setCurrentIndex(modes.indexOf(themeMode));
        layout->addWidget(theme);
        layout->addWidget(new QLabel("界面字体"));
        auto *fonts = new QFontComboBox;
        fonts->setCurrentFont(qApp->font());
        layout->addWidget(fonts);
        auto *sample = new QLabel("阅迹    我的书架    Chapter 01    68%");
        layout->addWidget(sample);
        connect(fonts, &QFontComboBox::currentFontChanged, sample, [sample](QFont f) {
            f.setPixelSize(15);
            sample->setFont(f);
        });
        auto *actions = new QDialogButtonBox;
        auto *reset = actions->addButton("恢复默认", QDialogButtonBox::ResetRole);
        connect(reset, &QPushButton::clicked, &dialog, [fonts, theme] {
            fonts->setCurrentFont(QFont("Noto Sans CJK SC"));
            theme->setCurrentIndex(0);
        });
        actions->addButton("取消", QDialogButtonBox::RejectRole);
        actions->addButton("应用", QDialogButtonBox::AcceptRole);
        connect(actions, &QDialogButtonBox::accepted, &dialog, &QDialog::accept);
        connect(actions, &QDialogButtonBox::rejected, &dialog, &QDialog::reject);
        layout->addWidget(actions);
        if (!dialog.exec()) return;
        auto font = fonts->currentFont();
        font.setPixelSize(15);
        prefs.setValue("uiFont", font.family());
        qApp->setFont(font);
        setThemeMode(modes.at(theme->currentIndex()));
    }

    static QString normalizeThemeMode(const QString &mode) {
        if (mode == QStringLiteral("light") || mode == QStringLiteral("dark")) return mode;
        return {};
    }

    static QString loadThemeMode() {
        QSettings settings(QStringLiteral("readtrail"), QStringLiteral("desktop"));
        return normalizeThemeMode(settings.value(QStringLiteral("theme")).toString());
    }

    bool resolveDark() const {
        if (themeMode == QStringLiteral("dark")) return true;
        if (themeMode == QStringLiteral("light")) return false;
        return QGuiApplication::styleHints()->colorScheme() == Qt::ColorScheme::Dark;
    }

    void setThemeMode(const QString &mode) {
        const QString normalized = normalizeThemeMode(mode);
        if (normalized == themeMode) return;
        themeMode = normalized;
        QSettings settings(QStringLiteral("readtrail"), QStringLiteral("desktop"));
        settings.setValue(QStringLiteral("theme"), themeMode);
        applyTheme();
    }

    void applyTheme() {
        const auto palette = readtrail::themePalette(resolveDark());
        readtrail::WebButton::setTheme(palette);
        setStyleSheet(QStringLiteral(
            "QWidget#readerWindow, QWidget#shelfPage { background: %1; color: %7; }"
            "QLineEdit, QComboBox { background: %3; color: %7; border: 1px solid %5; padding: 8px; selection-background-color: %10; selection-color: %12; }"
            "QLineEdit:focus, QComboBox:focus { border-color: %10; }"
            "QComboBox QAbstractItemView { background: %3; color: %7; selection-background-color: %10; selection-color: %12; }"
            "QWidget#selectionBar { background: %2; border: 1px solid %5; border-radius: 0; }"
            "QFrame#shelfDivider { background: %5; }"
            "QLabel { color: %7; }"
            "QLabel#statusLabel { color: %8; }"
            "QPushButton { background: %3; color: %7; border: 1px solid %6; padding: 7px 12px; }"
            "QPushButton:hover { background: %4; }"
            "QPushButton:disabled { color: %9; }"
            "QPushButton#shelfTitleButton { background: transparent; border: none; padding: 2px 6px 2px 0; text-align: left; color: %7; border-radius: 0; }"
            "QPushButton#shelfTitleButton:hover { background: %4; }"
            "QPushButton#importButton { background: %10; color: %12; border-color: %10; }"
            "QPushButton#importButton:hover { background: %11; border-color: %11; }"
            "QPushButton#recentButton:checked { background: %10; color: %12; border-color: %10; }"
            "QPushButton#recentButton:checked:hover { background: %11; border-color: %11; }"
            "QMenu { background: %3; color: %7; border: 1px solid %5; }"
            "QMenu::item:selected { background: %4; }"
            "QTreeWidget { background: %3; color: %7; border: none; outline: none; }"
            "QTreeWidget::item { min-height: 26px; padding: 5px 8px; border-radius: 0; }"
            "QTreeWidget::item:hover { background: %4; }"
            "QTreeWidget::item:selected { background: %10; color: %12; }"
            "QDialog { background: %1; color: %7; }"
            "QScrollArea { background: %1; border: none; }")
            .arg(palette.bg.name(),
                 palette.paper.name(),
                 palette.surface.name(),
                 palette.surface2.name(),
                 palette.line.name(),
                 palette.lineStrong.name(),
                 palette.ink.name(),
                 palette.ink2.name(),
                 palette.ink3.name(),
                 palette.accent.name(),
                 palette.accentInk.name(),
                 palette.onAccent.name()));
        view.setTheme(palette);
        if (textReader) textReader->setTheme(palette, themeMode);
        if (pdfReader) pdfReader->setTheme(palette, themeMode);
    }

    Tile resumeBook() const {
        const auto current = view.bookForId(lastOpenedBookId);
        if (!current.id.isEmpty()) return current;
        return view.bookForId(lastReading.value(QStringLiteral("id")).toString());
    }

    void leaveOpenReader(std::function<void()> done) {
        if (activeReader == textReader && textReader) textReader->leave(std::move(done));
        else if (activeReader == pdfReader && pdfReader) pdfReader->leave(std::move(done));
        else done();
    }

    void showOpenReader() {
        if (!activeReader || switchingBook || closing) return;
        stack->setCurrentWidget(activeReader);
        setWindowTitle(readerWindowTitle);
        if (activeReader == pdfReader) pdfReader->quickWidget()->setFocus();
        else textReader->quickWidget()->setFocus();
    }

    void openBook(const Tile &tile) {
        if (tile.id.isEmpty() || switchingBook || closing) return;
        if (activeReader && tile.id == lastOpenedBookId) {
            showOpenReader();
            return;
        }
        if (!activeReader) {
            loadBook(tile);
            return;
        }
        switchingBook = true;
        shelfBrand->setEnabled(false);
        leaveOpenReader([this, tile] {
            switchingBook = false;
            if (closeAfterSwitch) {
                activeReader = nullptr;
                QTimer::singleShot(0, this, [this] { close(); });
                return;
            }
            loadBook(tile);
        });
    }

    void loadBook(const Tile &tile) {
        const bool isPdf = tile.id.startsWith(QStringLiteral("pdf-"));
        activeReader = isPdf ? static_cast<QWidget *>(pdfReader) : static_cast<QWidget *>(textReader);
        if (!activeReader) return;
        lastOpenedBookId = tile.id;
        if (!benchmark) prefs.setValue("lastBookId", tile.id);
        readerWindowTitle = tile.title + QStringLiteral(" — 阅迹");
        showOpenReader();
        if (isPdf) pdfReader->openBook(tile.id, tile.title);
        else textReader->openBook(tile.id, tile.title);
    }

    void showShelf() {
        if (closing) return;
        stack->setCurrentWidget(shelfPage);
        setWindowTitle(QStringLiteral("阅迹"));
        shelfBrand->setEnabled(activeReader);
        shelfBrand->setFocus();
        resumeAction->setEnabled(!resumeBook().id.isEmpty());
        refresh();
    }

    void showPhoneConnection() {
        auto *dialog = new QDialog(this);
        dialog->setAttribute(Qt::WA_DeleteOnClose);
        dialog->setWindowTitle(QStringLiteral("手机连接"));
        dialog->resize(350, 440);
        auto *layout = new QVBoxLayout(dialog);
        auto *message = new QLabel(QStringLiteral("正在读取连接信息…"), dialog);
        message->setWordWrap(true);
        layout->addWidget(message);

        auto *scroll = new QScrollArea(dialog);
        readtrail::useTransientScrollIndicators(scroll);
        scroll->setWidgetResizable(true);
        auto *connection = new QWidget(scroll);
        auto *addresses = new QVBoxLayout(connection);
        addresses->setAlignment(Qt::AlignTop);
        scroll->setWidget(connection);
        scroll->hide();
        layout->addWidget(scroll, 1);

        auto *close = new readtrail::WebButton(QStringLiteral("关闭"), dialog);
        connect(close, &QPushButton::clicked, dialog, &QDialog::reject);
        layout->addWidget(close, 0, Qt::AlignRight);
        dialog->open();

        auto *reply = network.get(QNetworkRequest(origin.resolved(QUrl("/api/phone-connection"))));
        connect(reply, &QNetworkReply::finished, reply, &QObject::deleteLater);
        connect(reply, &QNetworkReply::finished, dialog, [reply, message, connection, addresses, scroll] {
            const auto info = QJsonDocument::fromJson(reply->readAll()).object();
            const auto code = info.value("code").toString();
            if (reply->error() != QNetworkReply::NoError || code.isEmpty()) {
                message->setText(QStringLiteral("无法读取连接信息，请重启 Reader 服务后重试。"));
                return;
            }
            const auto available = info.value("addresses").toArray();
            if (available.isEmpty()) {
                message->setText(QStringLiteral("未找到可用的局域网地址。"));
                return;
            }

            QHash<QString, QString> images;
            for (const auto &item : info.value("pairing").toArray()) {
                const auto pair = item.toObject();
                images.insert(pair.value("address").toString(), pair.value("qr").toString());
            }
            const QString prefix = QStringLiteral("data:image/png;base64,");
            bool hasQr = false;
            for (const auto &item : available) {
                const auto address = item.toString();
                const auto image = images.value(address);
                QPixmap qr;
                if (image.startsWith(prefix) && qr.loadFromData(
                    QByteArray::fromBase64(image.mid(prefix.size()).toLatin1()), "PNG")) {
                    auto *label = new QLabel(connection);
                    label->setAccessibleName(QStringLiteral("配对二维码 %1").arg(address));
                    label->setPixmap(qr);
                    addresses->addWidget(label, 0, Qt::AlignHCenter);
                    hasQr = true;
                }
                auto *label = new QLabel(connection);
                label->setTextFormat(Qt::PlainText);
                label->setText(address);
                label->setTextInteractionFlags(Qt::TextSelectableByMouse | Qt::TextSelectableByKeyboard);
                addresses->addWidget(label, 0, Qt::AlignHCenter);
            }
            auto *fallback = new QLabel(connection);
            fallback->setTextFormat(Qt::PlainText);
            fallback->setText(QStringLiteral("手动配对码：%1").arg(code));
            fallback->setTextInteractionFlags(Qt::TextSelectableByMouse | Qt::TextSelectableByKeyboard);
            addresses->addWidget(fallback, 0, Qt::AlignHCenter);
            message->setText(hasQr
                ? QStringLiteral("手机与电脑连接同一 Wi-Fi，用手机相机扫码。")
                : QStringLiteral("手机与电脑连接同一 Wi-Fi，输入下方地址和配对码。"));
            scroll->show();
        });
    }

    bool canEdit() const { return !editing && !pending && !failed && view.stable(); }

    double timestamp() const {
        double at = QDateTime::currentMSecsSinceEpoch();
        for (const auto &section : {"groups", "placements", "orders"}) {
            const auto values = shelf.value(section).toObject();
            for (const auto &value : values)
                at = std::max(at, value.toObject().value("at").toDouble() + 1);
        }
        return at;
    }

    static QJsonValue parentValue(const QString &id) {
        return id.isEmpty() ? QJsonValue(QJsonValue::Null) : QJsonValue(id);
    }

    static QJsonObject versioned(double at, const QJsonValue &value) {
        return {{"at", at}, {"value", value}};
    }

    static QJsonObject folderValue(const QString &name, const QString &parent) {
        return {{"name", name}, {"parentId", parentValue(parent)}};
    }

    void showError(const QString &message) {
        QMessageBox::warning(this, QStringLiteral("阅迹"), message);
    }

    void updateSortMenuChecked() {
        switch (view.currentSortMode()) {
        case SortMode::Name:
            if (sortNameAction) sortNameAction->setChecked(true);
            break;
        case SortMode::Recent:
            if (sortRecentAction) sortRecentAction->setChecked(true);
            break;
        case SortMode::Manual:
        default:
            if (sortManualAction) sortManualAction->setChecked(true);
            break;
        }
    }

    void updateSelectionBar() {
        if (!selectionBar) return;
        const bool active = view.isSelectionMode();
        selectionBar->setVisible(active);
        if (!active) return;
        const int count = view.selectedBookIds().size();
        const bool hasBooks = view.hasCurrentBooks();
        selectionCountLabel->setText(QStringLiteral("已选 %1 项").arg(count));
        selectAllButton->setEnabled(hasBooks);
        selectAllButton->setText(view.allCurrentBooksSelected()
            ? QStringLiteral("取消全选") : QStringLiteral("全选当前视图"));
        moveSelectedButton->setEnabled(count > 0 && !editing);
        deleteSelectedButton->setEnabled(count > 0 && !editing);
    }

    void showFolderTree() {
        if (pending > 0 || failed) return;
        QMenu menu(this);
        auto *widgetAction = new QWidgetAction(&menu);
        auto *tree = new QTreeWidget(&menu);
        readtrail::useTransientScrollIndicators(tree);
        auto treeFont = tree->font();
        treeFont.setPixelSize(16);
        tree->setFont(treeFont);
        tree->setHeaderHidden(true);
        tree->setRootIsDecorated(true);
        tree->setIndentation(20);
        tree->setMinimumWidth(340);
        tree->setMaximumWidth(460);

        auto *rootItem = new QTreeWidgetItem(tree, QStringList{QStringLiteral("我的书架")});
        auto *currentItem = rootItem;
        const auto &model = view.model();
        QSet<QString> seen;
        std::function<void(QTreeWidgetItem *, const QString &)> populate =
            [&](QTreeWidgetItem *parent, const QString &id) {
                for (const auto &key : model.entries(id)) {
                    const auto tile = model.items.value(key);
                    if (!tile.folder || seen.contains(tile.id)) continue;
                    seen.insert(tile.id);
                    auto *item = new QTreeWidgetItem(parent, {tile.title});
                    item->setData(0, Qt::UserRole, tile.id);
                    if (tile.id == view.folder()) currentItem = item;
                    populate(item, tile.id);
                }
            };
        populate(rootItem, {});
        tree->expandAll();
        if (currentItem) {
            tree->setCurrentItem(currentItem);
            tree->scrollToItem(currentItem);
        }

        const QPoint popupPos = titleButton->mapToGlobal(QPoint(0, titleButton->height() + 4));
        const int windowBottom = mapToGlobal(QPoint(0, height())).y();
        const int maxHeight = std::max(120, windowBottom - popupPos.y() - 12);
        auto fitHeight = [tree, &menu, maxHeight] {
            tree->ensurePolished();
            const int contentH = readtrail::treeContentHeight(tree);
            tree->setFixedHeight(std::clamp(contentH, 36, maxHeight));
            menu.adjustSize();
        };
        connect(tree, &QTreeWidget::itemExpanded, &menu, [fitHeight, &menu] {
            QTimer::singleShot(0, &menu, fitHeight);
        });
        connect(tree, &QTreeWidget::itemCollapsed, &menu, [fitHeight, &menu] {
            QTimer::singleShot(0, &menu, fitHeight);
        });
        connect(tree, &QTreeWidget::itemClicked, this, [this, &menu](QTreeWidgetItem *item, int) {
            if (!item) return;
            const QString targetId = item->data(0, Qt::UserRole).toString();
            menu.close();
            browse(targetId);
        });
        widgetAction->setDefaultWidget(tree);
        menu.addAction(widgetAction);
        fitHeight();
        QTimer::singleShot(0, &menu, fitHeight);
        menu.exec(popupPos);
    }

    void handleDropIntoFolder(const Tile &dragged, const QString &targetFolderId) {
        if (!canEdit() || dragged.parent == targetFolderId) return;
        const auto at = timestamp();
        if (!dragged.folder) {
            saveLayout({}, {{dragged.id, versioned(at, parentValue(targetFolderId))}}, {}, {},
                       {dragged.key()}, targetFolderId.isEmpty() ? QStringLiteral("__parent__") : QStringLiteral("group:") + targetFolderId);
            return;
        }
        if (targetFolderId == dragged.id || view.model().isDescendant(targetFolderId, dragged.id)) {
            showError(QStringLiteral("无法移到该文件夹。"));
            return;
        }
        if (siblingExists(dragged.title, targetFolderId, dragged.id)) {
            showError(QStringLiteral("目标文件夹已有同名文件夹。"));
            return;
        }
        saveLayout({{dragged.id, versioned(at, folderValue(dragged.title, targetFolderId))}}, {}, {}, {},
                   {dragged.key()}, targetFolderId.isEmpty() ? QStringLiteral("__parent__") : QStringLiteral("group:") + targetFolderId);
    }

    void handleReorder(const QString &folderId, const QVector<QString> &newOrder) {
        if (!canEdit()) return;
        const QString sortKey = sortSettingsKey(folderId);
        const bool hadSavedSort = prefs.contains(sortKey);
        const QVariant previousSortValue = prefs.value(sortKey);
        const SortMode previousSort = view.sortModeFor(folderId);
        if (previousSort != SortMode::Manual) {
            prefs.setValue(sortKey, sortModeToString(SortMode::Manual));
        }
        QJsonArray arr;
        for (const auto &key : newOrder) arr.append(key);
        QJsonObject orders{{folderId, versioned(timestamp(), arr)}};
        saveLayout({}, {}, orders, [this, sortKey, hadSavedSort, previousSortValue, previousSort](bool ok) {
            if (!ok && previousSort != SortMode::Manual) {
                if (hadSavedSort) prefs.setValue(sortKey, previousSortValue);
                else prefs.remove(sortKey);
            }
        });
    }

    void moveSelectedBooks() {
        if (!canEdit()) return;
        const auto selected = view.selectedBookIds();
        if (selected.isEmpty()) return;
        const auto groups = shelf.value("groups").toObject();
        QStringList labels{QStringLiteral("书架根目录")};
        QStringList ids{QString{}};
        for (auto it = groups.cbegin(); it != groups.cend(); ++it) {
            QStringList path;
            QString node = it.key();
            QSet<QString> seen;
            while (!node.isEmpty() && !seen.contains(node)) {
                const auto folder = groups.value(node).toObject().value("value").toObject();
                if (folder.isEmpty()) { node.clear(); break; }
                seen.insert(node);
                path.prepend(folder.value("name").toString());
                node = folder.value("parentId").toString();
            }
            if (!node.isEmpty() || path.isEmpty()) continue;
            labels.append(QStringLiteral("书架根目录 / ") + path.join(QStringLiteral(" / ")));
            ids.append(it.key());
        }
        bool accepted = false;
        const auto label = QInputDialog::getItem(this, QStringLiteral("移动所选文档"),
            QStringLiteral("请选择目标文件夹（共 %1 份文档）").arg(selected.size()),
            labels, std::max(0, int(ids.indexOf(view.folder()))), false, &accepted);
        if (!accepted) return;
        const auto target = ids.value(labels.indexOf(label));
        const auto at = timestamp();
        QJsonObject placements;
        QStringList movedKeys;
        for (const auto &id : selected) {
            placements.insert(id, versioned(at, parentValue(target)));
            movedKeys.append(QStringLiteral("book:") + id);
        }
        const QString targetKey = target.isEmpty() ? QStringLiteral("__parent__") : QStringLiteral("group:") + target;
        saveLayout({}, placements, {}, [this](bool ok) {
            if (ok) view.setSelectionMode(false);
        }, movedKeys, targetKey);
    }

    void deleteSelectedBooks() {
        if (!canEdit()) return;
        const auto selected = view.selectedBookIds();
        if (selected.isEmpty()) return;
        const auto prompt = QStringLiteral("从共享书库删除所选的 %1 份文档？阅读记录仍会保留。").arg(selected.size());
        if (QMessageBox::question(this, QStringLiteral("确认删除"), prompt,
                                  QMessageBox::Yes | QMessageBox::Cancel, QMessageBox::Cancel) != QMessageBox::Yes)
            return;
        deleteQueue = QStringList(selected.cbegin(), selected.cend());
        deleteSuccess = deleteFailed = 0;
        editing = true;
        updateSelectionBar();
        status->setText(QStringLiteral("正在删除文档…"));
        status->show();
        deleteNextSelected();
    }

    void deleteNextSelected() {
        if (deleteQueue.isEmpty()) {
            editing = false;
            view.setSelectionMode(false);
            refresh();
            if (deleteFailed > 0) {
                showError(QStringLiteral("已删除 %1 份文档，%2 份删除失败。")
                              .arg(deleteSuccess).arg(deleteFailed));
            }
            return;
        }
        const auto id = deleteQueue.takeFirst();
        auto *reply = network.deleteResource(QNetworkRequest(origin.resolved(QUrl("/api/books/" + id))));
        connect(reply, &QNetworkReply::finished, this, [this, id, reply] {
            if (reply->error() == QNetworkReply::NoError) {
                ++deleteSuccess;
                view.invalidateCover(id);
            } else {
                ++deleteFailed;
            }
            reply->deleteLater();
            QTimer::singleShot(0, this, [this] { deleteNextSelected(); });
        });
    }

    void saveLayout(const QJsonObject &groups, const QJsonObject &placements,
                    const QJsonObject &orders = {}, std::function<void(bool)> finished = {},
                    const QStringList &moveKeys = {}, const QString &moveTargetKey = {}) {
        editing = true;
        updateSelectionBar();
        QNetworkRequest request(origin.resolved(QUrl("/api/shelf")));
        request.setHeader(QNetworkRequest::ContentTypeHeader, "application/json");
        auto *reply = network.post(request, QJsonDocument(QJsonObject{
            {"groups", groups}, {"placements", placements}, {"orders", orders},
        }).toJson(QJsonDocument::Compact));
        connect(reply, &QNetworkReply::finished, this, [this, reply, finished = std::move(finished), moveKeys, moveTargetKey] {
            const auto response = QJsonDocument::fromJson(reply->readAll());
            const bool ok = reply->error() == QNetworkReply::NoError && response.isObject();
            reply->deleteLater();
            editing = false;
            if (ok) {
                shelf = response.object();
                if (!moveKeys.isEmpty() && !moveTargetKey.isEmpty())
                    view.notifyMoveToFolder(moveKeys, moveTargetKey);
                view.load(books.value("books").toArray(), shelf, recent);
            } else {
                showError(QStringLiteral("无法保存书架布局。"));
            }
            updateSelectionBar();
            if (finished) finished(ok);
        });
    }

    bool siblingExists(const QString &name, const QString &parent, const QString &except = {}) const {
        const auto groups = shelf.value("groups").toObject();
        for (auto it = groups.cbegin(); it != groups.cend(); ++it) {
            const auto group = it.value().toObject().value("value").toObject();
            if (it.key() != except && group.value("parentId").toString() == parent &&
                group.value("name").toString() == name) return true;
        }
        return false;
    }

    QString askFolderName(const QString &title, const QString &initial = {}) {
        bool accepted = false;
        const auto name = QInputDialog::getText(this, title, QStringLiteral("文件夹名称"),
                                                QLineEdit::Normal, initial, &accepted).trimmed();
        if (accepted && name.isEmpty()) showError(QStringLiteral("请输入文件夹名称。"));
        return accepted ? name : QString{};
    }

    void addFolder() {
        if (!canEdit()) return;
        const auto name = askFolderName(QStringLiteral("新建文件夹"));
        if (name.isEmpty()) return;
        const auto parent = view.folder();
        if (siblingExists(name, parent)) {
            showError(QStringLiteral("此处已有同名文件夹。"));
            return;
        }
        const auto id = QUuid::createUuid().toString(QUuid::WithoutBraces);
        saveLayout({{id, versioned(timestamp(), folderValue(name, parent))}}, {});
    }

    void renameFolder(const Tile &tile) {
        const auto name = askFolderName(QStringLiteral("重命名文件夹"), tile.title);
        if (name.isEmpty() || name == tile.title) return;
        if (siblingExists(name, tile.parent, tile.id)) {
            showError(QStringLiteral("此处已有同名文件夹。"));
            return;
        }
        saveLayout({{tile.id, versioned(timestamp(), folderValue(name, tile.parent))}}, {});
    }

    void moveTile(const Tile &tile) {
        const auto groups = shelf.value("groups").toObject();
        QStringList labels{QStringLiteral("书架根目录")};
        QStringList ids{QString{}};
        for (auto it = groups.cbegin(); it != groups.cend(); ++it) {
            QStringList path;
            QString node = it.key();
            QSet<QString> seen;
            while (!node.isEmpty() && !seen.contains(node)) {
                const auto folder = groups.value(node).toObject().value("value").toObject();
                if (folder.isEmpty()) { node.clear(); break; }
                if (tile.folder && node == tile.id) break;
                seen.insert(node);
                path.prepend(folder.value("name").toString());
                node = folder.value("parentId").toString();
            }
            if (!node.isEmpty() || path.isEmpty()) continue;
            labels.append(QStringLiteral("书架根目录 / ") + path.join(QStringLiteral(" / ")));
            ids.append(it.key());
        }
        bool accepted = false;
        const auto label = QInputDialog::getItem(this, QStringLiteral("移动到文件夹"),
            QStringLiteral("请选择目标文件夹"), labels, std::max(0, int(ids.indexOf(tile.parent))), false, &accepted);
        if (!accepted) return;
        const auto parent = ids.value(labels.indexOf(label));
        if (parent == tile.parent) return;
        const auto at = timestamp();
        const QString targetKey = parent.isEmpty() ? QStringLiteral("__parent__") : QStringLiteral("group:") + parent;
        if (!tile.folder) {
            saveLayout({}, {{tile.id, versioned(at, parentValue(parent))}}, {}, {}, {tile.key()}, targetKey);
        } else if (siblingExists(tile.title, parent, tile.id)) {
            showError(QStringLiteral("目标位置已有同名文件夹。"));
        } else {
            saveLayout({{tile.id, versioned(at, folderValue(tile.title, parent))}}, {}, {}, {}, {tile.key()}, targetKey);
        }
    }

    void deleteTile(const Tile &tile) {
        const auto prompt = tile.folder
            ? QStringLiteral("删除「%1」？其中的文件夹和书籍将移到上一级。")
            : QStringLiteral("从共享书库删除「%1」？阅读记录仍会保留。");
        if (QMessageBox::question(this, QStringLiteral("确认删除"), prompt.arg(tile.title),
                                  QMessageBox::Yes | QMessageBox::Cancel, QMessageBox::Cancel) != QMessageBox::Yes)
            return;
        if (!tile.folder) {
            editing = true;
            const QString bookId = tile.id;
            auto *reply = network.deleteResource(QNetworkRequest(origin.resolved(QUrl("/api/books/" + bookId))));
            connect(reply, &QNetworkReply::finished, this, [this, bookId, reply] {
                const bool ok = reply->error() == QNetworkReply::NoError;
                reply->deleteLater();
                editing = false;
                if (ok) {
                    view.invalidateCover(bookId);
                    refresh();
                } else {
                    showError(QStringLiteral("无法删除文档。"));
                }
            });
            return;
        }
        const auto at = timestamp();
        QJsonObject changes{{tile.id, versioned(at, QJsonValue(QJsonValue::Null))}};
        QJsonObject movedBooks;
        const auto groups = shelf.value("groups").toObject();
        QSet<QString> names;
        for (const auto &value : groups) {
            const auto group = value.toObject().value("value").toObject();
            if (group.value("parentId").toString() == tile.parent) names.insert(group.value("name").toString());
        }
        for (auto it = groups.cbegin(); it != groups.cend(); ++it) {
            const auto group = it.value().toObject().value("value").toObject();
            if (group.value("parentId").toString() != tile.id) continue;
            const auto base = group.value("name").toString();
            auto name = base;
            for (int suffix = 2; names.contains(name); ++suffix) name = QStringLiteral("%1 (%2)").arg(base).arg(suffix);
            names.insert(name);
            changes.insert(it.key(), versioned(at, folderValue(name, tile.parent)));
        }
        const auto placements = shelf.value("placements").toObject();
        for (auto it = placements.cbegin(); it != placements.cend(); ++it) {
            if (it.value().toObject().value("value").toString() == tile.id)
                movedBooks.insert(it.key(), versioned(at, parentValue(tile.parent)));
        }
        saveLayout(changes, movedBooks);
    }

    void openBookLocation(const QString &id) {
        QNetworkRequest request(origin.resolved(QUrl("/api/open-book-location/" + id + "/stored")));
        request.setTransferTimeout(120000);
        auto *reply = network.post(request, QByteArray{});
        connect(reply, &QNetworkReply::finished, this, [this, reply] {
            const auto response = QJsonDocument::fromJson(reply->readAll()).object();
            const bool opened = reply->error() == QNetworkReply::NoError && response.value("opened").toBool();
            reply->deleteLater();
            if (!opened) {
                const auto message = response.value("error").toString(QStringLiteral("无法打开文件所在位置。"));
                showError(message);
            }
        });
    }

    void showTileActions(const Tile &tile, QPoint at) {
        if (!canEdit()) return;
        QMenu menu(this);
        QAction *rename = tile.folder ? menu.addAction(QStringLiteral("重命名")) : nullptr;
        QAction *location = tile.folder ? nullptr : menu.addAction(QStringLiteral("打开文件所在位置"));
        auto *move = menu.addAction(QStringLiteral("移动到文件夹"));
        auto *remove = menu.addAction(QStringLiteral("删除"));
        const auto *chosen = menu.exec(at);
        if (!chosen) return;
        if (chosen == rename) renameFolder(tile);
        else if (chosen == location) openBookLocation(tile.id);
        else if (chosen == move) moveTile(tile);
        else if (chosen == remove) deleteTile(tile);
    }

    void openImportPicker() {
        if (!canEdit()) return;
        view.openFilePicker();
    }

    void startImports(const QStringList &selectedPaths) {
        if (!canEdit()) return;
        const auto expanded = readtrail::FilePickerModel::expandSelections(selectedPaths);
        importPaths = expanded.files;
        importRoots = expanded.roots;
        if (importPaths.isEmpty()) {
            showError(QStringLiteral("没有找到可导入的文档。"));
            return;
        }
        importFolder = view.folder();
        importPlacements = {};
        importGroups = {};
        importAt = timestamp();
        importSuccess = importFailed = 0;
        editing = true;
        status->setText(QStringLiteral("正在导入文档…"));
        status->show();
        importNext();
    }

    QString importDestination(const QString &file) {
        auto parent = importFolder;
        const QString fileRoot = importRoots.value(file);
        if (fileRoot.isEmpty()) return parent;

        auto parts = QDir(fileRoot).relativeFilePath(file).split('/');
        parts.removeLast();
        const auto root = QFileInfo(fileRoot).fileName();
        if (!root.isEmpty()) parts.prepend(root);
        const auto saved = shelf.value("groups").toObject();
        for (const auto &part : parts) {
            QString match;
            for (const auto *groups : { &saved, static_cast<const QJsonObject *>(&importGroups) }) {
                for (auto it = groups->cbegin(); it != groups->cend(); ++it) {
                    const auto value = it.value().toObject().value("value").toObject();
                    if (value.value("name").toString() == part && value.value("parentId").toString() == parent) {
                        match = it.key();
                        break;
                    }
                }
                if (!match.isEmpty()) break;
            }
            if (match.isEmpty()) {
                match = QUuid::createUuid().toString(QUuid::WithoutBraces);
                importGroups.insert(match, versioned(importAt, folderValue(part, parent)));
            }
            parent = match;
        }
        return parent;
    }

    void importNext() {
        if (importPaths.isEmpty()) {
            editing = false;
            const auto done = [this](bool) {
                refresh();
                if (importFailed) showError(QStringLiteral("已处理 %1 份文档，%2 份导入失败。")
                                                 .arg(importSuccess).arg(importFailed));
            };
            if (importPlacements.isEmpty()) done(true);
            else saveLayout(importGroups, importPlacements, {}, done);
            return;
        }
        const auto path = importPaths.takeFirst();
        auto *file = new QFile(path, this);
        if (!file->open(QIODevice::ReadOnly)) {
            file->deleteLater();
            ++importFailed;
            QTimer::singleShot(0, this, [this] { importNext(); });
            return;
        }
        QNetworkRequest request(origin.resolved(QUrl("/api/import")));
        request.setTransferTimeout(120000);
        request.setHeader(QNetworkRequest::ContentTypeHeader, "application/octet-stream");
        request.setRawHeader("x-reader-filename", QUrl::toPercentEncoding(QFileInfo(path).fileName()));
        auto *reply = network.post(request, file);
        file->setParent(reply);
        connect(reply, &QNetworkReply::finished, this, [this, reply, path] {
            const auto book = QJsonDocument::fromJson(reply->readAll()).object();
            const auto id = book.value("id").toString();
            if (reply->error() == QNetworkReply::NoError && !id.isEmpty()) {
                ++importSuccess;
                if (book.value("added").toBool()) {
                    const auto parent = importDestination(path);
                    if (!parent.isEmpty()) importPlacements.insert(id, versioned(importAt, parent));
                }
            } else {
                ++importFailed;
            }
            reply->deleteLater();
            QTimer::singleShot(0, this, [this] { importNext(); });
        });
    }

    void refresh() {
        if (pending > 0 || editing) return;
        failed = false;
        pending = 4;
        status->setText(QStringLiteral("正在读取书架…"));
        status->show();
        fetch("/api/library", books, true);
        fetch("/api/shelf", shelf, true);
        fetch("/api/recent", recent, false);
        fetch("/api/last", lastReading, false);
        syncVocab();
    }

    void scheduleVocabSync() {
        if (benchmark) return;
        if (vocabSyncScheduled) return;
        vocabSyncScheduled = true;
        QTimer::singleShot(150, this, [this] {
            vocabSyncScheduled = false;
            syncVocab();
        });
    }

    void syncVocab() {
        if (benchmark) return;
        if (vocabSyncInFlight) {
            vocabSyncQueued = true;
            return;
        }
        vocabSyncInFlight = true;
        QNetworkRequest request(origin.resolved(QUrl("/api/vocab")));
        request.setHeader(QNetworkRequest::ContentTypeHeader, "application/json");
        const QByteArray payload = QJsonDocument(vocabStore.toSyncJson()).toJson(QJsonDocument::Compact);
        auto *reply = network.post(request, payload);
        connect(reply, &QNetworkReply::finished, this, [this, reply] {
            const auto doc = QJsonDocument::fromJson(reply->readAll());
            const bool ok = reply->error() == QNetworkReply::NoError && doc.isObject();
            reply->deleteLater();
            vocabSyncInFlight = false;
            if (ok) {
                applyingRemoteVocab = true;
                vocabStore.mergeFromJson(doc.object());
                applyingRemoteVocab = false;
            }
            if (vocabSyncQueued) {
                vocabSyncQueued = false;
                syncVocab();
            }
        });
    }

    void fetch(const QString &path, QJsonObject &destination, bool required) {
        auto *reply = network.get(QNetworkRequest(origin.resolved(QUrl(path))));
        connect(reply, &QNetworkReply::finished, this, [this, &destination, required, reply] {
            const auto json = QJsonDocument::fromJson(reply->readAll());
            if (reply->error() != QNetworkReply::NoError || !json.isObject()) {
                if (required) failed = true;
                else destination = {};
            } else {
                destination = json.object();
            }
            reply->deleteLater();
            if (--pending > 0) return;
            if (failed) {
                status->setText(QStringLiteral("无法读取书架。检查 Reader 服务后刷新。"));
                if (benchmark) {
                    QTextStream(stderr) << status->text() << Qt::endl;
                    QCoreApplication::exit(2);
                }
                return;
            }
            status->hide();
            view.load(books.value("books").toArray(), shelf, recent);
            if (!loaded && !benchmark) {
                loaded = true;
                const auto id = prefs.value("folder").toString();
                view.navigateToFolder(id);
                if (view.folder() == id) view.restoreScroll(prefs.value("scroll").toDouble());
                if (prefs.value("resumeOnStart", false).toBool()) {
                    Tile target = view.bookForId(prefs.value("lastBookId").toString());
                    if (target.id.isEmpty()) target = resumeBook();
                    if (!target.id.isEmpty()) openBook(target);
                }
            }
            resumeAction->setEnabled(!benchmark && !resumeBook().id.isEmpty());
            if (benchmark) {
                QTimer::singleShot(0, &view, [this] { view.benchmark(benchmarkFolder); });
            }
        });
    }

    QUrl origin;
    ShelfCanvas view;
    bool benchmark;
    QString benchmarkFolder;
    QNetworkAccessManager network;
    QStackedWidget *stack = nullptr;
    QWidget *shelfPage = nullptr;
    readtrail::NativeTextReader *textReader = nullptr;
    readtrail::NativePdfReader *pdfReader = nullptr;
    QString themeMode;
    QString lastOpenedBookId;
    bool closing = false;
    QAction *resumeAction = nullptr;
    QPushButton *shelfBrand = nullptr;
    QWidget *activeReader = nullptr;
    QString readerWindowTitle;
    bool switchingBook = false;
    bool closeAfterSwitch = false;
    QPushButton *back = nullptr;
    QPushButton *recentButton = nullptr;
    QPushButton *titleButton = nullptr;
    QAction *sortManualAction = nullptr;
    QAction *sortNameAction = nullptr;
    QAction *sortRecentAction = nullptr;
    QWidget *selectionBar = nullptr;
    QPushButton *selectAllButton = nullptr;
    QLabel *selectionCountLabel = nullptr;
    QPushButton *moveSelectedButton = nullptr;
    QPushButton *deleteSelectedButton = nullptr;
    QLabel *status = nullptr;
    QJsonObject books;
    QJsonObject shelf;
    QJsonObject recent;
    QJsonObject lastReading;
    int pending = 0;
    bool failed = false;
    bool editing = false;
    QStringList deleteQueue;
    int deleteSuccess = 0;
    int deleteFailed = 0;
    QStringList importPaths;
    QString importFolder;
    QHash<QString, QString> importRoots;
    double importAt = 0;
    QJsonObject importGroups;
    QJsonObject importPlacements;
    int importSuccess = 0;
    int importFailed = 0;
};

} // namespace

int main(int argc, char **argv) {
    QApplication app(argc, argv);
    QFont ui(QSettings("readtrail", "desktop").value("uiFont", "Noto Sans CJK SC").toString());
    ui.setPixelSize(15);
    app.setFont(ui);
    const auto args = app.arguments();
    if (args.size() < 2 || args.size() > 4 || (args.size() > 2 && args[2] != "--benchmark")) {
        QTextStream(stderr) << "Usage: readtrail-shelf BASE_URL [--benchmark [FOLDER_ID]]" << Qt::endl;
        return 2;
    }
    const QUrl origin(args[1]);
    Window window(origin, args.size() > 2, args.value(3));
    window.show();
    return app.exec();
}
