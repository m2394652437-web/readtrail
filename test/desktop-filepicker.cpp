#include "../desktop/file_picker.h"

#include <QCoreApplication>
#include <QDir>
#include <QFile>
#include <QSettings>
#include <QTemporaryDir>
#include <cassert>
#include <iostream>

static void writeFile(const QString &path, const QByteArray &data = "x") {
    QFileInfo info(path);
    QDir().mkpath(info.absolutePath());
    QFile f(path);
    assert(f.open(QIODevice::WriteOnly));
    f.write(data);
    f.close();
}

int main(int argc, char **argv) {
    QCoreApplication app(argc, argv);

    QTemporaryDir tmp;
    assert(tmp.isValid());
    const QString root = QDir::cleanPath(tmp.path());

    // Build test directory tree
    writeFile(root + "/a.pdf", QByteArray(100, 'a'));
    writeFile(root + "/b.epub", QByteArray(50, 'b'));
    writeFile(root + "/c.markdown", "md content");
    writeFile(root + "/d.md", "md2");
    writeFile(root + "/e.txt", "txt");
    writeFile(root + "/ignored.jpg", "img");
    writeFile(root + "/ignored.zip", "zip");
    writeFile(root + "/books/one.pdf", "pdf1");
    writeFile(root + "/books/sub/two.epub", "epub2");
    writeFile(root + "/books/sub/skip.png", "png");
    writeFile(root + "/notes/note1.md", "n1");

    const QString testOrg = QStringLiteral("readtrail-test");
    const QString testApp = QStringLiteral("filepicker-unit-test");
    QSettings(testOrg, testApp).clear();

    {
        readtrail::FilePickerModel picker(nullptr, testOrg, testApp);
        picker.openPicker();
        assert(picker.isOpen());

        picker.navigateTo(root);
        assert(picker.currentPath() == root);
        assert(picker.errorText().isEmpty());

        // Unsupported files must be hidden; folders come first.
        const auto allEntries = picker.entries();
        assert(allEntries.size() == 7); // books, notes + a.pdf, b.epub, c.markdown, d.md, e.txt
        assert(allEntries.at(0).toMap().value("isDir").toBool());
        assert(allEntries.at(1).toMap().value("isDir").toBool());
        for (const auto &v : allEntries) {
            const QString name = v.toMap().value("name").toString();
            assert(name != "ignored.jpg" && name != "ignored.zip");
        }

        // Format filter: md includes both .md and .markdown (plus folders)
        picker.setFormatFilter("md");
        assert(picker.entries().size() == 4); // books, notes, c.markdown, d.md
        picker.setFormatFilter("pdf");
        assert(picker.entries().size() == 3); // books, notes, a.pdf
        picker.setFormatFilter("all");
        assert(picker.entries().size() == 7);

        // Search filter
        picker.setSearchText("epub");
        assert(picker.entries().size() == 1);
        assert(picker.entries().at(0).toMap().value("name").toString() == "b.epub");
        picker.setSearchText("");

        // Sort by size ascending/descending (folders remain first)
        picker.setSort("size"); // default desc for size
        assert(!picker.sortAscending());
        assert(picker.entries().at(2).toMap().value("name").toString() == "a.pdf");
        picker.setSort("size"); // toggle asc
        assert(picker.sortAscending());
        assert(picker.entries().at(2).toMap().value("name").toString() == "d.md");

        // Cross-directory persistent selection
        picker.selectSingleInCurrentDir(root + "/a.pdf");
        assert(picker.selectedCount() == 1);
        picker.toggleSelect(root + "/books");
        assert(picker.selectedCount() == 2);

        // Select all toggle in current directory (keeps cross-dir selections)
        picker.navigateTo(root + "/notes");
        assert(picker.canGoBack());
        picker.selectSingleInCurrentDir(root + "/notes/note1.md");
        assert(picker.selectedCount() == 3);
        picker.selectAllInCurrentDir(); // note1 already selected -> deselects current dir only
        assert(picker.selectedCount() == 2);
        picker.selectAllInCurrentDir(); // selects note1 again
        assert(picker.selectedCount() == 3);

        // Back / forward
        picker.goBack();
        assert(picker.currentPath() == root);
        assert(picker.canGoForward());
        picker.goForward();
        assert(picker.currentPath() == root + "/notes");

        // Invalid path sets error and preserves currentPath
        picker.navigateTo(root + "/does-not-exist");
        assert(!picker.errorText().isEmpty());
        assert(picker.currentPath() == root + "/notes");

        // Mixed selection expansion with overlap + nested folder dedup
        const auto expanded = readtrail::FilePickerModel::expandSelections({
            root + "/books",
            root + "/books/sub",
            root + "/books/one.pdf",
            root + "/a.pdf",
            root + "/ignored.jpg",
        });
        assert(expanded.files.size() == 3);
        assert(expanded.files.contains(root + "/books/one.pdf"));
        assert(expanded.files.contains(root + "/books/sub/two.epub"));
        assert(expanded.files.contains(root + "/a.pdf"));
        assert(expanded.roots.value(root + "/books/one.pdf") == root + "/books");
        assert(expanded.roots.value(root + "/books/sub/two.epub") == root + "/books");
        assert(expanded.roots.value(root + "/a.pdf").isEmpty());

        // Confirm emits accepted and saves lastDir
        QStringList acceptedPaths;
        QObject::connect(&picker, &readtrail::FilePickerModel::accepted,
                         [&](const QStringList &paths) { acceptedPaths = paths; });
        picker.confirmSelection();
        assert(!picker.isOpen());
        assert(acceptedPaths.size() == 3);
    }

    // Reopen with fresh instance: remembers last visited dir (root + "/notes")
    {
        readtrail::FilePickerModel picker2(nullptr, testOrg, testApp);
        picker2.openPicker();
        assert(picker2.currentPath() == root + "/notes");
    }

    QSettings(testOrg, testApp).clear();
    std::cout << "PASS filepicker unit tests\n";
    return 0;
}
