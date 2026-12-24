#pragma once

#include "shelf_bridge.h"
#include "text_position.h"
#include <QAbstractListModel>
#include <QCache>
#include <QHash>
#include <QRegularExpression>
#include <QSet>
#include <QVariantMap>
#include <QVector>
#include <algorithm>
#include <cmath>
#include <utility>

namespace readtrail {

struct TextRange {
    int start = 0;
    int end = 0;

    bool operator==(const TextRange &) const = default;
};

struct VocabRange {
    int start = 0;
    int end = 0;
    QString id;

    bool operator==(const VocabRange &) const = default;
};

struct EpubTarget {
    int chapter = -1;
    QString anchor;
};

struct EpubSpan {
    int start = 0; // document UTF-16 offset
    int end = 0;   // document UTF-16 offset
    QString tag;
    EpubTarget target;
    QString color;
    double scale = 0.0;
    QString note;
};

struct EpubImageRef {
    int offset = 0;
    int order = 0;
    QString key;
    QString url;
    QString alt;
    int width = 0;
    int height = 0;
};

class TextBlockModel final : public QAbstractListModel {
    Q_OBJECT

public:
    enum Roles {
        PlainTextRole = Qt::UserRole + 1,
        RichHtmlRole,
        BlockIndexRole,
        BlockOffsetRole,
        HeadingLevelRole,
        IsBlankRole,
        ImagesRole,
        HasHighlightRole,
    };

    struct BlockItem {
        QString text;
        int offset = 0;
        int chapter = -1;
        int headingLevel = 0;
        bool isBlank = false;
        QVector<EpubSpan> spans;
        QVector<EpubImageRef> images;
    };

    explicit TextBlockModel(QObject *parent = nullptr) : QAbstractListModel(parent) {
        theme_ = themePalette(false);
    }

    int rowCount(const QModelIndex &parent = QModelIndex()) const override {
        if (parent.isValid()) return 0;
        return int(blocks_.size());
    }

    QVariant data(const QModelIndex &index, int role = Qt::DisplayRole) const override {
        if (!index.isValid() || index.row() < 0 || index.row() >= int(blocks_.size())) return {};
        const int row = index.row();
        const BlockItem &item = blocks_.at(row);
        switch (role) {
        case PlainTextRole:
            return item.text;
        case RichHtmlRole:
            return cachedRichHtml(row);
        case BlockIndexRole:
            return row;
        case BlockOffsetRole:
            return item.offset;
        case HeadingLevelRole:
            return item.headingLevel;
        case IsBlankRole:
            return item.isBlank;
        case ImagesRole: {
            QVariantList out;
            out.reserve(item.images.size());
            for (const auto &img : item.images) {
                out.append(QVariantMap{
                    {QStringLiteral("url"), img.url},
                    {QStringLiteral("alt"), img.alt},
                    {QStringLiteral("width"), img.width},
                    {QStringLiteral("height"), img.height},
                });
            }
            return out;
        }
        case HasHighlightRole:
            return (searchHitBlock_ == row && searchHitLength_ > 0) ||
                   underlines_.contains(row) || noteMarks_.contains(row) || vocabMarks_.contains(row);
        default:
            return {};
        }
    }

    QHash<int, QByteArray> roleNames() const override {
        return {
            {PlainTextRole, "plainText"},
            {RichHtmlRole, "richHtml"},
            {BlockIndexRole, "blockIndex"},
            {BlockOffsetRole, "blockOffset"},
            {HeadingLevelRole, "headingLevel"},
            {IsBlankRole, "isBlank"},
            {ImagesRole, "images"},
            {HasHighlightRole, "hasHighlight"},
        };
    }

    void clear() { loadBlocks({}, false, false); }

    void loadBlocks(QVector<BlockItem> items, bool isEpub, bool isMarkdown) {
        beginResetModel();
        blocks_ = std::move(items);
        isEpub_ = isEpub;
        isMarkdown_ = isMarkdown;
        underlines_.clear();
        noteMarks_.clear();
        searchHitBlock_ = -1;
        searchHitStart_ = 0;
        searchHitLength_ = 0;
        htmlCache_.clear();
        mdDisplayMapCache_.clear();
        endResetModel();
    }

