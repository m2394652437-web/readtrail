// Run with desktop/test.sh
#include "../desktop/toc_tree.h"
#include <QApplication>
#include <cassert>

using namespace readtrail;

int main(int argc, char **argv) {
    QApplication app(argc, argv);
    TocTree tree;
    tree.resetEntries({{"Introduction", 0, 0, 0, {}}, {"First", 1, 3, 0, "a"},
                       {"Second", 1, 8, 0, "b"}, {"Next", 0, 10, 1, {}}});
    assert(tree.topLevelItemCount() == 0);
    tree.showChapter(0);
    tree.show();
    app.processEvents();
    assert(tree.topLevelItemCount() == 2);
    auto *intro = tree.topLevelItem(0);
    assert(intro->isExpanded() && intro->childCount() == 2);
    auto *second = intro->child(1);
    assert(second->data(0, Qt::UserRole).toInt() == 8);
    assert(second->data(0, Qt::UserRole + 1).toInt() == 0);
    assert(second->data(0, Qt::UserRole + 2).toString() == "b");
    assert(tree.selectedItems().size() == 3);

    int changes = 0;
    QObject::connect(&tree, &QTreeWidget::itemSelectionChanged, [&] { ++changes; });
    for (int i = 0; i < 100; ++i) tree.showChapter(0);
    assert(!changes);
    second->setSelected(false);
    tree.showChapter(0);
    assert(second->isSelected());
    tree.showChapter(1);
    assert(tree.selectedItems().size() == 1 && tree.topLevelItem(1)->isSelected());

    tree.resetEntries({{"Heading", 0, 42, -1, {}}});
    assert(tree.topLevelItemCount() == 0);
    tree.showChapter(-1);
    assert(tree.topLevelItemCount() == 1 && tree.selectedItems().isEmpty());
    tree.topLevelItem(0)->setSelected(true);
    tree.showChapter(-1);
    assert(tree.topLevelItem(0)->isSelected());
    tree.resetEntries({});
    tree.showChapter(0);
    assert(tree.topLevelItemCount() == 0);
}
