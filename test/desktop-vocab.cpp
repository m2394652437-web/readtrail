#include "../desktop/text_block_model.h"
#include "../desktop/vocab_store.h"
#include <QCoreApplication>
#include <QTemporaryDir>
#include <cassert>
#include <iostream>

using namespace readtrail;

int main(int argc, char **argv) {
    QCoreApplication app(argc, argv);

    QTemporaryDir tmp;
    assert(tmp.isValid());

    // 1. VocabStore CRUD + persistence
    {
        VocabStore store(tmp.path());
        assert(store.entries().isEmpty());

        VocabEntry e1;
        e1.bookId = QStringLiteral("epub-1");
        e1.bookTitle = QStringLiteral("The Great Gatsby");
        e1.blockIndex = 3;
        e1.startOffset = 7;
        e1.endOffset = 16;
        e1.docStart = 107;
        e1.docEnd = 116;
        e1.term = QStringLiteral("ephemeral");
        e1.definition = QStringLiteral("adj. 短暂的，转瞬即逝的");
        e1.context = QStringLiteral("It was an ephemeral moment of peace.");
        const QString id1 = store.addEntry(e1);
        assert(!id1.isEmpty());

        VocabEntry e2;
        e2.bookId = QStringLiteral("md-2");
        e2.bookTitle = QStringLiteral("Notes");
        e2.blockIndex = 0;
        e2.startOffset = 0;
        e2.endOffset = 11;
        e2.term = QStringLiteral("break a leg");
        e2.definition = QStringLiteral("phr. 祝好运");
        e2.context = QStringLiteral("Break a leg tonight!");
        const QString id2 = store.addEntry(e2);
        assert(!id2.isEmpty());

        // Filter by book
        assert(store.filter(QStringLiteral("epub-1"), {}).size() == 1);
        assert(store.filter({}, QStringLiteral("短暂")).size() == 1);
        assert(store.filter({}, QStringLiteral("Gatsby")).size() == 1);

        // Books list
        const auto books = store.books();
        assert(books.size() == 2);

        // Mastery toggle + filter
        assert(store.setMastered(id1, true));
        assert(store.filter({}, {}, 1).size() == 1);
        assert(store.filter({}, {}, 0).size() == 1);

        // Update
        assert(store.updateEntry(id2, QStringLiteral("break a leg"), QStringLiteral("祝你演出顺利"),
                                 QStringLiteral("Break a leg tonight!"), false));
        assert(store.entryById(id2)->definition == QStringLiteral("祝你演出顺利"));

        // Export Markdown & TSV
        const QString md = VocabStore::exportMarkdown(store.entries());
        assert(md.contains(QStringLiteral("ephemeral")));
        assert(md.contains(QStringLiteral("已掌握")));
        const QString tsv = VocabStore::exportTsv(store.entries());
        assert(tsv.startsWith(QStringLiteral("词条\t释义\t")));
        assert(tsv.contains(QStringLiteral("break a leg\t祝你演出顺利\t")));

        // Persistence across reload
        VocabStore reloaded(tmp.path());
        assert(reloaded.entries().size() == 2);
        assert(reloaded.entryById(id1)->mastered == true);

        // Remove
        assert(reloaded.removeEntry(id1));
        assert(reloaded.entries().size() == 1);
        assert(!reloaded.entryById(id1).has_value());
    }

    // 2. Context sentence extraction
    {
        const QString para = QStringLiteral("First sentence. The quick ephemeral fox jumps! Last one.");
        const QString ctx = VocabStore::extractContextSentence(para, 26, 35);
        assert(ctx == QStringLiteral("The quick ephemeral fox jumps!"));
    }

    // 3. TextBlockModel vocab mark rendering
    {
        TextBlockModel model;
        TextBlockModel::BlockItem blk;
        blk.text = QStringLiteral("It was an ephemeral moment.");
        blk.offset = 0;
        model.loadBlocks({blk}, false, false);

        const QModelIndex idx = model.index(0);
        assert(!model.data(idx, TextBlockModel::HasHighlightRole).toBool());

        QHash<int, QVector<VocabRange>> marks;
        marks[0].append(VocabRange{10, 19, QStringLiteral("vocab-abc")});
        model.updateVocabMarks(marks);

        assert(model.data(idx, TextBlockModel::HasHighlightRole).toBool());
        const QString html = model.data(idx, TextBlockModel::RichHtmlRole).toString();
        assert(html.contains(QStringLiteral("href=\"vocab://vocab-abc\"")));
        assert(html.contains(QStringLiteral("ephemeral")));

        model.updateVocabMarks({});
        assert(!model.data(idx, TextBlockModel::HasHighlightRole).toBool());
        const QString cleared = model.data(idx, TextBlockModel::RichHtmlRole).toString();
        assert(!cleared.contains(QStringLiteral("vocab://vocab-abc")));
    }

    // 4. Sync merge & tombstone persistence
    {
        QTemporaryDir syncTmp;
        assert(syncTmp.isValid());
        VocabStore local(syncTmp.path());
        VocabEntry a;
        a.id = QStringLiteral("v-a");
        a.term = QStringLiteral("alpha");
        a.definition = QStringLiteral("old");
        a.created = QStringLiteral("2026-12-01T00:00:00.000Z");
        local.addEntry(a);

        VocabEntry b;
        b.id = QStringLiteral("v-b");
        b.term = QStringLiteral("beta");
        local.addEntry(b);

        // Local delete records tombstone across reload
        assert(local.removeEntry(QStringLiteral("v-b")));
        VocabStore reloaded(syncTmp.path());
        assert(reloaded.deletedIds().contains(QStringLiteral("v-b")));
        assert(reloaded.entries().size() == 1);

        QJsonObject remote;
        remote.insert(QStringLiteral("version"), 1);
        QJsonArray remoteEntries;
        VocabEntry aNew = a;
        aNew.definition = QStringLiteral("new-from-phone");
        aNew.mastered = true;
        aNew.updated = QStringLiteral("2099-01-01T00:00:00.000Z");
        remoteEntries.append(aNew.toJson());
        VocabEntry bResurrect = b;
        bResurrect.updated = QStringLiteral("2099-01-01T00:00:00.000Z");
        remoteEntries.append(bResurrect.toJson());
        VocabEntry c;
        c.id = QStringLiteral("v-c");
        c.term = QStringLiteral("gamma");
        c.updated = QStringLiteral("2026-12-05T00:00:00.000Z");
        remoteEntries.append(c.toJson());
        remote.insert(QStringLiteral("entries"), remoteEntries);
        remote.insert(QStringLiteral("deleted"), QJsonArray{QStringLiteral("v-remote-del")});

        assert(reloaded.mergeFromJson(remote));
        assert(reloaded.entries().size() == 2);
        assert(!reloaded.entryById(QStringLiteral("v-b")).has_value());
        assert(reloaded.entryById(QStringLiteral("v-a"))->definition == QStringLiteral("new-from-phone"));
        assert(reloaded.entryById(QStringLiteral("v-a"))->mastered == true);
        assert(reloaded.entryById(QStringLiteral("v-c")).has_value());
        assert(reloaded.deletedIds().contains(QStringLiteral("v-remote-del")));
        // Merging the same payload again is a no-op
        assert(!reloaded.mergeFromJson(remote));
    }

    std::cout << "All desktop-vocab assertions passed\n";
    return 0;
}
