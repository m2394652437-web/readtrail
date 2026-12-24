#pragma once

#include <QString>
#include <QStringMatcher>
#include <QVector>
#include <algorithm>

namespace readtrail {

struct SearchHit {
    int block = 0;
    int start = 0;   // block-local UTF-16 offset
    int length = 0;
    QString preview;
};

template<class Block>
void searchTextBlocks(const QVector<Block> &blocks, const QString &query, QVector<SearchHit> &hits) {
    constexpr int limit = 100;
    hits.clear();
    const QString needle = query.trimmed();
    if (needle.isEmpty()) return;

    const int length = int(needle.size());
    // Reuse the pattern skip table across paragraphs and their boundaries.
    // QStringMatcher may miss case-folded surrogate pairs (e.g. Deseret).
    const bool useMatcher = length > 1 && std::none_of(needle.cbegin(), needle.cend(),
                                                      [](QChar c) { return c.isSurrogate(); });
    const QStringMatcher matcher(useMatcher ? needle : QString(), Qt::CaseInsensitive);
    const auto find = [&](const QString &text, int from) {
        return useMatcher ? matcher.indexIn(text, from)
                          : text.indexOf(needle, from, Qt::CaseInsensitive);
    };
    QString boundary;
    for (int i = 0; i < int(blocks.size()) && hits.size() < limit; ++i) {
        const QString &text = blocks.at(i).text;
        if (text.isEmpty()) continue;
        int from = 0;
        while (hits.size() < limit) {
            const int pos = find(text, from);
            if (pos < 0) break;
            const int start = std::max(0, pos - 24);
            hits.append(SearchHit{i, pos, length, text.mid(start, pos - start + length + 45)});
            from = pos + length;
        }

        if (length == 1 || hits.size() == limit || i + 1 == int(blocks.size())) continue;
        const QString &next = blocks.at(i + 1).text;
        const int tail = std::min(int(text.size()), length - 1);
        const int head = std::min(int(next.size()), length - 1);
        if (tail + head < length) continue;

        // Both slices are shorter than the query, so every match crosses the
        // boundary. Reuse one buffer instead of allocating slices per block.
        boundary.resize(tail + head);
        auto *data = boundary.data();
        std::copy_n(text.constData() + text.size() - tail, tail, data);
        std::copy_n(next.constData(), head, data + tail);
        const int pos = find(boundary, 0);
        if (pos < 0) continue;

        // Navigation highlights only the part in the first block.
        const int localLength = tail - pos;
        hits.append(SearchHit{i, int(text.size()) - localLength, localLength,
                              boundary.mid(std::max(0, pos - 16), 80)});
    }
}

} // namespace readtrail
