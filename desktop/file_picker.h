#pragma once

#include <QCollator>
#include <QDateTime>
#include <QDir>
#include <QDirIterator>
#include <QFileInfo>
#include <QHash>
#include <QLocale>
#include <QObject>
#include <QRegularExpression>
#include <QSet>
#include <QSettings>
#include <QStandardPaths>
#include <QString>
#include <QStringList>
#include <QVariantList>
#include <QVariantMap>
#include <algorithm>
#include <utility>

namespace readtrail {

class FilePickerModel : public QObject {
    Q_OBJECT

    Q_PROPERTY(bool open READ isOpen NOTIFY openChanged)
    Q_PROPERTY(QString currentPath READ currentPath NOTIFY directoryChanged)
    Q_PROPERTY(QVariantList breadcrumbs READ breadcrumbs NOTIFY directoryChanged)
    Q_PROPERTY(QVariantList places READ places NOTIFY placesChanged)
    Q_PROPERTY(QVariantList entries READ entries NOTIFY entriesChanged)
    Q_PROPERTY(QVariantList selectedItems READ selectedItems NOTIFY selectionChanged)
    Q_PROPERTY(int selectedCount READ selectedCount NOTIFY selectionChanged)
    Q_PROPERTY(bool canGoBack READ canGoBack NOTIFY historyChanged)
    Q_PROPERTY(bool canGoForward READ canGoForward NOTIFY historyChanged)
    Q_PROPERTY(bool canGoUp READ canGoUp NOTIFY directoryChanged)
    Q_PROPERTY(QString searchText READ searchText WRITE setSearchText NOTIFY filterChanged)
    Q_PROPERTY(QString formatFilter READ formatFilter WRITE setFormatFilter NOTIFY filterChanged)
    Q_PROPERTY(QString sortField READ sortField NOTIFY sortChanged)
    Q_PROPERTY(bool sortAscending READ sortAscending NOTIFY sortChanged)
    Q_PROPERTY(QString errorText READ errorText NOTIFY errorChanged)

public:
    struct ExpandedImport {
        QStringList files;
        QHash<QString, QString> roots; // filePath -> selected folder root (empty for standalone file)
    };

    explicit FilePickerModel(QObject *parent = nullptr,
                             QString settingsOrg = QStringLiteral("readtrail"),
                             QString settingsApp = QStringLiteral("desktop"))
        : QObject(parent),
          settingsOrg_(std::move(settingsOrg)),
          settingsApp_(std::move(settingsApp)) {
        loadSettings();
        buildPlaces();
    }

    static bool isSupportedExtension(const QString &ext) {
        const QString lower = ext.toLower();
        return lower == QLatin1String("pdf") ||
               lower == QLatin1String("epub") ||
               lower == QLatin1String("md") ||
               lower == QLatin1String("markdown") ||
               lower == QLatin1String("txt");
    }

    static bool isSupportedFile(const QString &path) {
        return isSupportedExtension(QFileInfo(path).suffix());
    }

    static bool matchesFormatFilter(const QString &ext, const QString &filter) {
        const QString lower = ext.toLower();
        if (filter == QLatin1String("all") || filter.isEmpty()) return isSupportedExtension(lower);
        if (filter == QLatin1String("md")) return lower == QLatin1String("md") || lower == QLatin1String("markdown");
        return lower == filter;
    }

    static QString formatSize(qint64 bytes) {
        if (bytes < 0) return {};
        if (bytes < 1024) return QStringLiteral("%1 B").arg(bytes);
        if (bytes < 1024 * 1024) return QStringLiteral("%1 KB").arg(QString::number(bytes / 1024.0, 'f', 1));
        if (bytes < 1024LL * 1024 * 1024) {
            return QStringLiteral("%1 MB").arg(QString::number(bytes / (1024.0 * 1024.0), 'f', 1));
        }
        return QStringLiteral("%1 GB").arg(QString::number(bytes / (1024.0 * 1024.0 * 1024.0), 'f', 2));
    }