    const QVector<BlockItem> &blocks() const { return blocks_; }
    bool isEpub() const { return isEpub_; }
    bool isMarkdown() const { return isMarkdown_; }

    int blockAtOffset(int docOffset) const {
        return std::max(0, indexAtOrBefore(blocks_, docOffset, &BlockItem::offset));
    }

    // Maps a QML TextEdit selection index (display text) back to original UTF-16 block-local index.
    int displayToLocalOffset(int row, int displayPos) const {
        if (row < 0 || row >= int(blocks_.size())) return 0;
        const BlockItem &item = blocks_.at(row);
        if (!isMarkdown_ || isEpub_) {
            return std::clamp(displayPos, 0, int(item.text.size()));
        }
        const auto &map = markdownDisplayMap(row);
        const int pos = std::clamp(displayPos, 0, int(item.text.size()));
        const int i = indexAtOrBefore(map, pos, &HiddenRun::displayStart);
        if (i < 0) return pos;
        const int hidden = map.at(i).hiddenTotal;
        return std::min(pos, int(item.text.size()) - hidden) + hidden;
    }

    void setStyleParams(const ThemePalette &theme, const QString &underlineColor, double lineHeight = 1.85) {
        theme_ = theme;
        underlineColor_ = underlineColor.isEmpty() ? QStringLiteral("#2563eb") : underlineColor;
        lineHeight_ = std::clamp(lineHeight, 1.3, 2.8);
        htmlCache_.clear();
        if (!blocks_.isEmpty()) {
            emit dataChanged(index(0), index(int(blocks_.size()) - 1), {RichHtmlRole});
        }
    }

    void updateMarks(const QHash<int, QVector<TextRange>> &underlines,
                     const QHash<int, QVector<TextRange>> &noteMarks) {
        QSet<int> dirtyRows;
        const auto collectChanges = [&dirtyRows](const auto &before, const auto &after) {
            for (auto it = before.cbegin(); it != before.cend(); ++it) {
                const auto next = after.constFind(it.key());
                if (next == after.cend() || next.value() != it.value()) dirtyRows.insert(it.key());
            }
            for (auto it = after.cbegin(); it != after.cend(); ++it) {
                if (!before.contains(it.key())) dirtyRows.insert(it.key());
            }
        };
        collectChanges(underlines_, underlines);
        collectChanges(noteMarks_, noteMarks);
        if (dirtyRows.isEmpty()) return;

        underlines_ = underlines;
        noteMarks_ = noteMarks;

        // Observers may read other rows synchronously during dataChanged.
        for (int row : dirtyRows) htmlCache_.remove(row);
        for (int row : dirtyRows) {
            if (row < 0 || row >= int(blocks_.size())) continue;
            const QModelIndex idx = index(row);
            emit dataChanged(idx, idx, {RichHtmlRole, HasHighlightRole});
        }
    }

    void updateVocabMarks(const QHash<int, QVector<VocabRange>> &marks) {
        QSet<int> dirtyRows;
        for (auto it = vocabMarks_.cbegin(); it != vocabMarks_.cend(); ++it) {
            const auto next = marks.constFind(it.key());
            if (next == marks.cend() || next.value() != it.value()) dirtyRows.insert(it.key());
        }
        for (auto it = marks.cbegin(); it != marks.cend(); ++it) {
            if (!vocabMarks_.contains(it.key())) dirtyRows.insert(it.key());
        }
        if (dirtyRows.isEmpty()) return;

        vocabMarks_ = marks;
        for (int row : dirtyRows) htmlCache_.remove(row);
        for (int row : dirtyRows) {
            if (row < 0 || row >= int(blocks_.size())) continue;
            const QModelIndex idx = index(row);
            emit dataChanged(idx, idx, {RichHtmlRole, HasHighlightRole});
        }
    }

