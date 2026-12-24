#pragma once
#include "pdf_ink.h"
#include <QMouseEvent>
#include <QCursor>
#include <QCache>
#include <QImage>
#include <QPixmap>
#include <QTabletEvent>
#include <QTimer>
#include <QElapsedTimer>
#include <QWidget>
#include <functional>

namespace readtrail {

// Only allocate a viewport-sized drawing surface, even at maximum PDF zoom.
class PdfInkOverlay final : public QWidget {
public:
    enum Tool { Read, Pen, Highlighter, Eraser };
    explicit PdfInkOverlay(QWidget *view) : QWidget(view) {
        setAttribute(Qt::WA_TransparentForMouseEvents);
        setGeometry(view->rect());
        view->setTabletTracking(true);
        view->setMouseTracking(true);
        view->installEventFilter(this);

        straightenTimer_.setSingleShot(true);
        straightenTimer_.setInterval(400);
        connect(&straightenTimer_, &QTimer::timeout, this, [this] {
            if (active_ >= 0 && !activeErasing_ && ink_.tryStraightenActive()) {
                update();
            }
        });
    }

    std::function<void(bool saved, bool canUndo, bool canRedo)> changed;
    std::function<void()> activity;

    void open(const QString &id) {
        finish();
        pages_.clear();
        ink_.open(id);
        refresh(true);
    }

    Tool tool() const { return tool_; }
    Tool lastDrawTool() const { return lastDrawTool_; }

    void setLastDrawTool(Tool tool) {
        if (tool == Pen || tool == Highlighter) lastDrawTool_ = tool;
    }

    void setTool(Tool tool) {
        finish();
        tool_ = tool;
        if (tool == Pen || tool == Highlighter) lastDrawTool_ = tool;
        setPointer(tool == Read ? Pointer::Default : tool == Eraser ? Pointer::Rubber : Pointer::Nib);
    }

    const InkStyle &penStyle() const { return penStyle_; }
    const InkStyle &highlighterStyle() const { return highlighterStyle_; }
    EraserMode eraserMode() const { return eraserMode_; }
    qreal eraserRadius() const { return eraserRadiusPx_; }

    void setPenStyle(const InkStyle &style) {
        penStyle_ = style;
        penStyle_.brush = InkBrush::Pen;
        penStyle_.alpha = 1.0;
    }

    void setHighlighterStyle(const InkStyle &style) {
        highlighterStyle_ = style;
        highlighterStyle_.brush = InkBrush::Highlighter;
        highlighterStyle_.alpha = qBound<qreal>(0.15, style.alpha, 0.75);
    }

    void setEraserMode(EraserMode mode) { eraserMode_ = mode; }

    void setEraserRadius(qreal px) {
        eraserRadiusPx_ = qBound<qreal>(5.0, px, 28.0);
        if (pointer_ == Pointer::Rubber) setPointer(Pointer::Rubber, true);
    }

    const PdfInk &inkForExport() { finish(); return ink_; }
    bool canUndo() const { return ink_.canUndo(); }
    bool canRedo() const { return ink_.canRedo(); }
    bool hasInk(int page) const { return ink_.hasInk(page); }

    void undo() {
        finish();
        if (ink_.canUndo()) refresh(ink_.undo());
    }

    void redo() {
        finish();
        if (ink_.canRedo()) refresh(ink_.redo());
    }

    void clearPage(int page) {
        finish();
        if (page >= 0 && ink_.hasInk(page)) refresh(ink_.clearPage(page));
    }