    static ExpandedImport expandSelections(const QStringList &selectedPaths) {
        ExpandedImport result;
        QStringList folderRoots;
        QStringList standaloneFiles;

        for (const auto &raw : selectedPaths) {
            const QFileInfo info(raw);
            if (!info.exists()) continue;
            const QString abs = QDir::cleanPath(info.absoluteFilePath());
            if (info.isDir()) {
                folderRoots.append(abs);
            } else if (info.isFile() && info.isReadable() && isSupportedExtension(info.suffix())) {
                standaloneFiles.append(abs);
            }
        }

        // Remove duplicate or nested folder roots (keep the outermost selected root).
        folderRoots.removeDuplicates();
        std::sort(folderRoots.begin(), folderRoots.end(), [](const QString &a, const QString &b) {
            return a.size() < b.size();
        });
        QStringList topRoots;
        for (const auto &root : folderRoots) {
            bool nested = false;
            for (const auto &outer : topRoots) {
                if (isPathInside(root, outer)) {
                    nested = true;
                    break;
                }
            }
            if (!nested) topRoots.append(root);
        }

        QSet<QString> seen;
        for (const auto &root : topRoots) {
            QStringList filesInRoot;
            QDirIterator it(root, QDir::Files | QDir::Readable, QDirIterator::Subdirectories);
            while (it.hasNext()) {
                const QString file = QDir::cleanPath(QFileInfo(it.next()).absoluteFilePath());
                if (isSupportedFile(file)) filesInRoot.append(file);
            }
            filesInRoot.sort();
            for (const auto &file : filesInRoot) {
                if (seen.contains(file)) continue;
                seen.insert(file);
                result.files.append(file);
                result.roots.insert(file, root);
            }
        }

        standaloneFiles.removeDuplicates();
        standaloneFiles.sort();
        for (const auto &file : standaloneFiles) {
            if (seen.contains(file)) continue;
            seen.insert(file);
            result.files.append(file);
            result.roots.insert(file, QString());
        }

        return result;
    }

    bool isOpen() const { return open_; }
    QString currentPath() const { return currentPath_; }
    QVariantList breadcrumbs() const { return breadcrumbs_; }
    QVariantList places() const { return places_; }
    QVariantList entries() const { return entries_; }
    QVariantList selectedItems() const { return selectedItems_; }
    int selectedCount() const { return selectedOrder_.size(); }
    bool canGoBack() const { return historyIndex_ > 0; }
    bool canGoForward() const { return historyIndex_ >= 0 && historyIndex_ + 1 < history_.size(); }
    bool canGoUp() const {
        if (currentPath_.isEmpty()) return false;
        QDir dir(currentPath_);
        return dir.cdUp();
    }
    QString searchText() const { return searchText_; }
    QString formatFilter() const { return formatFilter_; }
    QString sortField() const { return sortField_; }
    bool sortAscending() const { return sortAscending_; }
    QString errorText() const { return errorText_; }

    Q_INVOKABLE void openPicker() {
        loadSettings();
        selectedOrder_.clear();
        selectedSet_.clear();
        rebuildSelectedItems();
        lastAnchorPath_.clear();
        searchText_.clear();
        errorText_.clear();
        formatFilter_ = QStringLiteral("all");
        emit filterChanged();
        emit errorChanged();

        const QString initial = resolveInitialDir();
        history_.clear();
        historyIndex_ = -1;
        setDirectory(initial, /*pushHistory=*/true, /*recordRecent=*/false);
        buildPlaces();
        if (!open_) {
            open_ = true;
            emit openChanged();
        }
    }

    Q_INVOKABLE void closePicker() {
        if (!open_) return;
        open_ = false;
        emit openChanged();
    }

    Q_INVOKABLE void navigateTo(const QString &rawPath) {
        QString cleaned = rawPath.trimmed();
        if (cleaned.isEmpty()) return;
        if (cleaned == QLatin1String("~")) {
            cleaned = QDir::homePath();
        } else if (cleaned.startsWith(QLatin1String("~/"))) {
            cleaned = QDir::homePath() + cleaned.mid(1);
        }
        const QFileInfo info(cleaned);
        if (!info.exists() || !info.isDir()) {
            setError(QStringLiteral("路径不存在：%1").arg(rawPath.trimmed()));
            return;
        }
        if (!info.isReadable()) {
            setError(QStringLiteral("无法读取该目录：%1").arg(rawPath.trimmed()));
            return;
        }
        const QString abs = QDir::cleanPath(info.absoluteFilePath());
        setError({});
        if (abs == currentPath_) {
            reloadEntries();
            return;
        }
        setDirectory(abs, /*pushHistory=*/true, /*recordRecent=*/true);
    }

    Q_INVOKABLE void goBack() {
        if (!canGoBack()) return;
        --historyIndex_;
        setError({});
        setDirectory(history_.at(historyIndex_), /*pushHistory=*/false, /*recordRecent=*/false);
        emit historyChanged();
    }