    void setSearchHit(int row, int start, int length) {
        const int prev = searchHitBlock_;
        searchHitBlock_ = (row >= 0 && row < int(blocks_.size()) && length > 0) ? row : -1;
        searchHitStart_ = start;
        searchHitLength_ = length;

        if (prev >= 0 && prev < int(blocks_.size()) && prev != searchHitBlock_) {
            htmlCache_.remove(prev);
            const QModelIndex idx = index(prev);
            emit dataChanged(idx, idx, {RichHtmlRole, HasHighlightRole});
        }
        if (searchHitBlock_ >= 0) {
            htmlCache_.remove(searchHitBlock_);
            const QModelIndex idx = index(searchHitBlock_);
            emit dataChanged(idx, idx, {RichHtmlRole, HasHighlightRole});
        }
    }

private:
    struct MdToken {
        int start = 0;       // delimiter start
        int innerStart = 0;  // content start
        int innerEnd = 0;    // content end
        int end = 0;         // delimiter end
        QString tag;         // "code", "b", "i"
    };

    static QString escapeHtml(const QString &s) {
        QString out;
        out.reserve(s.size() + 16);
        for (QChar ch : s) {
            switch (ch.unicode()) {
            case '&': out += QStringLiteral("&amp;"); break;
            case '<': out += QStringLiteral("&lt;"); break;
            case '>': out += QStringLiteral("&gt;"); break;
            case '"': out += QStringLiteral("&quot;"); break;
            case '\n': out += QStringLiteral("<br/>"); break;
            default: out += ch; break;
            }
        }
        return out;
    }

    static bool isGrayCssColor(const QString &color) {
        static const QRegularExpression re(QStringLiteral("^rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)"));
        const auto m = re.match(color);
        if (!m.hasMatch()) return false;
        const int r = m.captured(1).toInt();
        const int g = m.captured(2).toInt();
        const int b = m.captured(3).toInt();
        return (std::max({r, g, b}) - std::min({r, g, b})) < 16;
    }

    static QString rgbaTint(const QString &hex, double alpha) {
        QColor c(hex);
        if (!c.isValid()) c = QColor(QStringLiteral("#2563eb"));
        return QStringLiteral("rgba(%1,%2,%3,%4)")
            .arg(c.red())
            .arg(c.green())
            .arg(c.blue())
            .arg(alpha, 0, 'f', 2);
    }

    static void parseMarkdownLine(const QString &text, int &headingPrefixLen, QVector<MdToken> &tokens) {
        static const QRegularExpression headingRe(QStringLiteral("^(#{1,6})[ \\t]+(?=\\S)"));
        static const QRegularExpression inlineRe(
            QStringLiteral("(`)([^`]+)\\1|(\\*\\*|__)(?=\\S)(.+?)(?<=\\S)\\3|(\\*)(?=\\S)([^*]+?)(?<=\\S)\\5"));
        headingPrefixLen = 0;
        const auto hm = headingRe.match(text);
        if (hm.hasMatch()) headingPrefixLen = int(hm.capturedLength(0));

        auto it = inlineRe.globalMatch(text, headingPrefixLen);
        while (it.hasNext()) {
            const auto m = it.next();
            MdToken tok;
            tok.start = int(m.capturedStart(0));
            tok.end = int(m.capturedEnd(0));
            if (!m.captured(1).isEmpty()) {
                tok.tag = QStringLiteral("code");
                tok.innerStart = tok.start + 1;
                tok.innerEnd = tok.end - 1;
            } else if (!m.captured(3).isEmpty()) {
                tok.tag = QStringLiteral("b");
                tok.innerStart = tok.start + int(m.capturedLength(3));
                tok.innerEnd = tok.end - int(m.capturedLength(3));
            } else {
                tok.tag = QStringLiteral("i");
                tok.innerStart = tok.start + 1;
                tok.innerEnd = tok.end - 1;
            }
            tokens.append(tok);
        }
    }

    // Only hidden delimiters change the offset between display and source.
    // Adjacent delimiters share a display position, so the last total wins.
    struct HiddenRun {
        int displayStart;
        int hiddenTotal;
    };