    void layout(const QMap<int, QRectF> &pages, const QMap<int, QTransform> &transforms) {
        if (active_ >= 0 && transforms.value(active_) != transform_) finish();
        if (pages_ == pages && transforms_ == transforms) return;
        // Empty pages still need current hit coordinates for the first pen stroke.
        // Include departing pages so their last painted pixels are cleared.
        const auto hasVisibleInk = [this](const QMap<int, QRectF> &visible) {
            for (auto it = visible.cbegin(); it != visible.cend(); ++it)
                if (ink_.hasInk(it.key())) return true;
            return false;
        };
        const bool repaintInk = hasVisibleInk(pages_) || hasVisibleInk(pages);
        pages_ = pages;
        transforms_ = transforms;
        if (repaintInk) update();
    }

private:
    void refresh(bool saved) {
        layers_.clear();
        update();
        if (changed) changed(saved, ink_.canUndo(), ink_.canRedo());
    }

    void finish() {
        straightenTimer_.stop();
        if (active_ < 0) return;
        active_ = -1;
        activeErasing_ = false;
        const bool saved = ink_.end();
        if (!saved) update();
        if (changed) changed(saved, ink_.canUndo(), ink_.canRedo());
    }

    const InkStyle &activeDrawStyle() const {
        const Tool drawTool = (tool_ == Pen || tool_ == Highlighter) ? tool_ : lastDrawTool_;
        return drawTool == Highlighter ? highlighterStyle_ : penStyle_;
    }

    // The window system moves the pointer independently of Quick scene composition.
    enum class Pointer { Default, Nib, Rubber };
    Pointer pointer_ = Pointer::Default;
    QCursor inkCursor_;
    qreal cursorScale_ = 0;

    void setPointer(Pointer next, bool force = false) {
        if (!force && pointer_ == next) {
            if (next == Pointer::Default) return;
            if (cursorScale_ == devicePixelRatioF()) {
                if (parentWidget()->cursor() != inkCursor_) parentWidget()->setCursor(inkCursor_);
                return;
            }
        }
        pointer_ = next;
        if (next == Pointer::Default) {
            parentWidget()->unsetCursor();
            return;
        }
        const int half = next == Pointer::Rubber ? qCeil(eraserRadiusPx_) + 3 : 8;
        const qreal scale = devicePixelRatioF();
        const int size = qCeil((2 * half + 1) * scale);
        QPixmap image(size, size);
        image.setDevicePixelRatio(scale);
        image.fill(Qt::transparent);
        QPainter painter(&image);
        painter.setRenderHint(QPainter::Antialiasing);
        const QPointF center(half + 0.5, half + 0.5);
        if (next == Pointer::Rubber) {
            painter.save();
            painter.setBrush(Qt::NoBrush);
            painter.setPen(QPen(QColor(0, 0, 0, 175), 1.5));
            painter.drawEllipse(center, eraserRadiusPx_, eraserRadiusPx_);
            painter.setPen(QPen(QColor(255, 255, 255, 215), 1.0));
            painter.drawEllipse(center, qMax<qreal>(1.0, eraserRadiusPx_ - 1.2), qMax<qreal>(1.0, eraserRadiusPx_ - 1.2));
            painter.setPen(Qt::NoPen);
            painter.setBrush(QColor(0, 0, 0, 140));
            painter.drawEllipse(center, 1.5, 1.5);
            painter.restore();
        } else {
            painter.setPen(QPen(Qt::white, 1));
            painter.setBrush(Qt::black);
            painter.drawEllipse(center, 2.0, 2.0);
        }
        painter.end();
        cursorScale_ = scale;
        inkCursor_ = QCursor(image, half, half);
        parentWidget()->setCursor(inkCursor_);
    }

    void invalidateTail() {
        update(transform_.mapRect(ink_.activeTailBounds()).adjusted(-2, -2, 2, 2).toAlignedRect());
    }

    struct InkLayer {
        QTransform local;
        QImage image;
    };
    QCache<int, InkLayer> layers_{64 * 1024 * 1024};