    Q_INVOKABLE void goForward() {
        if (!canGoForward()) return;
        ++historyIndex_;
        setError({});
        setDirectory(history_.at(historyIndex_), /*pushHistory=*/false, /*recordRecent=*/false);
        emit historyChanged();
    }

    Q_INVOKABLE void goUp() {
        if (currentPath_.isEmpty()) return;
        QDir dir(currentPath_);
        if (!dir.cdUp()) return;
        navigateTo(dir.absolutePath());
    }

    Q_INVOKABLE void refresh() {
        setError({});
        reloadEntries();
    }

    Q_INVOKABLE void setSearchText(const QString &text) {
        if (searchText_ == text) return;
        searchText_ = text;
        emit filterChanged();
        reloadEntries();
    }

    Q_INVOKABLE void setFormatFilter(const QString &filter) {
        const QString next = filter.trimmed().toLower();
        if (formatFilter_ == next || next.isEmpty()) return;
        formatFilter_ = next;
        emit filterChanged();
        reloadEntries();
    }

    Q_INVOKABLE void setSort(const QString &field) {
        const QString normalized = field.trimmed().toLower();
        if (normalized != QLatin1String("name") &&
            normalized != QLatin1String("mtime") &&
            normalized != QLatin1String("size") &&
            normalized != QLatin1String("type")) {
            return;
        }
        if (sortField_ == normalized) {
            sortAscending_ = !sortAscending_;
        } else {
            sortField_ = normalized;
            sortAscending_ = (normalized == QLatin1String("name") || normalized == QLatin1String("type"));
        }
        emit sortChanged();
        reloadEntries();
    }

    Q_INVOKABLE void toggleSelect(const QString &rawPath) {
        const QString path = QDir::cleanPath(rawPath);
        if (path.isEmpty()) return;
        if (selectedSet_.contains(path)) {
            selectedSet_.remove(path);
            selectedOrder_.removeAll(path);
        } else {
            selectedSet_.insert(path);
            selectedOrder_.append(path);
        }
        lastAnchorPath_ = path;
        rebuildSelectedItems();
        syncSelectionFlags();
    }

    Q_INVOKABLE void selectSingleInCurrentDir(const QString &rawPath) {
        const QString path = QDir::cleanPath(rawPath);
        if (path.isEmpty()) return;
        // Replace selections that belong to the current directory, preserving cross-directory items.
        QSet<QString> currentDirPaths;
        for (const auto &v : entries_) {
            currentDirPaths.insert(v.toMap().value(QStringLiteral("path")).toString());
        }
        for (const auto &p : currentDirPaths) {
            if (p != path && selectedSet_.remove(p)) {
                selectedOrder_.removeAll(p);
            }
        }
        if (!selectedSet_.contains(path)) {
            selectedSet_.insert(path);
            selectedOrder_.append(path);
        }
        lastAnchorPath_ = path;
        rebuildSelectedItems();
        syncSelectionFlags();
    }

    Q_INVOKABLE void selectRange(const QString &rawPath) {
        const QString path = QDir::cleanPath(rawPath);
        if (path.isEmpty()) return;
        if (lastAnchorPath_.isEmpty()) {
            selectSingleInCurrentDir(path);
            return;
        }
        int anchorIdx = -1;
        int targetIdx = -1;
        for (int i = 0; i < entries_.size(); ++i) {
            const QString p = entries_.at(i).toMap().value(QStringLiteral("path")).toString();
            if (p == lastAnchorPath_) anchorIdx = i;
            if (p == path) targetIdx = i;
        }
        if (anchorIdx < 0 || targetIdx < 0) {
            toggleSelect(path);
            return;
        }
        const int lo = std::min(anchorIdx, targetIdx);
        const int hi = std::max(anchorIdx, targetIdx);
        for (int i = lo; i <= hi; ++i) {
            const QString p = entries_.at(i).toMap().value(QStringLiteral("path")).toString();
            if (!selectedSet_.contains(p)) {
                selectedSet_.insert(p);
                selectedOrder_.append(p);
            }
        }
        rebuildSelectedItems();
        syncSelectionFlags();
    }

