#pragma once

#include <QColor>
#include <QCryptographicHash>
#include <QDir>
#include <QFile>
#include <QHash>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QLineF>
#include <QPainter>
#include <QPainterPath>
#include <QSaveFile>
#include <QSet>
#include <QStandardPaths>
#include <cmath>
#include <utility>

enum class InkBrush { Pen, Highlighter };
enum class EraserMode { Stroke, Partial };

struct InkStyle {
    InkBrush brush = InkBrush::Pen;
    QColor color{32, 103, 224};
    qreal baseWidth = 1.8;
    qreal alpha = 1.0;

    static InkStyle defaultPen() {
        return {InkBrush::Pen, QColor(32, 103, 224), 1.8, 1.0};
    }
    static InkStyle defaultHighlighter() {
        return {InkBrush::Highlighter, QColor(245, 216, 66), 16.0, 0.36};
    }
};

// Coordinates and widths are in upright PDF points, independent of view scale.
class PdfInk {
    struct Sample { QPointF pos; qreal width; };
    struct Stroke {
        InkBrush brush = InkBrush::Pen;
        QColor color{32, 103, 224};
        qreal alpha = 1.0;
        QList<Sample> samples;
        // Empty while drawing. Finalized strokes share their bounds across undo snapshots.
        QRectF bounds;

        void finalizeBounds() {
            if (samples.isEmpty()) return;
            qreal left = samples.first().pos.x(), right = left;
            qreal top = samples.first().pos.y(), bottom = top;
            qreal radius = 0;
            for (const auto &sample : std::as_const(samples)) {
                left = qMin(left, sample.pos.x());
                right = qMax(right, sample.pos.x());
                top = qMin(top, sample.pos.y());
                bottom = qMax(bottom, sample.pos.y());
                radius = qMax(radius, sample.width * 0.5);
            }
            bounds = QRectF(QPointF(left - radius, top - radius), QPointF(right + radius, bottom + radius));
        }
    };
    using Page = QList<Stroke>;
    struct Edit { int page; Page before; };

public:
    void open(QString bookId) {
        *this = PdfInk{};
        const auto base = QStandardPaths::writableLocation(QStandardPaths::AppDataLocation);
        if (base.isEmpty() || bookId.isEmpty()) return;
        directory_ = base + "/pdf-ink/" +
            QString::fromLatin1(QCryptographicHash::hash(bookId.toUtf8(), QCryptographicHash::Sha256).toHex());
    }

    void begin(int page, QPointF point, qreal pressure, const InkStyle &style, bool straight = false) {
        if (active_ >= 0 || page < 0) return;
        before_ = load(page);
        active_ = page;
        erase_ = false;
        dirty_ = true;
        straightened_ = straight;
        style_ = style;
        origin_ = point;
        last_ = point;
        Stroke stroke;
        stroke.brush = style.brush;
        stroke.color = style.color.isValid() ? style.color : QColor(32, 103, 224);
        stroke.alpha = qBound(0.05, style.alpha, 1.0);
        pages_[page].append(std::move(stroke));
        move(point, pressure, straight);
    }

    void beginErase(int page, QPointF point, qreal radius, EraserMode mode = EraserMode::Stroke) {
        if (active_ >= 0 || page < 0) return;
        before_ = load(page);
        active_ = page;
        erase_ = true;
        dirty_ = false;
        eraserMode_ = mode;
        radius_ = qMax<qreal>(0.5, radius);
        origin_ = point;
        last_ = point;
        move(point, 0.5, false);
    }

    // Legacy overload preserved for compatibility.
    void begin(int page, QPointF point, qreal pressure, bool erase, qreal radius) {
        if (erase) beginErase(page, point, radius, EraserMode::Stroke);
        else begin(page, point, pressure, InkStyle::defaultPen(), false);
    }

    void move(QPointF point, qreal pressure, bool straight = false) {
        if (active_ < 0) return;
        auto &page = pages_[active_];
        if (erase_) {
            const QLineF sweep(last_, point);
            if (eraserMode_ == EraserMode::Stroke) {
                const auto beforeCount = page.size();
                page.removeIf([&](const Stroke &stroke) {
                    return strokeHitBySweep(stroke, sweep);
                });
                if (page.size() != beforeCount) dirty_ = true;
            } else {
                Page next;
                next.reserve(page.size());
                for (const auto &stroke : page) {
                    if (!strokeHitBySweep(stroke, sweep)) {
                        next.append(stroke);
                        continue;
                    }
                    dirty_ = true;
                    splitStrokeBySweep(stroke, sweep, next);
                }
                page = std::move(next);
            }
        } else {
            auto &stroke = page.last();
            const qreal w = sampleWidth(style_, pressure);
            if (straight) {
                straightened_ = true;
                const QPointF snapped = snapStraightEnd(origin_, point);
                const qreal lineW = stroke.samples.isEmpty() ? w : (stroke.samples.first().width + w) * 0.5;
                stroke.samples.clear();
                stroke.samples.append({origin_, lineW});
                if (snapped != origin_) stroke.samples.append({snapped, lineW});
                last_ = point;
                return;
            }
            if (!stroke.samples.isEmpty() && point == last_) return;
            stroke.samples.append({point, w});
        }
        last_ = point;
    }

