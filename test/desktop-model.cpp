// Run with desktop/test.sh
#include "../desktop/text_block_model.h"
#include <cassert>

using namespace readtrail;

int main() {
    TextBlockModel model;
    TextBlockModel::BlockItem block;
    block.text = "a<b&c>\n\"";
    model.loadBlocks({block, block, block}, true, false);
    auto html = [&](int row) {
        return model.data(model.index(row), TextBlockModel::RichHtmlRole).toString();
    };
    const auto plain = html(0);
    assert(plain.contains("a&lt;b&amp;c&gt;<br/>&quot;"));
    QVector<int> changes;
    QObject::connect(&model, &TextBlockModel::dataChanged,
                     [&](const QModelIndex &index) { changes.append(index.row()); });
    QHash<int, QVector<TextRange>> lines{{0, {{0, 1}}}, {1, {{0, 2}}}};
    model.updateMarks(lines, {});
    assert(changes.size() == 2 && changes.contains(0) && changes.contains(1));
    const auto marked = html(0);
    assert(marked != plain && marked.contains("underline"));
    changes.clear();
    model.updateMarks(lines, {});
    assert(changes.isEmpty());
    lines[0] = {{1, 3}};
    model.updateMarks(lines, {});
    assert(changes == QVector<int>{0} && html(0) != marked);
    changes.clear();
    lines.remove(0);
    model.updateMarks(lines, {{0, {{2, 4}}}});
    assert(changes == QVector<int>{0} && html(0).contains("underline"));
    changes.clear();
    model.updateMarks(lines, {});
    assert(changes == QVector<int>{0} && html(0) == plain);
    model.setSearchHit(0, 0, 1);
    assert(html(0).contains("background-color"));
    model.setSearchHit(-1, 0, 0);
    assert(html(0) == plain);
    // Unsorted overlapping marks retain inner boundaries and clipped ends.
    block.text = "abcdefghij";
    model.loadBlocks({block}, false, false);
    model.updateMarks({{0, {{5, 7}, {-1, 8}, {2, 3}, {0, 4}, {9, 1}}}},
                      {{0, {{8, 15}, {4, 6}, {7, 7}}}});
    model.setSearchHit(0, 1, 1);
    const auto nestedMarks = html(0);
    model.updateMarks({{0, {{0, 1}, {1, 2}, {2, 3}, {3, 4}, {4, 5}, {5, 7}, {7, 8}}}},
                      {{0, {{4, 6}, {8, 10}}}});
    assert(html(0) == nestedMarks);
    QVector<TextRange> dense;
    for (int i = 1023; i >= 0; --i) dense.append({i * 3, i * 3 + 2});
    block.text = QString("ab ").repeated(1024);
    model.loadBlocks({block}, false, false);
    model.updateMarks({{0, dense}}, {{0, dense}});
    assert(html(0).count("text-decoration:underline") == 2048);
    block.headingLevel = 2;
    block.text = "**hello**";
    model.loadBlocks({block}, false, true);
    assert(html(0).contains("<b>hello</b>") && html(0).contains("145%"));
    // Adjacent delimiters share one display position. Emoji occupy two UTF-16 units.
    block.text = "# **A**`😀`Z";
    model.loadBlocks({block}, false, true);
    const QVector<int> offsets{4, 8, 9, 11, 12};
    for (int i = 0; i < offsets.size(); ++i)
        assert(model.displayToLocalOffset(0, i) == offsets.at(i));
    assert(model.displayToLocalOffset(0, -1) == 4);
    assert(model.displayToLocalOffset(0, 99) == 12);
    model.updateMarks({{0, {{3, 11}}}}, {});
    const auto formatted = html(0);
    assert(formatted.contains("<b>") && formatted.contains("<code "));
    assert(formatted.contains("😀") && formatted.count("text-decoration:underline") == 2);
    assert(!formatted.contains('*') && !formatted.contains('`'));

    block.text = "## <Title>";
    model.loadBlocks({block}, false, true);
    assert(html(0).contains("&lt;Title&gt;") && !html(0).contains("##"));
    assert(model.displayToLocalOffset(0, 0) == 3);
    block.text = "no formatting";
    model.loadBlocks({block}, false, true);
    assert(model.displayToLocalOffset(0, 5) == 5);

    // A nested EPUB tag may precede its parent in source order. Compare the
    // sweep against the short-list path, including clipped and split spans.
    TextBlockModel::BlockItem epub;
    epub.text = "abcdefghij";
    epub.offset = 100;
    auto addSpan = [&](int start, int end, const QString &tag) {
        EpubSpan span;
        span.start = start;
        span.end = end;
        span.tag = tag;
        epub.spans.append(span);
    };
    addSpan(102, 106, "i");
    addSpan(90, 111, "b");
    addSpan(104, 108, "u");
    addSpan(106, 109, "s");
    auto renderEpub = [&] {
        model.loadBlocks({epub}, true, false);
        model.setSearchHit(0, 105 - epub.offset, 2);
        return html(0);
    };
    const auto nested = renderEpub();
    assert(nested.contains("<i><b>cd</b></i>"));
    for (int i = 0; i < 10; ++i) addSpan(200 + i, 201 + i, "s");
    assert(renderEpub() == nested);
    epub.spans.clear();
    epub.text = QString("ab ").repeated(1024);
    for (int i = 1023; i >= 0; --i) addSpan(100 + i * 3, 102 + i * 3, "b");
    model.loadBlocks({epub}, true, false);
    assert(html(0).count("<b>ab</b>") == 1024);

    // Read beyond both cache budgets, then revisit the first block.
    block.text = QString("**abc** ").repeated(24);
    model.loadBlocks(QVector<TextBlockModel::BlockItem>(20000, block), false, true);
    const QString first = html(0);
    for (int row = 0; row < model.rowCount(); ++row) {
        assert(html(row) == first);
        assert(model.displayToLocalOffset(row, 4) == 10);
    }
    assert(html(0) == first && model.displayToLocalOffset(0, 4) == 10);

    // Oversized entries must still be usable even when they cannot be cached.
    block.text = QString(4200000, 'x');
    model.loadBlocks({block}, false, false);
    assert(html(0).contains(block.text));
    block.text = QString("**a** ").repeated(132000);
    model.loadBlocks({block}, false, true);
    assert(model.displayToLocalOffset(0, 263998) == 131999 * 6 + 2);

    // EPUB headings H1-H6 render distinct colors in both light and dark themes;
    // body paragraphs and Markdown headings do not receive EPUB heading colors.
    {
        QVector<TextBlockModel::BlockItem> headings;
        for (int lvl = 0; lvl <= 6; ++lvl) {
            TextBlockModel::BlockItem h;
            h.text = QString("Title %1").arg(lvl);
            h.headingLevel = lvl;
            headings.append(h);
        }
        QRegularExpression colorRe(QStringLiteral("<p style=\"[^\"]*color:(#[0-9a-fA-F]{6});"));

        model.setStyleParams(themePalette(false), QStringLiteral("#2563eb"));
        model.loadBlocks(headings, true, false);
        assert(!colorRe.match(html(0)).hasMatch());
        QSet<QString> lightColors;
        for (int lvl = 1; lvl <= 6; ++lvl) {
            const auto m = colorRe.match(html(lvl));
            assert(m.hasMatch());
            lightColors.insert(m.captured(1));
        }
        assert(lightColors.size() == 6);

        model.setStyleParams(themePalette(true), QStringLiteral("#2563eb"));
        assert(!colorRe.match(html(0)).hasMatch());
        QSet<QString> darkColors;
        for (int lvl = 1; lvl <= 6; ++lvl) {
            const auto m = colorRe.match(html(lvl));
            assert(m.hasMatch());
            assert(!lightColors.contains(m.captured(1)));
            darkColors.insert(m.captured(1));
        }
        assert(darkColors.size() == 6);

        model.loadBlocks(headings, false, true);
        for (int lvl = 1; lvl <= 6; ++lvl) {
            assert(!colorRe.match(html(lvl)).hasMatch());
        }
    }

    model.clear();
    assert(model.rowCount() == 0);
}