    Q_INVOKABLE void selectAllInCurrentDir() {
        if (entries_.isEmpty()) return;
        bool allSelected = true;
        for (const auto &v : entries_) {
            const QString p = v.toMap().value(QStringLiteral("path")).toString();
            if (!selectedSet_.contains(p)) {
                allSelected = false;
                break;
            }
        }
        if (allSelected) {
            for (const auto &v : entries_) {
                const QString p = v.toMap().value(QStringLiteral("path")).toString();
                if (selectedSet_.remove(p)) selectedOrder_.removeAll(p);
            }
        } else {
            for (const auto &v : entries_) {
                const QString p = v.toMap().value(QStringLiteral("path")).toString();
                if (!selectedSet_.contains(p)) {
                    selectedSet_.insert(p);
                    selectedOrder_.append(p);
                }
            }
        }
        rebuildSelectedItems();
        syncSelectionFlags();
    }

    Q_INVOKABLE void removeSelected(const QString &rawPath) {
        const QString path = QDir::cleanPath(rawPath);
        if (selectedSet_.remove(path)) {
            selectedOrder_.removeAll(path);
            rebuildSelectedItems();
            syncSelectionFlags();
        }
    }

    Q_INVOKABLE void clearSelection() {
        if (selectedOrder_.isEmpty()) return;
        selectedOrder_.clear();
        selectedSet_.clear();
        lastAnchorPath_.clear();
        rebuildSelectedItems();
        syncSelectionFlags();
    }

    Q_INVOKABLE void confirmSelection() {
        if (selectedOrder_.isEmpty()) return;
        const QStringList chosen = selectedOrder_;
        saveLastDir(currentPath_);
        closePicker();
        emit accepted(chosen);
    }

signals:
    void openChanged();
    void directoryChanged();
    void placesChanged();
    void entriesChanged();
    void selectionChanged();
    void historyChanged();
    void filterChanged();
    void sortChanged();
    void errorChanged();
    void accepted(const QStringList &paths);

private:
    static bool isPathInside(const QString &path, const QString &dir) {
        const QString cleanPath = QDir::cleanPath(path);
        const QString cleanDir = QDir::cleanPath(dir);
        if (cleanPath == cleanDir) return true;
        const QString prefix = cleanDir.endsWith('/') ? cleanDir : (cleanDir + '/');
        return cleanPath.startsWith(prefix);
    }

    void setError(const QString &text) {
        if (errorText_ == text) return;
        errorText_ = text;
        emit errorChanged();
    }

    QString resolveInitialDir() const {
        const QStringList candidates = {
            lastDir_,
            QStandardPaths::writableLocation(QStandardPaths::DocumentsLocation),
            QStandardPaths::writableLocation(QStandardPaths::DownloadLocation),
            QDir::homePath(),
        };
        for (const auto &c : candidates) {
            if (c.isEmpty()) continue;
            const QFileInfo info(c);
            if (info.exists() && info.isDir() && info.isReadable()) {
                return QDir::cleanPath(info.absoluteFilePath());
            }
        }
        return QDir::homePath();
    }

    void loadSettings() {
        QSettings settings(settingsOrg_, settingsApp_);
        lastDir_ = settings.value(QStringLiteral("filePickerLastDir")).toString();
        recentDirs_ = settings.value(QStringLiteral("filePickerRecentDirs")).toStringList();
        QStringList valid;
        for (const auto &d : recentDirs_) {
            const QFileInfo info(d);
            if (info.exists() && info.isDir()) {
                const QString abs = QDir::cleanPath(info.absoluteFilePath());
                if (!valid.contains(abs)) valid.append(abs);
            }
            if (valid.size() >= 8) break;
        }
        recentDirs_ = valid;
    }

    void saveLastDir(const QString &path) {
        if (path.isEmpty()) return;
        lastDir_ = QDir::cleanPath(path);
        QSettings settings(settingsOrg_, settingsApp_);
        settings.setValue(QStringLiteral("filePickerLastDir"), lastDir_);
    }

    void recordRecentDir(const QString &path) {
        const QString abs = QDir::cleanPath(path);
        if (abs.isEmpty()) return;
        recentDirs_.removeAll(abs);
        recentDirs_.prepend(abs);
        while (recentDirs_.size() > 8) recentDirs_.removeLast();
        QSettings settings(settingsOrg_, settingsApp_);
        settings.setValue(QStringLiteral("filePickerRecentDirs"), recentDirs_);
        buildPlaces();
    }