    // Appending a sample also changes the previous quadratic segment.
    QRectF activeTailBounds() const {
        if (active_ < 0 || erase_) return {};
        const auto &pts = pages_.constFind(active_).value().last().samples;
        const qreal radius = sampleWidth(style_, 1.0) * 0.5;
        QRectF bounds;
        for (auto i = qMax<qsizetype>(0, pts.size() - 3); i < pts.size(); ++i)
            bounds |= QRectF(pts[i].pos, QSizeF(0, 0)).adjusted(-radius, -radius, radius, radius);
        return bounds;
    }

    bool tryStraightenActive() {
        if (active_ < 0 || erase_ || straightened_) return false;
        auto &page = pages_[active_];
        if (page.isEmpty()) return false;
        auto &stroke = page.last();
        if (stroke.samples.size() < 3) return false;

        const QPointF start = stroke.samples.first().pos;
        const QPointF end = stroke.samples.last().pos;
        const qreal chord = QLineF(start, end).length();
        if (chord < 18.0) return false;

        qreal arc = 0.0;
        qreal maxDev = 0.0;
        qreal widthSum = 0.0;
        const QLineF chordLine(start, end);
        for (qsizetype i = 0; i < stroke.samples.size(); ++i) {
            const auto &s = stroke.samples[i];
            widthSum += s.width;
            if (i > 0) arc += QLineF(stroke.samples[i - 1].pos, s.pos).length();
            maxDev = qMax(maxDev, pointToSegmentDist(chordLine, s.pos));
        }
        if (arc > chord * 1.18) return false;
        if (maxDev > qMax<qreal>(4.0, chord * 0.09)) return false;

        const QPointF snapped = snapStraightEnd(start, end, 5.0);
        const qreal avgWidth = widthSum / stroke.samples.size();
        stroke.samples.clear();
        stroke.samples.append({start, avgWidth});
        stroke.samples.append({snapped, avgWidth});
        straightened_ = true;
        return true;
    }

    bool end() {
        if (active_ < 0) return true;
        const int page = active_;
        active_ = -1;
        if (invalid_.contains(page)) {
            pages_[page] = before_;
            return false;
        }
        if (erase_ && !dirty_) return true;
        if (!erase_) pages_[page].last().finalizeBounds();
        if (!save(page, pages_[page])) {
            pages_[page] = before_;
            return false;
        }
        pushUndo(page, before_);
        redo_.clear();
        return true;
    }

    bool pageReadable(int page) const {
        load(page);
        return !invalid_.contains(page);
    }

    bool hasInk(int page) const {
        if (page < 0) return false;
        return !load(page).isEmpty();
    }

    bool clearPage(int page) {
        if (active_ >= 0 || page < 0) return false;
        const Page before = load(page);
        if (invalid_.contains(page)) return false;
        if (before.isEmpty()) return true;
        Page empty;
        if (!save(page, empty)) return false;
        pages_[page] = std::move(empty);
        pushUndo(page, before);
        redo_.clear();
        return true;
    }

    bool canUndo() const { return active_ < 0 && !history_.isEmpty(); }
    bool canRedo() const { return active_ < 0 && !redo_.isEmpty(); }

    bool undo() {
        if (!canUndo()) return true;
        const auto edit = history_.constLast();
        const Page current = load(edit.page);
        if (!save(edit.page, edit.before)) return false;
        pages_[edit.page] = edit.before;
        history_.removeLast();
        pushRedo(edit.page, current);
        return true;
    }

    bool redo() {
        if (!canRedo()) return true;
        const auto edit = redo_.constLast();
        const Page current = load(edit.page);
        if (!save(edit.page, edit.before)) return false;
        pages_[edit.page] = edit.before;
        redo_.removeLast();
        pushUndo(edit.page, current);
        return true;
    }

