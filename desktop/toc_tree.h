#pragma once

#include <QHash>
#include <QTreeWidget>
#include <QVector>
#include <algorithm>
#include <utility>

namespace readtrail {

struct TocEntry {
    QString title;
    int depth = 0;
    int block = 0;
    int chapter = -1;
    QString anchor;
};

class TocTree final : public QTreeWidget {
public:
    explicit TocTree(QWidget *parent = nullptr) : QTreeWidget(parent) {
        setObjectName(QStringLiteral("sideToc"));
        setHeaderHidden(true);
        setIndentation(14);
        setRootIsDecorated(false);
        setItemsExpandable(false);
        setSelectionMode(QAbstractItemView::MultiSelection);
        setMouseTracking(true);
        setWordWrap(true);
        setCursor(Qt::PointingHandCursor);
        // A click may toggle a selection even when the chapter stays the same.
        connect(this, &QTreeWidget::itemSelectionChanged, this, [this] { highlighted_ = -1; });
    }

    void resetEntries(const QVector<TocEntry> &entries) {
        highlighted_ = -1;
        byChapter_.clear();
        clear();
        pending_ = entries;
    }

    void showChapter(int chapter) {
        if (!pending_.isEmpty()) populate();
        if (chapter < 0 || highlighted_ == chapter) return;
        clearSelection();
        for (auto *item : byChapter_.value(chapter)) item->setSelected(true);
        highlighted_ = chapter;
    }

private:
    void populate() {
        QVector<QTreeWidgetItem *> stack;
        QList<QTreeWidgetItem *> roots;
        for (const auto &entry : std::as_const(pending_)) {
            const int depth = std::max(0, entry.depth);
            while (stack.size() > depth) stack.pop_back();
            auto *item = new QTreeWidgetItem(QStringList{entry.title});
            item->setData(0, Qt::UserRole, entry.block);
            item->setData(0, Qt::UserRole + 1, entry.chapter);
            item->setData(0, Qt::UserRole + 2, entry.anchor);
            if (stack.isEmpty()) roots.append(item);
            else stack.last()->addChild(item);
            if (entry.chapter >= 0) byChapter_[entry.chapter].append(item);
            stack.append(item);
        }
        pending_ = {};
        addTopLevelItems(roots);
        expandAll();
    }

    QVector<TocEntry> pending_;
    QHash<int, QList<QTreeWidgetItem *>> byChapter_;
    int highlighted_ = -1;
};

} // namespace readtrail