    // Translation changes on every scroll tick. Keep the raster in page space.
    bool paintLayer(QPainter &painter, int page, const QRectF &rect, QTransform local,
                    const QRectF &dirty) {
        if (page == active_) return false;
        const qreal dpr = devicePixelRatioF();
        const QSize pixels(qCeil(rect.width() * dpr), qCeil(rect.height() * dpr));
        const qint64 bytes = qint64(pixels.width()) * pixels.height() * 4;
        if (pixels.isEmpty() || bytes > layers_.maxCost() / 2) return false;
        local.setMatrix(local.m11(), local.m12(), local.m13(),
                        local.m21(), local.m22(), local.m23(),
                        local.dx() - rect.x(), local.dy() - rect.y(), local.m33());
        auto *layer = layers_.object(page);
        if (!layer || layer->local != local || layer->image.size() != pixels ||
            layer->image.devicePixelRatio() != dpr) {
            // Small invalidations (including pen release) use vector culling.
            if (dirty.width() * dirty.height() < 16384) return false;
            QImage image(pixels, QImage::Format_ARGB32_Premultiplied);
            if (image.isNull()) return false;
            image.setDevicePixelRatio(dpr);
            image.fill(Qt::transparent);
            QPainter raster(&image);
            raster.setTransform(local);
            ink_.paint(raster, page);
            raster.end();
            layer = new InkLayer{local, std::move(image)};
            if (!layers_.insert(page, layer, bytes)) return false;
        }
        painter.drawImage(rect.topLeft(), layer->image);
        return true;
    }

    void paintEvent(QPaintEvent *event) override {
        const QRectF dirty = event->rect().adjusted(-2, -2, 2, 2);
        QPainter painter(this);
        painter.setRenderHint(QPainter::Antialiasing);
        for (auto it = pages_.cbegin(); it != pages_.cend(); ++it) {
            if (!dirty.intersects(it.value()) || !ink_.hasInk(it.key())) continue;
            painter.save();
            painter.setClipRect(it.value());
            const auto transform = transforms_.value(it.key());
            if (!paintLayer(painter, it.key(), it.value(), transform, dirty)) {
                painter.setTransform(transform);
                ink_.paint(painter, it.key(), transform.inverted().mapRect(dirty));
            }
            painter.restore();
        }
    }