    template<class Buffer>
    static void cacheRow(QCache<int, Buffer> &cache, int row, const Buffer &value) {
        // Estimate node and allocation overhead even for empty display maps.
        constexpr qsizetype overhead = 128;
        constexpr qsizetype unit = sizeof(typename Buffer::value_type);
        const auto count = std::max(value.size(), value.capacity());
        if (count > (cache.maxCost() - overhead) / unit) return;
        cache.insert(row, new Buffer(value), overhead + count * unit);
    }

    QVector<HiddenRun> markdownDisplayMap(int row) const {
        if (const auto *cached = mdDisplayMapCache_.object(row)) return *cached;

        const QString &text = blocks_.at(row).text;
        int prefixLen = 0;
        QVector<MdToken> tokens;
        parseMarkdownLine(text, prefixLen, tokens);

        QVector<HiddenRun> map;
        map.reserve(tokens.size() * 2 + (prefixLen > 0));
        int hidden = 0;
        auto hide = [&](int start, int end) {
            const int displayStart = start - hidden;
            hidden += end - start;
            map.append(HiddenRun{displayStart, hidden});
        };
        if (prefixLen > 0) hide(0, prefixLen);
        for (const auto &tok : std::as_const(tokens)) {
            hide(tok.start, tok.innerStart);
            hide(tok.innerEnd, tok.end);
        }

        cacheRow(mdDisplayMapCache_, row, map);
        return map;
    }

    QString cachedRichHtml(int row) const {
        if (const auto *cached = htmlCache_.object(row)) return *cached;
        QString html = renderBlockHtml(row);
        cacheRow(htmlCache_, row, html);
        return html;
    }