    // dirty is a culling hint in PDF coordinates. The caller clips and allows for antialiasing.
    void paint(QPainter &p, int page, QRectF dirty = {}) const {
        const auto &strokes = load(page);
        if (strokes.isEmpty()) return;
        p.save();
        p.setRenderHint(QPainter::Antialiasing);
        for (const auto &stroke : strokes) {
            if (stroke.samples.isEmpty()) continue;
            if (!dirty.isEmpty() && !stroke.bounds.isEmpty() && !dirty.intersects(stroke.bounds)) continue;
            if (stroke.brush == InkBrush::Highlighter) paintHighlighter(p, stroke);
            else paintPen(p, stroke, dirty);
        }
        p.restore();
    }

private:
    static qreal sampleWidth(const InkStyle &style, qreal pressure) {
        if (style.brush == InkBrush::Highlighter) return qBound<qreal>(2.0, style.baseWidth, 80.0);
        const qreal base = qBound<qreal>(0.4, style.baseWidth, 24.0);
        return base * (0.35 + 1.15 * qBound<qreal>(0.0, pressure, 1.0));
    }

    static QPointF snapStraightEnd(QPointF start, QPointF end, qreal snapDeg = 6.0) {
        const QPointF d = end - start;
        const qreal len = std::hypot(d.x(), d.y());
        if (len < 1e-3) return end;
        const qreal angle = std::atan2(d.y(), d.x()) * 180.0 / M_PI;
        const qreal targets[] = {0.0, 45.0, 90.0, 135.0, 180.0, -45.0, -90.0, -135.0, -180.0};
        for (qreal t : targets) {
            if (std::abs(angle - t) <= snapDeg) {
                const qreal rad = t * M_PI / 180.0;
                return start + QPointF(std::cos(rad) * len, std::sin(rad) * len);
            }
        }
        return end;
    }

    static qreal pointToSegmentDist(const QLineF &line, QPointF point) {
        const auto d = line.p2() - line.p1();
        const auto v = point - line.p1();
        const qreal len2 = QPointF::dotProduct(d, d);
        const auto delta = len2 > 1e-9 ? v - d * qBound<qreal>(0.0, QPointF::dotProduct(v, d) / len2, 1.0) : v;
        return std::hypot(delta.x(), delta.y());
    }

    static bool near(const QLineF &line, QPointF point, qreal radius) {
        const auto d = line.p2() - line.p1();
        const auto v = point - line.p1();
        const qreal len2 = QPointF::dotProduct(d, d);
        const auto delta = len2 > 1e-9 ? v - d * qBound<qreal>(0.0, QPointF::dotProduct(v, d) / len2, 1.0) : v;
        return QPointF::dotProduct(delta, delta) <= radius * radius;
    }

    bool strokeHitBySweep(const Stroke &stroke, const QLineF &sweep) const {
        if (stroke.samples.isEmpty()) return false;
        QPointF prev = stroke.samples.first().pos;
        for (const auto &s : stroke.samples) {
            const QLineF segment(prev, s.pos);
            const qreal r = radius_ + s.width * 0.5;
            if (segment.intersects(sweep) == QLineF::BoundedIntersection ||
                near(segment, sweep.p1(), r) || near(segment, sweep.p2(), r) ||
                near(sweep, prev, r) || near(sweep, s.pos, r)) return true;
            prev = s.pos;
        }
        return false;
    }

    void splitStrokeBySweep(const Stroke &stroke, const QLineF &sweep, Page &out) const {
        if (stroke.samples.isEmpty()) return;
        const bool hadMultiple = stroke.samples.size() > 1;

        // Resample long segments so straight lines can be cleanly cut in the middle.
        QList<Sample> dense;
        dense.reserve(stroke.samples.size() * 2);
        const qreal step = qMax<qreal>(1.0, radius_ * 0.45);
        dense.append(stroke.samples.first());
        for (qsizetype i = 1; i < stroke.samples.size(); ++i) {
            const Sample &a = stroke.samples[i - 1];
            const Sample &b = stroke.samples[i];
            const qreal dist = QLineF(a.pos, b.pos).length();
            if (dist > step) {
                const int n = qMin(256, static_cast<int>(std::ceil(dist / step)));
                for (int k = 1; k < n; ++k) {
                    const qreal t = static_cast<qreal>(k) / n;
                    dense.append({a.pos + (b.pos - a.pos) * t, a.width + (b.width - a.width) * t});
                }
            }
            dense.append(b);
        }

        auto flush = [&](QList<Sample> &piece) {
            if (piece.isEmpty()) return;
            if (hadMultiple && piece.size() < 2) {
                piece.clear();
                return;
            }
            Stroke s;
            s.brush = stroke.brush;
            s.color = stroke.color;
            s.alpha = stroke.alpha;
            s.samples = std::move(piece);
            s.finalizeBounds();
            out.append(std::move(s));
            piece.clear();
        };

        QList<Sample> piece;
        for (const auto &s : dense) {
            const qreal r = radius_ + s.width * 0.5;
            if (near(sweep, s.pos, r)) flush(piece);
            else piece.append(s);
        }
        flush(piece);
    }