    bool eventFilter(QObject *object, QEvent *event) override {
        if (object != parentWidget()) return false;
        const auto type = event->type();
        // Quick can replace the widget cursor on entry or focus changes.
        if (type == QEvent::CursorChange || type == QEvent::WindowActivate ||
            type == QEvent::Enter || type == QEvent::DevicePixelRatioChange)
            setPointer(pointer_);
        if (type == QEvent::WindowDeactivate) {
            finish();
            awaitingActivation_ = true;
            reactivated_.invalidate();
            ignoringPress_ = false;
        } else if (type == QEvent::WindowActivate && awaitingActivation_) {
            awaitingActivation_ = false;
            reactivated_.start();
        } else if (type == QEvent::Hide) {
            awaitingActivation_ = ignoringPress_ = false;
            reactivated_.invalidate();
        }
        if (type == QEvent::Resize) setGeometry(parentWidget()->rect());
        if (type == QEvent::Hide || type == QEvent::FocusOut) finish();
        if (type == QEvent::Leave || type == QEvent::Hide) {
            if (tool_ == Read) setPointer(Pointer::Default);
            return false;
        }

        const bool tablet = type == QEvent::TabletPress || type == QEvent::TabletMove || type == QEvent::TabletRelease;
        const bool mouse = type == QEvent::MouseButtonPress || type == QEvent::MouseButtonDblClick ||
                           type == QEvent::MouseMove || type == QEvent::MouseButtonRelease;
        if (!tablet && !mouse) return false;

        // In Read mode, allow mouse interaction (text selection, links, panning),
        // while letting a stylus write or erase immediately on contact.
        if (tool_ == Read && !tablet) {
            if (!tablet_ || active_ < 0) setPointer(Pointer::Default);
            return false;
        }

        auto *input = static_cast<QSinglePointEvent *>(event);
        const bool move = type == QEvent::TabletMove || type == QEvent::MouseMove;
        const bool release = type == QEvent::TabletRelease || type == QEvent::MouseButtonRelease;
        if (active_ >= 0 && tablet != tablet_) return true;
        const bool tabletEraser = tablet && input->pointerType() == QPointingDevice::PointerType::Eraser;
        setPointer(tool_ == Eraser || tabletEraser ? Pointer::Rubber : Pointer::Nib);
        // A window manager may deliver activation just before or after the
        // contact that raised the window. Never turn that contact into ink.
        if (!move && !release && input->button() == Qt::LeftButton) {
            ignoringPress_ = awaitingActivation_ || !parentWidget()->isActiveWindow() ||
                             (reactivated_.isValid() && reactivated_.elapsed() < 100);
            reactivated_.invalidate();
            if (ignoringPress_) {
                awaitingActivation_ = false;
                parentWidget()->activateWindow();
                parentWidget()->setFocus();
            }
        }
        if (ignoringPress_) {
            if (release) ignoringPress_ = false;
            event->accept();
            return true;
        }
        const QPointF pos = input->position();

        if (move && active_ < 0) {
            if (tablet) event->accept();
            return tablet || tool_ == Eraser;
        }

        if (!move && !release && input->button() != Qt::LeftButton) return false;

        event->accept(); // Avoid a second, synthesized mouse stroke.
        const qreal pressure = tablet ? static_cast<QTabletEvent *>(event)->pressure() : 0.5;
        const bool shift = (input->modifiers() & Qt::ShiftModifier) != 0;

        if (!move && !release) {
            finish();
            parentWidget()->setFocus();
            if (activity) activity();
            for (auto it = pages_.cbegin(); it != pages_.cend(); ++it) {
                if (!it.value().contains(pos)) continue;
                active_ = it.key();
                layers_.remove(active_);
                tablet_ = tablet;
                transform_ = transforms_.value(active_);
                const auto inverse = transform_.inverted();
                const bool erase = tool_ == Eraser || input->pointerType() == QPointingDevice::PointerType::Eraser;
                activeErasing_ = erase;
                if (erase) {
                    const qreal pdfRadius = QLineF(inverse.map(pos), inverse.map(pos + QPointF(eraserRadiusPx_, 0))).length();
                    ink_.beginErase(active_, inverse.map(pos), pdfRadius, eraserMode_);
                } else {
                    stillAnchor_ = pos;
                    ink_.begin(active_, inverse.map(pos), pressure, activeDrawStyle(), shift);
                    if (!shift) straightenTimer_.start();
                }
                if (erase) update();
                else invalidateTail();
                break;
            }
        } else if (active_ >= 0) {
            if (pages_.value(active_).contains(pos)) {
                const bool straight = !activeErasing_ && shift;
                ink_.move(transform_.inverted().map(pos), release ? lastPressure_ : pressure, straight);
                if (!activeErasing_) {
                    if (shift || release) {
                        straightenTimer_.stop();
                    } else if (QLineF(stillAnchor_, pos).length() > 3.5) {
                        stillAnchor_ = pos;
                        straightenTimer_.start();
                    }
                }
                if (activeErasing_ || straight) update();
                else invalidateTail();
            } else {
                finish();
            }
            if (release) finish();
        }
        lastPressure_ = pressure;
        return true;
    }

    bool awaitingActivation_ = false;
    bool ignoringPress_ = false;
    QElapsedTimer reactivated_;
    PdfInk ink_;
    Tool tool_ = Read;
    Tool lastDrawTool_ = Pen;
    InkStyle penStyle_ = InkStyle::defaultPen();
    InkStyle highlighterStyle_ = InkStyle::defaultHighlighter();
    EraserMode eraserMode_ = EraserMode::Partial;
    qreal eraserRadiusPx_ = 10.0;
    int active_ = -1;
    bool activeErasing_ = false;
    bool tablet_ = false;
    QPointF stillAnchor_;
    qreal lastPressure_ = 0.5;
    QTransform transform_;
    QMap<int, QRectF> pages_;
    QMap<int, QTransform> transforms_;
    QTimer straightenTimer_;
};

} // namespace readtrail