    void buildPlaces() {
        QVariantList list;
        QSet<QString> standardPaths;

        auto addStandard = [&](const QString &label, const QString &path, const QString &icon) {
            if (path.isEmpty()) return;
            const QFileInfo info(path);
            if (!info.exists() || !info.isDir()) return;
            const QString abs = QDir::cleanPath(info.absoluteFilePath());
            if (standardPaths.contains(abs)) return;
            standardPaths.insert(abs);
            list.append(QVariantMap{
                { QStringLiteral("name"), label },
                { QStringLiteral("path"), abs },
                { QStringLiteral("icon"), icon },
                { QStringLiteral("recent"), false },
            });
        };

        addStandard(QStringLiteral("主目录"), QDir::homePath(), QStringLiteral("home"));
        addStandard(QStringLiteral("桌面"), QStandardPaths::writableLocation(QStandardPaths::DesktopLocation), QStringLiteral("desktop"));
        addStandard(QStringLiteral("下载"), QStandardPaths::writableLocation(QStandardPaths::DownloadLocation), QStringLiteral("download"));
        addStandard(QStringLiteral("文档"), QStandardPaths::writableLocation(QStandardPaths::DocumentsLocation), QStringLiteral("docs"));

        for (const auto &raw : recentDirs_) {
            const QFileInfo info(raw);
            if (!info.exists() || !info.isDir()) continue;
            const QString abs = QDir::cleanPath(info.absoluteFilePath());
            if (standardPaths.contains(abs)) continue;
            const QString name = info.fileName().isEmpty() ? abs : info.fileName();
            list.append(QVariantMap{
                { QStringLiteral("name"), name },
                { QStringLiteral("path"), abs },
                { QStringLiteral("icon"), QStringLiteral("recent") },
                { QStringLiteral("recent"), true },
            });
        }

        places_ = list;
        emit placesChanged();
    }

    void buildBreadcrumbs() {
        QVariantList crumbs;
        if (currentPath_.isEmpty()) {
            breadcrumbs_ = crumbs;
            return;
        }
        const QString clean = QDir::cleanPath(currentPath_);
        if (clean == QLatin1String("/")) {
            crumbs.append(QVariantMap{
                { QStringLiteral("name"), QStringLiteral("/") },
                { QStringLiteral("path"), QStringLiteral("/") },
            });
            breadcrumbs_ = crumbs;
            return;
        }
        const QString home = QDir::cleanPath(QDir::homePath());
        QString built;
        if (clean.startsWith('/')) {
            crumbs.append(QVariantMap{
                { QStringLiteral("name"), QStringLiteral("/") },
                { QStringLiteral("path"), QStringLiteral("/") },
            });
            built = QStringLiteral("/");
        }
        const QStringList parts = clean.split('/', Qt::SkipEmptyParts);
        for (const auto &part : parts) {
            if (built.isEmpty() || built == QLatin1String("/")) built = built + part;
            else built = built + '/' + part;
            const QString label = (built == home && part != QLatin1String("/")) ? part : part;
            crumbs.append(QVariantMap{
                { QStringLiteral("name"), label },
                { QStringLiteral("path"), built },
            });
        }
        breadcrumbs_ = crumbs;
    }

    void setDirectory(const QString &absPath, bool pushHistory, bool recordRecent) {
        currentPath_ = QDir::cleanPath(absPath);
        lastAnchorPath_.clear();
        if (pushHistory) {
            while (history_.size() > historyIndex_ + 1) history_.removeLast();
            history_.append(currentPath_);
            historyIndex_ = history_.size() - 1;
            emit historyChanged();
        }
        saveLastDir(currentPath_);
        if (recordRecent) recordRecentDir(currentPath_);
        buildBreadcrumbs();
        emit directoryChanged();
        reloadEntries();
    }