    static void paintHighlighter(QPainter &p, const Stroke &stroke) {
        QColor c = stroke.color;
        c.setAlphaF(stroke.alpha);
        const qreal w = stroke.samples.first().width;
        QPen pen(c, w, Qt::SolidLine, Qt::FlatCap, Qt::RoundJoin);

        const auto &pts = stroke.samples;
        if (pts.size() == 1) {
            p.setPen(Qt::NoPen);
            p.setBrush(c);
            const qreal half = w * 0.5;
            p.drawRect(QRectF(pts[0].pos.x() - half, pts[0].pos.y() - half, w, w));
            return;
        }
        QPainterPath path(pts[0].pos);
        if (pts.size() == 2) {
            path.lineTo(pts[1].pos);
        } else {
            for (qsizetype i = 1; i + 1 < pts.size(); ++i) {
                const QPointF mid = (pts[i].pos + pts[i + 1].pos) * 0.5;
                path.quadTo(pts[i].pos, mid);
            }
            path.lineTo(pts.last().pos);
        }
        p.strokePath(path, pen);
    }

    static void paintPen(QPainter &p, const Stroke &stroke, const QRectF &dirty) {
        QColor c = stroke.color;
        c.setAlphaF(stroke.alpha);
        QPen pen(c, 1.0, Qt::SolidLine, Qt::RoundCap, Qt::RoundJoin);
        const auto &pts = stroke.samples;
        if (pts.size() == 1) {
            pen.setWidthF(pts[0].width);
            p.setPen(pen);
            p.drawPoint(pts[0].pos);
            return;
        }
        if (pts.size() == 2) {
            pen.setWidthF((pts[0].width + pts[1].width) * 0.5);
            p.setPen(pen);
            p.drawLine(pts[0].pos, pts[1].pos);
            return;
        }

        // Midpoint quadratic Bezier smoothing with per-segment pressure width.
        QPointF prevMid = pts[0].pos;
        qreal prevW = pts[0].width;
        for (qsizetype i = 1; i < pts.size(); ++i) {
            const bool last = (i + 1 == pts.size());
            const QPointF ctrl = pts[i].pos;
            const QPointF nextMid = last ? pts[i].pos : (pts[i].pos + pts[i + 1].pos) * 0.5;
            const qreal nextW = last ? pts[i].width : (pts[i].width + pts[i + 1].width) * 0.5;

            // A quadratic stays inside the triangle of its endpoints and control point.
            if (!dirty.isEmpty()) {
                const qreal r = qMax(prevW, nextW) * 0.5;
                if (qMax(qMax(prevMid.x(), nextMid.x()), ctrl.x()) + r < dirty.left() ||
                    qMin(qMin(prevMid.x(), nextMid.x()), ctrl.x()) - r > dirty.right() ||
                    qMax(qMax(prevMid.y(), nextMid.y()), ctrl.y()) + r < dirty.top() ||
                    qMin(qMin(prevMid.y(), nextMid.y()), ctrl.y()) - r > dirty.bottom()) {
                    prevMid = nextMid;
                    prevW = nextW;
                    continue;
                }
            }

            constexpr int kSteps = 4;
            QPointF a = prevMid;
            qreal wa = prevW;
            for (int step = 1; step <= kSteps; ++step) {
                const qreal t = static_cast<qreal>(step) / kSteps;
                const qreal u = 1.0 - t;
                const QPointF b = u * u * prevMid + 2.0 * u * t * ctrl + t * t * nextMid;
                const qreal wb = prevW + (nextW - prevW) * t;
                pen.setWidthF((wa + wb) * 0.5);
                p.setPen(pen);
                if (a == b) p.drawPoint(b);
                else p.drawLine(a, b);
                a = b;
                wa = wb;
            }
            prevMid = nextMid;
            prevW = nextW;
        }
    }

    void pushUndo(int page, const Page &before) {
        if (history_.size() >= 64) history_.removeFirst();
        history_.append({page, before});
    }