    QString renderBlockHtml(int row) const {
        const BlockItem &item = blocks_.at(row);
        if (item.isBlank || item.text.isEmpty()) {
            return QStringLiteral("&nbsp;");
        }

        const QString &text = item.text;
        const int len = int(text.size());
        const auto ulList = underlines_.value(row);
        const auto noteList = noteMarks_.value(row);
        const auto vocabList = vocabMarks_.value(row);
        const bool hasSearch = (searchHitBlock_ == row && searchHitLength_ > 0);
        const int hitStart = hasSearch ? std::clamp(searchHitStart_, 0, len) : 0;
        const int hitEnd = hasSearch ? std::clamp(searchHitStart_ + searchHitLength_, 0, len) : 0;

        int mdPrefix = 0;
        QVector<MdToken> mdTokens;
        if (isMarkdown_ && !isEpub_) parseMarkdownLine(text, mdPrefix, mdTokens);

        // Plain paragraphs have no formatting boundaries to collect or sort.
        if (!hasSearch && ulList.isEmpty() && noteList.isEmpty() && vocabList.isEmpty() &&
            (!isEpub_ || item.spans.isEmpty()) && mdTokens.isEmpty()) {
            return paragraph(item.headingLevel, escapeHtml(text.mid(mdPrefix)));
        }

        QVector<int> pts;
        pts.reserve(16 + mdTokens.size() * 4 + item.spans.size() * 2 + ulList.size() * 2 + noteList.size() * 2 + vocabList.size() * 2);
        pts.append(0);
        pts.append(len);
        if (mdPrefix > 0) pts.append(mdPrefix);
        for (const auto &tok : mdTokens) {
            pts.append(tok.start);
            pts.append(tok.innerStart);
            pts.append(tok.innerEnd);
            pts.append(tok.end);
        }

        // Large EPUB paragraphs can contain thousands of independent spans.
        // Sweep by start position, keeping active spans in source order so
        // nested tags and competing style overrides retain their precedence.
        const bool sweep = isEpub_ && item.spans.size() > 8;
        QVector<const EpubSpan *> pending, active;
        int nextSpan = 0;
        if (isEpub_) {
            if (sweep) pending.reserve(item.spans.size());
            for (const auto &sp : item.spans) {
                const int s = std::clamp(sp.start - item.offset, 0, len);
                const int e = std::clamp(sp.end - item.offset, 0, len);
                if (s < e) {
                    pts.append(s);
                    pts.append(e);
                    if (sweep) pending.append(&sp);
                }
            }
        }

        if (sweep) {
            std::sort(pending.begin(), pending.end(), [](auto a, auto b) {
                return a->start < b->start;
            });
        }

        // Runs are visited in order, including gaps left by Markdown delimiters.
        // The farthest end among marks already started covers all nested marks.
        struct MarkCursor {
            QVector<TextRange> ranges;
            qsizetype next = 0;
            int farthest = 0;

            bool covers(int start, int end) {
                while (next < ranges.size() && ranges.at(next).start <= start) {
                    farthest = std::max(farthest, ranges.at(next).end);
                    ++next;
                }
                return farthest >= end;
            }
        };
        auto prepareMarks = [&](const QVector<TextRange> &ranges) {
            MarkCursor cursor{ranges};
            bool sorted = true;
            int last = 0;
            for (const auto &r : ranges) {
                if (r.start < last) sorted = false;
                last = r.start;
                const int s = std::clamp(r.start, 0, len);
                const int e = std::clamp(r.end, 0, len);
                if (s < e) { pts.append(s); pts.append(e); }
            }
            if (!sorted)
                std::sort(cursor.ranges.begin(), cursor.ranges.end(),
                          [](const TextRange &a, const TextRange &b) { return a.start < b.start; });
            return cursor;
        };
        auto underlines = prepareMarks(ulList);
        auto notes = prepareMarks(noteList);
        for (const auto &v : vocabList) {
            const int s = std::clamp(v.start, 0, len);
            const int e = std::clamp(v.end, 0, len);
            if (s < e) { pts.append(s); pts.append(e); }
        }
        if (hasSearch && hitStart < hitEnd) {
            pts.append(hitStart);
            pts.append(hitEnd);
        }

        std::sort(pts.begin(), pts.end());
        pts.erase(std::unique(pts.begin(), pts.end()), pts.end());

        const QString markBg = theme_.isDark ? QStringLiteral("#6b5314") : QStringLiteral("#fde68a");
        const QString markFg = theme_.isDark ? QStringLiteral("#e4e0d6") : QStringLiteral("#26251f");
        const QString ulTint = ulList.isEmpty() ? QString{} : rgbaTint(underlineColor_, theme_.isDark ? 0.24 : 0.14);
        const QString noteTint = noteList.isEmpty() ? QString{} : rgbaTint(theme_.accent.name(), theme_.isDark ? 0.24 : 0.14);
        const QString vocabBaseColor = theme_.isDark ? QStringLiteral("#2dd4bf") : QStringLiteral("#0f766e");
        const QString vocabTint = vocabList.isEmpty() ? QString{} : rgbaTint(vocabBaseColor, theme_.isDark ? 0.22 : 0.13);

        QString out;
        out.reserve(len * 2 + 64);

        int mdIndex = 0;
        for (int i = 0; i + 1 < int(pts.size()); ++i) {
            const int s = pts.at(i);
            const int e = pts.at(i + 1);
            if (s >= e || s < mdPrefix) continue;

            // Tokens never overlap and pts includes every delimiter boundary.
            // A mark may split the same token into several consecutive runs.
            while (mdIndex < mdTokens.size() && mdTokens.at(mdIndex).end <= s) ++mdIndex;
            const MdToken *token = nullptr;
            if (mdIndex < mdTokens.size() && mdTokens.at(mdIndex).start <= s) {
                token = &mdTokens.at(mdIndex);
                if (s < token->innerStart || e > token->innerEnd) continue;
            }

            const bool inUl = underlines.covers(s, e);
            const bool inNote = notes.covers(s, e);
            const bool inSearch = (hasSearch && hitStart <= s && hitEnd >= e);

            QStringList openTags;
            QStringList closeTags;

            // EPUB spans
            if (isEpub_) {
                QString spanColor;
                double spanScale = 0.0;
                if (sweep) {
                    active.erase(std::remove_if(active.begin(), active.end(), [&](auto sp) {
                        return sp->end - item.offset <= s;
                    }), active.end());
                    while (nextSpan < pending.size() && pending.at(nextSpan)->start - item.offset <= s) {
                        const auto *sp = pending.at(nextSpan++);
                        active.insert(std::lower_bound(active.begin(), active.end(), sp), sp);
                    }
                }
                const auto count = sweep ? active.size() : item.spans.size();
                for (qsizetype j = 0; j < count; ++j) {
                    const auto &sp = sweep ? *active.at(j) : item.spans.at(j);
                    const int spS = sp.start - item.offset;
                    const int spE = sp.end - item.offset;
                    if (spS > s || spE < e) continue;
                    if (sp.tag.size() == 2 && sp.tag.at(0) == QLatin1Char('h') && sp.tag.at(1).isDigit()) continue;
                    if (!sp.color.isEmpty() || sp.scale > 0.0) {
                        if (!sp.color.isEmpty()) spanColor = sp.color;
                        if (sp.scale > 0.0) spanScale = sp.scale;
                        continue;
                    }
                    if (sp.tag == QStringLiteral("a") && sp.target.chapter >= 0) {
                        const QString href = QStringLiteral("epub://ch/%1/%2")
                            .arg(sp.target.chapter)
                            .arg(QString::fromLatin1(QUrl::toPercentEncoding(sp.target.anchor)));
                        openTags << QStringLiteral("<a href=\"%1\" style=\"color:%2;text-decoration:underline;\">")
                                        .arg(href, theme_.accentInk.name());
                        closeTags.prepend(QStringLiteral("</a>"));
                    } else if (sp.tag == QStringLiteral("strong") || sp.tag == QStringLiteral("b")) {
                        openTags << QStringLiteral("<b>");
                        closeTags.prepend(QStringLiteral("</b>"));
                    } else if (sp.tag == QStringLiteral("em") || sp.tag == QStringLiteral("i")) {
                        openTags << QStringLiteral("<i>");
                        closeTags.prepend(QStringLiteral("</i>"));
                    } else if (sp.tag == QStringLiteral("u")) {
                        openTags << QStringLiteral("<u>");
                        closeTags.prepend(QStringLiteral("</u>"));
                    } else if (sp.tag == QStringLiteral("s") || sp.tag == QStringLiteral("del")) {
                        openTags << QStringLiteral("<s>");
                        closeTags.prepend(QStringLiteral("</s>"));
                    } else if (sp.tag == QStringLiteral("sup")) {
                        openTags << QStringLiteral("<sup>");
                        closeTags.prepend(QStringLiteral("</sup>"));
                    } else if (sp.tag == QStringLiteral("sub")) {
                        openTags << QStringLiteral("<sub>");
                        closeTags.prepend(QStringLiteral("</sub>"));
                    } else if (sp.tag == QStringLiteral("code")) {
                        openTags << QStringLiteral("<code style=\"background-color:%1;\">").arg(theme_.surface2.name());
                        closeTags.prepend(QStringLiteral("</code>"));
                    }
                }
                if ((!spanColor.isEmpty() && !isGrayCssColor(spanColor)) || (spanScale > 0.0 && std::abs(spanScale - 1.0) > 0.04)) {
                    QString css;
                    if (!spanColor.isEmpty() && !isGrayCssColor(spanColor)) {
                        css += QStringLiteral("color:%1;").arg(spanColor);
                    }
                    if (spanScale > 0.0 && std::abs(spanScale - 1.0) > 0.04) {
                        const int pct = std::clamp(int(std::lround(spanScale * 100.0)), 65, 220);
                        css += QStringLiteral("font-size:%1%;").arg(pct);
                    }
                    if (!css.isEmpty()) {
                        openTags << QStringLiteral("<span style=\"%1\">").arg(css);
                        closeTags.prepend(QStringLiteral("</span>"));
                    }
                }
            }

            if (token) {
                if (token->tag == QStringLiteral("code")) {
                    openTags << QStringLiteral("<code style=\"background-color:%1;\">").arg(theme_.surface2.name());
                    closeTags.prepend(QStringLiteral("</code>"));
                } else if (token->tag == QStringLiteral("b")) {
                    openTags << QStringLiteral("<b>");
                    closeTags.prepend(QStringLiteral("</b>"));
                } else if (token->tag == QStringLiteral("i")) {
                    openTags << QStringLiteral("<i>");
                    closeTags.prepend(QStringLiteral("</i>"));
                }
            }

            // Note mark
            if (inNote) {
                openTags << QStringLiteral("<span style=\"text-decoration:underline;background-color:%1;\">").arg(noteTint);
                closeTags.prepend(QStringLiteral("</span>"));
            }

            // Underline mark
            if (inUl) {
                openTags << QStringLiteral("<span style=\"text-decoration:underline;background-color:%1;\">").arg(ulTint);
                closeTags.prepend(QStringLiteral("</span>"));
            }

            // Vocabulary gloss mark (clickable/hoverable)
            QString vocabId;
            for (const auto &v : vocabList) {
                if (v.start <= s && v.end >= e) {
                    vocabId = v.id;
                    break;
                }
            }
            if (!vocabId.isEmpty()) {
                const QString href = QStringLiteral("vocab://") + QString::fromLatin1(QUrl::toPercentEncoding(vocabId));
                openTags << QStringLiteral("<a href=\"%1\" style=\"text-decoration:underline;color:%2;background-color:%3;\">")
                                .arg(href, vocabBaseColor, vocabTint);
                closeTags.prepend(QStringLiteral("</a>"));
            }

            // Search highlight
            if (inSearch) {
                openTags << QStringLiteral("<span style=\"background-color:%1;color:%2;\">").arg(markBg, markFg);
                closeTags.prepend(QStringLiteral("</span>"));
            }

            for (const QString &t : openTags) out += t;
            out += escapeHtml(text.mid(s, e - s));
            for (const QString &t : closeTags) out += t;
        }

        return paragraph(item.headingLevel, out);
    }