    void reloadEntries() {
        if (currentPath_.isEmpty()) {
            entries_.clear();
            emit entriesChanged();
            return;
        }

        const QDir dir(currentPath_);
        const QFileInfoList rawEntries = dir.entryInfoList(
            QDir::Dirs | QDir::Files | QDir::NoDotAndDotDot | QDir::Readable,
            QDir::NoSort);

        const QString needle = searchText_.trimmed().toLower();
        struct Row {
            QString name;
            QString path;
            bool isDir = false;
            QString ext;
            qint64 sizeBytes = 0;
            qint64 mtimeMs = 0;
            QString mtimeText;
        };

        QVector<Row> rows;
        rows.reserve(rawEntries.size());
        for (const auto &info : rawEntries) {
            const QString name = info.fileName();
            if (!needle.isEmpty() && !name.toLower().contains(needle)) continue;
            const bool isDir = info.isDir();
            const QString ext = isDir ? QString() : info.suffix().toLower();
            if (!isDir && !matchesFormatFilter(ext, formatFilter_)) continue;
            Row r;
            r.name = name;
            r.path = QDir::cleanPath(info.absoluteFilePath());
            r.isDir = isDir;
            r.ext = ext;
            r.sizeBytes = isDir ? -1 : info.size();
            const QDateTime dt = info.lastModified();
            r.mtimeMs = dt.isValid() ? dt.toMSecsSinceEpoch() : 0;
            r.mtimeText = dt.isValid() ? dt.toString(QStringLiteral("yyyy-MM-dd HH:mm")) : QString();
            rows.append(std::move(r));
        }

        QCollator collator;
        collator.setNumericMode(true);
        collator.setCaseSensitivity(Qt::CaseInsensitive);

        std::sort(rows.begin(), rows.end(), [&](const Row &a, const Row &b) {
            // Folders always come first for clear browsing.
            if (a.isDir != b.isDir) return a.isDir;
            int cmp = 0;
            if (sortField_ == QLatin1String("mtime")) {
                if (a.mtimeMs != b.mtimeMs) cmp = (a.mtimeMs < b.mtimeMs) ? -1 : 1;
            } else if (sortField_ == QLatin1String("size")) {
                if (a.sizeBytes != b.sizeBytes) cmp = (a.sizeBytes < b.sizeBytes) ? -1 : 1;
            } else if (sortField_ == QLatin1String("type")) {
                cmp = collator.compare(a.ext, b.ext);
            }
            if (cmp == 0) cmp = collator.compare(a.name, b.name);
            return sortAscending_ ? (cmp < 0) : (cmp > 0);
        });

        QVariantList list;
        list.reserve(rows.size());
        for (const auto &r : rows) {
            list.append(QVariantMap{
                { QStringLiteral("name"), r.name },
                { QStringLiteral("path"), r.path },
                { QStringLiteral("isDir"), r.isDir },
                { QStringLiteral("ext"), r.ext.toUpper() },
                { QStringLiteral("sizeBytes"), r.sizeBytes },
                { QStringLiteral("sizeText"), r.isDir ? QStringLiteral("文件夹") : formatSize(r.sizeBytes) },
                { QStringLiteral("mtimeMs"), r.mtimeMs },
                { QStringLiteral("mtimeText"), r.mtimeText },
                { QStringLiteral("selected"), selectedSet_.contains(r.path) },
            });
        }
        entries_ = std::move(list);
        emit entriesChanged();
    }

    void rebuildSelectedItems() {
        QVariantList list;
        list.reserve(selectedOrder_.size());
        for (const auto &path : selectedOrder_) {
            const QFileInfo info(path);
            const bool isDir = info.isDir();
            list.append(QVariantMap{
                { QStringLiteral("name"), info.fileName().isEmpty() ? path : info.fileName() },
                { QStringLiteral("path"), path },
                { QStringLiteral("isDir"), isDir },
                { QStringLiteral("ext"), isDir ? QStringLiteral("DIR") : info.suffix().toUpper() },
            });
        }
        selectedItems_ = std::move(list);
        emit selectionChanged();
    }

    void syncSelectionFlags() {
        bool changed = false;
        for (auto &item : entries_) {
            QVariantMap map = item.toMap();
            const bool shouldSelect = selectedSet_.contains(map.value(QStringLiteral("path")).toString());
            if (map.value(QStringLiteral("selected")).toBool() != shouldSelect) {
                map.insert(QStringLiteral("selected"), shouldSelect);
                item = map;
                changed = true;
            }
        }
        if (changed) emit entriesChanged();
    }

    QString settingsOrg_;
    QString settingsApp_;
    bool open_ = false;
    QString currentPath_;
    QString lastDir_;
    QStringList recentDirs_;
    QStringList history_;
    int historyIndex_ = -1;
    QVariantList breadcrumbs_;
    QVariantList places_;
    QVariantList entries_;
    QStringList selectedOrder_;
    QSet<QString> selectedSet_;
    QVariantList selectedItems_;
    QString lastAnchorPath_;
    QString searchText_;
    QString formatFilter_ = QStringLiteral("all");
    QString sortField_ = QStringLiteral("name");
    bool sortAscending_ = true;
    QString errorText_;
};

} // namespace readtrail