    void pushRedo(int page, const Page &before) {
        if (redo_.size() >= 64) redo_.removeFirst();
        redo_.append({page, before});
    }

    QString path(int page) const { return directory_ + "/" + QString::number(page) + ".json"; }

    static bool parseSamples(const QJsonArray &samples, QList<Sample> &out) {
        if (samples.isEmpty() || samples.size() % 3) return false;
        out.reserve(samples.size() / 3);
        for (qsizetype i = 0; i < samples.size(); i += 3) {
            if (!samples[i].isDouble() || !samples[i + 1].isDouble()) return false;
            const auto w = samples[i + 2].toDouble();
            if (w <= 0 || w > 200) return false;
            out.append({{samples[i].toDouble(), samples[i + 1].toDouble()}, w});
        }
        return true;
    }

    const Page &load(int page) const {
        auto it = pages_.constFind(page);
        if (it != pages_.cend()) return it.value();
        auto &strokes = pages_[page];
        QFile file(path(page));
        if (directory_.isEmpty() || !file.exists()) return strokes;
        // Protect unreadable or malformed pages against accidental replacement.
        invalid_.insert(page);
        if (!file.open(QIODevice::ReadOnly)) return strokes;
        const auto doc = QJsonDocument::fromJson(file.readAll());
        Page parsed;
        if (doc.isArray()) {
            // Version 1 legacy format: array of [x, y, width, ...] arrays.
            for (const auto value : doc.array()) {
                if (!value.isArray()) return strokes;
                Stroke stroke;
                if (!parseSamples(value.toArray(), stroke.samples)) return strokes;
                parsed.append(std::move(stroke));
            }
        } else if (doc.isObject()) {
            const auto obj = doc.object();
            if (obj.value("version").toInt() != 2 || !obj.value("strokes").isArray()) return strokes;
            for (const auto value : obj.value("strokes").toArray()) {
                if (!value.isObject()) return strokes;
                const auto sObj = value.toObject();
                Stroke stroke;
                const QString tool = sObj.value("tool").toString("pen");
                if (tool == "highlighter") stroke.brush = InkBrush::Highlighter;
                else if (tool == "pen") stroke.brush = InkBrush::Pen;
                else return strokes;

                const QColor color(sObj.value("color").toString("#2067e0"));
                if (!color.isValid()) return strokes;
                stroke.color = color;

                const double alpha = sObj.value("alpha").toDouble(stroke.brush == InkBrush::Highlighter ? 0.36 : 1.0);
                if (alpha <= 0.0 || alpha > 1.0) return strokes;
                stroke.alpha = alpha;

                if (!sObj.value("points").isArray()) return strokes;
                if (!parseSamples(sObj.value("points").toArray(), stroke.samples)) return strokes;
                parsed.append(std::move(stroke));
            }
        } else {
            return strokes;
        }
        for (auto &stroke : parsed) stroke.finalizeBounds();
        strokes = std::move(parsed);
        invalid_.remove(page);
        return strokes;
    }

    bool save(int page, const Page &strokes) const {
        if (directory_.isEmpty() || !QDir().mkpath(directory_)) return false;
        QSaveFile file(path(page));
        if (!file.open(QIODevice::WriteOnly)) return false;
        QJsonArray arr;
        for (const auto &stroke : strokes) {
            QJsonObject sObj;
            sObj.insert("tool", stroke.brush == InkBrush::Highlighter ? "highlighter" : "pen");
            sObj.insert("color", stroke.color.name(QColor::HexRgb));
            sObj.insert("alpha", stroke.alpha);
            QJsonArray pts;
            for (const auto &s : stroke.samples) pts << s.pos.x() << s.pos.y() << s.width;
            sObj.insert("points", pts);
            arr.append(sObj);
        }
        QJsonObject root;
        root.insert("version", 2);
        root.insert("strokes", arr);
        const auto bytes = QJsonDocument(root).toJson(QJsonDocument::Compact);
        return file.write(bytes) == bytes.size() && file.commit();
    }

    QString directory_;
    mutable QHash<int, Page> pages_;
    mutable QSet<int> invalid_;
    QList<Edit> history_;
    QList<Edit> redo_;
    Page before_;
    int active_ = -1;
    bool erase_ = false;
    bool dirty_ = false;
    bool straightened_ = false;
    InkStyle style_ = InkStyle::defaultPen();
    EraserMode eraserMode_ = EraserMode::Stroke;
    qreal radius_ = 0;
    QPointF origin_;
    QPointF last_;
};