    QString epubHeadingColor(int headingLevel) const {
        if (!isEpub_ || headingLevel <= 0) return {};
        if (theme_.isDark) {
            switch (headingLevel) {
            case 1: return QStringLiteral("#8fd1ab");
            case 2: return QStringLiteral("#8ab4f8");
            case 3: return QStringLiteral("#f0a878");
            case 4: return QStringLiteral("#c4b5fd");
            case 5: return QStringLiteral("#5eead4");
            default: return QStringLiteral("#b8b2a6");
            }
        }
        switch (headingLevel) {
        case 1: return QStringLiteral("#1b4332");
        case 2: return QStringLiteral("#1d4e89");
        case 3: return QStringLiteral("#7c2d12");
        case 4: return QStringLiteral("#5b21b6");
        case 5: return QStringLiteral("#0f766e");
        default: return QStringLiteral("#57534e");
        }
    }

    QString paragraph(int headingLevel, const QString &out) const {
        const int lhPct = (headingLevel > 0) ? 145 : int(std::lround(lineHeight_ * 100.0));
        const QString headingColor = epubHeadingColor(headingLevel);
        const QString colorCss = headingColor.isEmpty()
            ? QString{}
            : QStringLiteral("color:%1;").arg(headingColor);
        return QStringLiteral("<p style=\"line-height:%1%;margin:0;white-space:pre-wrap;%2\">%3</p>")
            .arg(lhPct)
            .arg(colorCss)
            .arg(out.isEmpty() ? QStringLiteral("&nbsp;") : out);
    }

    QVector<BlockItem> blocks_;
    bool isEpub_ = false;
    bool isMarkdown_ = false;
    ThemePalette theme_;
    QString underlineColor_ = QStringLiteral("#2563eb");
    double lineHeight_ = 1.85;
    QHash<int, QVector<TextRange>> underlines_;
    QHash<int, QVector<TextRange>> noteMarks_;
    QHash<int, QVector<VocabRange>> vocabMarks_;
    int searchHitBlock_ = -1;
    int searchHitStart_ = 0;
    int searchHitLength_ = 0;
    mutable QCache<int, QString> htmlCache_{8 * 1024 * 1024};
    mutable QCache<int, QVector<HiddenRun>> mdDisplayMapCache_{2 * 1024 * 1024};
};

} // namespace readtrail
