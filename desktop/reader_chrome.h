#pragma once

#include "shelf_bridge.h"
#include <QAbstractScrollArea>
#include <QGraphicsDropShadowEffect>
#include <QGraphicsOpacityEffect>
#include <QHBoxLayout>
#include <QLabel>
#include <QListView>
#include <QListWidget>
#include <QPainter>
#include <QMouseEvent>
#include <QPropertyAnimation>
#include <QPushButton>
#include <QSettings>
#include <QScrollBar>
#include <QShortcut>
#include <QTreeWidget>
#include <QVBoxLayout>
#include <QTimer>
#include <functional>

namespace readtrail {

inline void rememberShelfProgress(const QString &bookId, int index, int count) {
    if (bookId.isEmpty() || count <= 0 || index < 0 || index >= count) return;
    QSettings("readtrail", "desktop").setValue("progress/" + bookId, double(index + 1) / count);
}

// Keep long book and chapter titles out of the window's minimum size.
class ReaderCaption final : public QLabel {
public:
    explicit ReaderCaption(QWidget *parent) : QLabel(parent) {
        setSizePolicy(QSizePolicy::Ignored, QSizePolicy::Preferred);
        setTextFormat(Qt::PlainText);
        setAlignment(Qt::AlignCenter);
    }
    void showCaption(const QString &value) {
        if (text() == value) return;
        setText(value);
        setToolTip(value);
    }
protected:
    void paintEvent(QPaintEvent *) override {
        QPainter p(this);
        p.setPen(palette().windowText().color());
        p.drawText(rect(), alignment(), fontMetrics().elidedText(text(), Qt::ElideRight, width()));
    }
};

enum class ReaderIcon { Contents, Search, Notes, Focus, Back, Settings, Ink };

class ReaderTool final : public QPushButton {
public:
    ReaderTool(ReaderIcon icon, const QString &label, QWidget *parent)
        : QPushButton(parent), icon_(icon) {
        setObjectName("readerTool");
        setAccessibleName(label);
        setToolTip(label);
        setFixedSize(32, 32);
        setCursor(Qt::PointingHandCursor);
    }
protected:
    void paintEvent(QPaintEvent *event) override {
        QPushButton::paintEvent(event);
        QPainter p(this);
        p.setRenderHint(QPainter::Antialiasing);
        p.translate((width() - 20) / 2., (height() - 20) / 2.);
        p.setPen(QPen(palette().buttonText().color(), 1.5, Qt::SolidLine, Qt::FlatCap, Qt::MiterJoin));
        switch (icon_) {
        case ReaderIcon::Ink:
            p.setPen(QPen(palette().buttonText().color(), 1.5, Qt::SolidLine, Qt::RoundCap, Qt::RoundJoin));
            p.drawLine(2, 18, 3, 13);
            p.drawLine(3, 13, 14, 2);
            p.drawLine(14, 2, 18, 6);
            p.drawLine(18, 6, 7, 17);
            p.drawLine(7, 17, 2, 18);
            p.drawLine(11, 5, 15, 9);
            p.drawLine(11, 18, 18, 18);
            break;
        case ReaderIcon::Contents:
            for (int y : {4, 10, 16}) {
                p.drawLine(2, y, 4, y);
                p.drawLine(7, y, 18, y);
            }
            break;
        case ReaderIcon::Search:
            p.drawEllipse(QPointF(8, 8), 6, 6);
            p.drawLine(12, 12, 18, 18);
            break;
        case ReaderIcon::Notes:
            p.drawRect(4, 2, 13, 16);
            p.drawLine(7, 2, 7, 18);
            p.drawLine(9, 6, 15, 6);
            p.drawLine(9, 9, 14, 9);
            break;
        case ReaderIcon::Focus:
            p.translate(10, 10);
            for (int i = 0; i < 4; ++i) {
                p.drawLine(-8, -8, -2, -8);
                p.drawLine(-8, -8, -8, -2);
                p.rotate(90);
            }
            break;
        case ReaderIcon::Back:
            p.drawLine(2, 10, 18, 10);
            p.drawLine(2, 10, 9, 3);
            p.drawLine(2, 10, 9, 17);
            break;
        case ReaderIcon::Settings:
            p.drawLine(2, 6, 18, 6);
            p.drawLine(2, 14, 18, 14);
            p.drawLine(7, 2, 7, 10);
            p.drawLine(13, 10, 13, 18);
            break;
        }
    }
private:
    ReaderIcon icon_;
};

inline QString readerToolStyle(const ThemePalette &p) {
    return QStringLiteral(
        "QPushButton#readerTool { background:transparent; color:%1; padding:0; border:1px solid transparent; border-radius:0; }"
        "QPushButton#readerTool:hover, QPushButton#readerTool:checked { background:%2; color:%3; }"
        "QPushButton#readerTool:focus { border-color:%3; }"
        "QPushButton#readerTool::menu-indicator { image:none; }"
        "QLabel#readerTitle { color:%1; font-size:14px; }"
        "QLabel#readerProgress { color:%1; font-size:12px; font-family:monospace; }")
        .arg(p.ink2.name(), p.surface2.name(), p.accentInk.name());
}

class ReaderToolOrder final : public QObject {
public:
    using Tool = QPair<QString, QPushButton *>;

    ReaderToolOrder(QWidget *header, QHBoxLayout *row, ReaderCaption *caption,
                    QString settingsKey, const QList<Tool> &tools)
        : QObject(header), header_(header), settingsKey_(std::move(settingsKey)) {
        layout_ = new QHBoxLayout;
        layout_->setSpacing(row->spacing());
        row->insertLayout(row->indexOf(caption), layout_);

        QHash<QString, QPushButton *> byId;
        for (const auto &[id, button] : tools) {
            byId.insert(id, button);
            ids_.insert(button, id);
            button->installEventFilter(this);
        }
        const auto saved = QSettings("readtrail", "desktop").value(settingsKey_).toStringList();
        for (const auto &id : saved)
            if (auto *button = byId.take(id)) layout_->addWidget(button);
        for (const auto &[id, button] : tools)
            if (byId.contains(id)) layout_->addWidget(button);

        marker_ = new QWidget(header);
        marker_->setAttribute(Qt::WA_TransparentForMouseEvents);
        marker_->setBackgroundRole(QPalette::Highlight);
        marker_->setAutoFillBackground(true);
        marker_->hide();
    }

protected:
    bool eventFilter(QObject *obj, QEvent *event) override {
        auto *button = qobject_cast<QPushButton *>(obj);
        if (!button) return false;
        switch (event->type()) {
        case QEvent::MouseButtonPress:
        case QEvent::MouseButtonDblClick: {
            const auto *mouse = static_cast<QMouseEvent *>(event);
            if (mouse->button() != Qt::LeftButton || !button->isEnabled()) break;
            pressed_ = button;
            pressPosition_ = mouse->globalPosition().toPoint();
            button->setFocus(Qt::MouseFocusReason);
            button->setDown(true);
            return true;
        }
        case QEvent::MouseMove: {
            if (pressed_ != button) break;
            const auto point = static_cast<QMouseEvent *>(event)->globalPosition().toPoint();
            if (!dragging_ && (point - pressPosition_).manhattanLength() >= 5) {
                dragging_ = true;
                button->setDown(false);
                cursor_ = button->cursor();
                button->setCursor(Qt::ClosedHandCursor);
            }
            if (dragging_) updateTarget(point);
            else button->setDown(button->rect().contains(button->mapFromGlobal(point)));
            return true;
        }
        case QEvent::MouseButtonRelease: {
            const auto *mouse = static_cast<QMouseEvent *>(event);
            if (pressed_ != button || mouse->button() != Qt::LeftButton) break;
            const bool click = !dragging_ && button->rect().contains(mouse->position().toPoint());
            if (dragging_) updateTarget(mouse->globalPosition().toPoint());
            auto *target = target_;
            const bool after = after_;
            resetPress();
            if (target && target != button) place(button, target, after);
            if (click) {
                if (button->menu()) button->showMenu();
                else button->click();
            }
            return true;
        }
        case QEvent::Hide:
        case QEvent::UngrabMouse:
        case QEvent::EnabledChange:
            if (pressed_ == button) resetPress();
            break;
        case QEvent::KeyPress: {
            const auto *key = static_cast<QKeyEvent *>(event);
            if (key->key() == Qt::Key_Escape && pressed_) {
                resetPress();
                return true;
            }
            if (key->modifiers() != Qt::AltModifier ||
                (key->key() != Qt::Key_Left && key->key() != Qt::Key_Right)) break;
            const int direction = key->key() == Qt::Key_Left ? -1 : 1;
            for (int i = layout_->indexOf(button) + direction; i >= 0 && i < layout_->count(); i += direction) {
                auto *other = static_cast<QPushButton *>(layout_->itemAt(i)->widget());
                if (!other->isHidden()) {
                    place(button, other, direction > 0);
                    break;
                }
            }
            return true;
        }
        default:
            break;
        }
        return false;
    }

private:
    void updateTarget(QPoint global) {
        const auto point = header_->mapFromGlobal(global);
        target_ = nullptr;
        marker_->hide();
        if (!header_->rect().contains(point)) return;
        int distance = header_->width() + 1;
        for (int i = 0; i < layout_->count(); ++i) {
            auto *candidate = static_cast<QPushButton *>(layout_->itemAt(i)->widget());
            if (candidate->isHidden()) continue;
            const auto box = candidate->geometry();
            const bool after = point.x() >= box.center().x();
            const int edge = after ? box.right() + 1 : box.left();
            const int gap = std::abs(point.x() - edge);
            if (gap >= distance) continue;
            distance = gap;
            target_ = candidate;
            after_ = after;
            marker_->setGeometry(edge - 1, box.top(), 2, box.height());
        }
        if (target_ && target_ != pressed_) {
            marker_->raise();
            marker_->show();
        }
    }

    void resetPress() {
        if (pressed_) {
            pressed_->setDown(false);
            if (dragging_) pressed_->setCursor(cursor_);
        }
        pressed_ = nullptr;
        target_ = nullptr;
        dragging_ = false;
        marker_->hide();
    }

    void place(QPushButton *button, QPushButton *target, bool after) {
        layout_->removeWidget(button);
        layout_->insertWidget(layout_->indexOf(target) + int(after), button);
        QStringList order;
        for (int i = 0; i < layout_->count(); ++i)
            order.append(ids_.value(static_cast<QPushButton *>(layout_->itemAt(i)->widget())));
        QSettings("readtrail", "desktop").setValue(settingsKey_, order);
    }

    QWidget *header_;
    QHBoxLayout *layout_;
    QString settingsKey_;
    QHash<QPushButton *, QString> ids_;
    QWidget *marker_;
    QPushButton *pressed_ = nullptr;
    QPushButton *target_ = nullptr;
    QPoint pressPosition_;
    QCursor cursor_;
    bool dragging_ = false;
    bool after_ = false;
};

inline void useTransientScrollIndicators(QAbstractScrollArea *area) {
    auto *viewport = area->viewport();
    auto addIndicator = [viewport](QScrollBar *bar, bool vertical) {
        auto *thumb = new QWidget(viewport);
        thumb->setObjectName(vertical ? QStringLiteral("verticalScrollIndicator")
                                      : QStringLiteral("horizontalScrollIndicator"));
        thumb->setAttribute(Qt::WA_TransparentForMouseEvents);
        thumb->setStyleSheet(QStringLiteral("background: rgba(128, 128, 128, 110); border-radius: 1px;"));
        thumb->hide();

        auto *idle = new QTimer(thumb);
        idle->setSingleShot(true);
        idle->setInterval(500);
        QObject::connect(idle, &QTimer::timeout, thumb, &QWidget::hide);
        QObject::connect(bar, &QScrollBar::rangeChanged, thumb, &QWidget::hide);
        QObject::connect(bar, &QScrollBar::valueChanged, thumb, [viewport, thumb, idle, bar, vertical](int value) {
            const int range = bar->maximum() - bar->minimum();
            const int track = (vertical ? viewport->height() : viewport->width()) - 6;
            if (range <= 0 || track <= 0 || !viewport->isVisible()) return;

            const double page = std::max(1, bar->pageStep());
            const int length = std::min(track, std::max(20, qRound(track * page / (range + page))));
            const int offset = qRound(double(track - length) * (value - bar->minimum()) / range);
            if (vertical) thumb->setGeometry(viewport->width() - 5, 3 + offset, 3, length);
            else thumb->setGeometry(3 + offset, viewport->height() - 5, length, 3);
            thumb->raise();
            thumb->show();
            idle->start();
        });
    };
    area->setVerticalScrollBarPolicy(Qt::ScrollBarAlwaysOff);
    area->setHorizontalScrollBarPolicy(Qt::ScrollBarAlwaysOff);
    addIndicator(area->verticalScrollBar(), true);
    addIndicator(area->horizontalScrollBar(), false);
}

inline int treeContentHeight(QTreeWidget *tree) {
    if (!tree || tree->topLevelItemCount() == 0) return 0;
    int total = 0;
    for (QTreeWidgetItemIterator it(tree, QTreeWidgetItemIterator::NotHidden); *it; ++it) {
        QTreeWidgetItem *item = *it;
        bool visible = true;
        for (QTreeWidgetItem *p = item->parent(); p; p = p->parent()) {
            if (!p->isExpanded()) {
                visible = false;
                break;
            }
        }
        if (!visible) continue;
        int h = tree->sizeHintForIndex(tree->indexFromItem(item)).height();
        if (h <= 0) h = tree->visualItemRect(item).height();
        total += h > 0 ? h : 28;
    }
    return total > 0 ? total + tree->frameWidth() * 2 + 4 : 0;
}

inline int listWidgetContentHeight(QListWidget *list) {
    if (!list || list->count() == 0) return 0;
    int total = 0;
    for (int i = 0; i < list->count(); ++i) {
        int h = list->sizeHintForRow(i);
        total += h > 0 ? h : 28;
    }
    return total + list->frameWidth() * 2 + 4;
}

inline int listViewContentHeight(QListView *view) {
    if (!view || !view->model() || view->model()->rowCount() == 0) return 0;
    const int rows = view->model()->rowCount();
    int total = 0;
    for (int i = 0; i < rows; ++i) {
        int h = view->sizeHintForRow(i);
        total += h > 0 ? h : 28;
    }
    return total + view->frameWidth() * 2 + 4;
}

inline int layoutContentHeight(QLayout *layout, int width) {
    if (!layout) return 0;
    return layout->hasHeightForWidth() ? layout->totalHeightForWidth(width) : layout->sizeHint().height();
}

class ReaderBody final : public QWidget {
public:
    explicit ReaderBody(QWidget *parent) : QWidget(parent), layout_(new QVBoxLayout(this)) {
        layout_->setContentsMargins(0, 0, 0, 0);
        slide_.setDuration(195);
        slide_.setStartValue(0.);
        slide_.setEndValue(1.);
        slide_.setEasingCurve(QEasingCurve::InOutCubic);
        connect(&slide_, &QVariantAnimation::valueChanged, this, [this] { positionPanel(); });
        connect(&slide_, &QVariantAnimation::finished, this, [this] {
            if (closing_) finishClose();
        });
        widthHandle_ = makeResizeHandle(QStringLiteral("sidebarWidthHandle"),
                                       QStringLiteral("拖动调整侧栏宽度"), Qt::SizeHorCursor);
        heightHandle_ = makeResizeHandle(QStringLiteral("sidebarHeightHandle"),
                                        QStringLiteral("拖动调整侧栏高度"), Qt::SizeVerCursor);
        cornerHandle_ = makeResizeHandle(QStringLiteral("sidebarCornerHandle"),
                                        QStringLiteral("拖动调整侧栏宽度和高度"), Qt::SizeFDiagCursor);
    }

    void setCanvas(QWidget *canvas) {
        canvas_ = canvas;
        canvas_->installEventFilter(this);
        layout_->addWidget(canvas_);
    }

    std::function<void()> dismissPanel;
    std::function<int(int)> panelHeight;
    std::function<int()> panelPreferredWidth;

    void setPanelTheme(const ThemePalette &theme) {
        panelShadowColor_ = theme.shadow;
        if (panel_) {
            if (auto *shadow = qobject_cast<QGraphicsDropShadowEffect *>(panel_->graphicsEffect()))
                shadow->setColor(panelShadowColor_);
        }
        const QString color = theme.isDark
            ? QStringLiteral("rgba(%1, %2, %3, 135)").arg(theme.accent.red()).arg(theme.accent.green()).arg(theme.accent.blue())
            : theme.accent.name();
        auto styleHandle = [&](QWidget *handle, const QString &widths, const QString &hoverWidths) {
            handle->setStyleSheet(QStringLiteral(
                "QWidget#%1 { background: transparent; border-style: solid; border-color: %2; border-width: %3; }"
                "QWidget#%1:hover { border-color: %4; border-width: %5; }"
            ).arg(handle->objectName(), color, widths, theme.accent.name(), hoverWidths));
        };
        styleHandle(widthHandle_, QStringLiteral("0 1px 0 0"), QStringLiteral("0 2px 0 0"));
        styleHandle(heightHandle_, QStringLiteral("0 0 1px 0"), QStringLiteral("0 0 2px 0"));
        styleHandle(cornerHandle_, QStringLiteral("0 1px 1px 0"), QStringLiteral("0 2px 2px 0"));
    }

    QWidget *currentPanel() const { return closing_ ? nullptr : panel_; }

    static QPoint translationPosition(QSize viewport, QSize panel, QRect text) {
        constexpr int gap = 10;
        const int maxX = std::max(0, viewport.width() - panel.width());
        const int maxY = std::max(0, viewport.height() - panel.height());
        const int right = text.right() + 1 + gap;
        const int left = text.left() - gap - panel.width();
        const int below = text.bottom() + 1 + gap;
        const int above = text.top() - gap - panel.height();
        int x = right <= maxX ? right : left;
        int y = text.top();
        if (right > maxX && left < 0) {
            x = text.center().x() - panel.width() / 2;
            y = below <= maxY || (above < 0 && text.center().y() < viewport.height() / 2)
                ? below : above;
        }
        return {std::clamp(x, 0, maxX), std::clamp(y, 0, maxY)};
    }

    void updatePanelGeometry() {
        if (panel_) placePanel();
    }

    void showPanel(QWidget *panel, const QString &sizeKey = {}, const QRect &anchor = {}) {
        activeHandle_ = nullptr;
        const bool opening = !panel_ || closing_;
        if (panel_ && panel_ != panel) finishClose();
        closing_ = false;
        panel->setAttribute(Qt::WA_TransparentForMouseEvents, false);
        panel_ = panel;
        panelAnchor_ = anchor;
        if (!panel_->graphicsEffect()) {
            auto *shadow = new QGraphicsDropShadowEffect(panel_);
            shadow->setBlurRadius(18);
            shadow->setOffset(3, 4);
            panel_->setGraphicsEffect(shadow);
        }
        if (auto *shadow = qobject_cast<QGraphicsDropShadowEffect *>(panel_->graphicsEffect()))
            shadow->setColor(panelShadowColor_);
        panelSizeKey_ = sizeKey.isEmpty() ? panel->objectName() : sizeKey;
        panel_->raise();
        placePanel();
        panel_->show();
        widthHandle_->show();
        heightHandle_->show();
        cornerHandle_->show();
        if (panelAnchor_.isValid()) {
            slide_.stop();
            slide_.setCurrentTime(slide_.duration());
        } else if (opening) {
            slide_.setDirection(QAbstractAnimation::Forward);
            slide_.start();
        }
    }

    void hidePanel(QWidget *panel) {
        if (panel_ != panel) {
            panel->hide();
            return;
        }
        if (closing_) return;
        closing_ = true;
        panel->setAttribute(Qt::WA_TransparentForMouseEvents);
        if (panel->focusWidget() && panel->focusWidget()->hasFocus() && canvas_)
            canvas_->setFocus();
        if (panelAnchor_.isValid() || !panel->isVisible() || slide_.currentTime() == 0) {
            slide_.stop();
            finishClose();
        } else {
            slide_.setDirection(QAbstractAnimation::Backward);
            slide_.start();
        }
        activeHandle_ = nullptr;
        widthHandle_->hide();
        heightHandle_->hide();
        cornerHandle_->hide();
    }

protected:
    bool eventFilter(QObject *object, QEvent *event) override {
        if (panel_ && (object == widthHandle_ || object == heightHandle_ || object == cornerHandle_)) {
            if (event->type() == QEvent::MouseButtonPress) {
                auto *mouse = static_cast<QMouseEvent *>(event);
                if (mouse->button() == Qt::LeftButton) {
                    activeHandle_ = object;
                    resizeOrigin_ = mouse->globalPosition().toPoint();
                    initialPanelSize_ = panel_->size();
                    return true;
                }
            } else if (object == activeHandle_ && event->type() == QEvent::MouseMove) {
                auto *mouse = static_cast<QMouseEvent *>(event);
                const QPoint delta = mouse->globalPosition().toPoint() - resizeOrigin_;
                auto &size = panelSizes_[panelSizeKey_];
                if (object != heightHandle_) {
                    size.setWidth(std::clamp(initialPanelSize_.width() + delta.x(), std::min(width(), 280), width()));
                }
                if (object != widthHandle_) {
                    const int minimum = std::min({height(), initialPanelSize_.height(), 280});
                    size.setHeight(std::clamp(initialPanelSize_.height() + delta.y(), minimum, height()));
                }
                placePanel();
                return true;
            } else if (object == activeHandle_ &&
                       (event->type() == QEvent::MouseButtonRelease || event->type() == QEvent::UngrabMouse)) {
                activeHandle_ = nullptr;
            }
        }
        if (object == canvas_ && event->type() == QEvent::MouseButtonPress &&
            currentPanel() && panel_->isVisible() && dismissPanel &&
            static_cast<QMouseEvent *>(event)->button() == Qt::LeftButton) {
            dismissPanel();
            return true;
        }
        return QWidget::eventFilter(object, event);
    }

    void resizeEvent(QResizeEvent *event) override {
        QWidget::resizeEvent(event);
        if (panel_) placePanel();
    }

private:
    QWidget *makeResizeHandle(const QString &name, const QString &label, Qt::CursorShape cursor) {
        auto *handle = new QWidget(this);
        handle->setObjectName(name);
        handle->setCursor(cursor);
        handle->setToolTip(label);
        handle->setAccessibleName(label);
        handle->installEventFilter(this);
        handle->hide();
        return handle;
    }

    void placePanel() {
        const QSize preferred = panelSizes_.value(panelSizeKey_);
        const int defaultWidth = panelPreferredWidth ? panelPreferredWidth() : 340;
        const int panelWidth = std::min(width(), preferred.width() > 0 ? preferred.width() : defaultWidth);
        const int defaultHeight = panelHeight ? panelHeight(panelWidth) : height();
        const int requestedHeight = preferred.height() > 0 ? preferred.height() : defaultHeight;
        panel_->resize(panelWidth, std::clamp(requestedHeight, 0, height()));
        positionPanel();
    }

    void finishClose() {
        panel_->hide();
        panel_->setAttribute(Qt::WA_TransparentForMouseEvents, false);
        panel_ = nullptr;
        closing_ = false;
    }

    void positionPanel() {
        if (!panel_) return;
        // Move the overlay without recalculating text layout on each frame.
        const double progress = slide_.currentValue().toDouble();
        if (panelAnchor_.isValid()) {
            panel_->move(translationPosition(size(), panel_->size(), panelAnchor_));
        } else {
            panel_->move(qRound((progress - 1.) * (panel_->width() + 22)), 0);
        }

        const QRect area = panel_->geometry();
        const int grip = 7;
        widthHandle_->setGeometry(area.right() - grip + 1, area.top(), grip, std::max(0, area.height() - grip));
        heightHandle_->setGeometry(area.left(), area.bottom() - grip + 1, std::max(0, area.width() - grip), grip);
        cornerHandle_->setGeometry(area.right() - grip + 1, area.bottom() - grip + 1, grip, grip);
        widthHandle_->raise();
        heightHandle_->raise();
        cornerHandle_->raise();
    }

    QVBoxLayout *layout_;
    QWidget *canvas_ = nullptr;
    QVariantAnimation slide_;
    bool closing_ = false;
    QRect panelAnchor_;
    QWidget *panel_ = nullptr;
    QWidget *widthHandle_ = nullptr;
    QWidget *heightHandle_ = nullptr;
    QWidget *cornerHandle_ = nullptr;
    QObject *activeHandle_ = nullptr;
    QPoint resizeOrigin_;
    QSize initialPanelSize_;
    QString panelSizeKey_;
    QColor panelShadowColor_ = themePalette(false).shadow;
    QHash<QString, QSize> panelSizes_;
};

// Only the widget header is composited. The GPU reading canvas stays untouched.
class ReaderChrome final : public QObject {
public:
    ReaderChrome(QWidget *page, QWidget *header, QHBoxLayout *row, QVBoxLayout *root,
                 QWidget *canvas, std::function<void()> closePanels, ReaderCaption *caption,
                 const QString &orderKey, QList<ReaderToolOrder::Tool> tools)
        : QObject(page), header_(header), canvas_(canvas), closePanels_(std::move(closePanels)) {
        auto *toggle = new ReaderTool(ReaderIcon::Focus, QStringLiteral("沉浸阅读 (F11)，按 Esc 退出"), header);
        tools.append({"immersive", toggle});
        new ReaderToolOrder(header, row, caption, orderKey, tools);
        progress = new ReaderCaption(page);
        progress->setObjectName("readerProgress");
        progress->setFixedHeight(25);
        root->addWidget(progress);

        auto *effect = new QGraphicsOpacityEffect(header);
        effect->setOpacity(1);
        header->setGraphicsEffect(effect);
        fade_ = new QPropertyAnimation(effect, "opacity", this);
        fade_->setDuration(150);
        fade_->setStartValue(1.);
        fade_->setEndValue(0.);
        connect(fade_, &QPropertyAnimation::finished, this, [this] {
            if (immersive_) {
                header_->hide();
                progress->hide();
            }
        });
        auto *shortcut = new QShortcut(QKeySequence(Qt::Key_F11), page);
        escape_ = new QShortcut(QKeySequence(Qt::Key_Escape), page);
        escape_->setEnabled(false);
        connect(shortcut, &QShortcut::activated, this, [this] { setImmersive(!immersive_); });
        connect(escape_, &QShortcut::activated, this, [this] { setImmersive(false); });
        connect(toggle, &QPushButton::clicked, this, [this] { setImmersive(true); });

        // Mouse-only escape route. Hover at the top edge to reveal the exit button.
        exit_ = new QPushButton(QStringLiteral("退出沉浸  Esc"), canvas);
        exit_->setCursor(Qt::PointingHandCursor);
        connect(exit_, &QPushButton::clicked, this, [this] { setImmersive(false); });
        canvas->setMouseTracking(true);
        exit_->hide();
        canvas->installEventFilter(this);
    }

    void setImmersive(bool enabled) {
        if (immersive_ == enabled) return;
        immersive_ = enabled;
        escape_->setEnabled(enabled);
        if (enabled) {
            closePanels_();
            canvas_->setFocus();
        } else {
            exit_->hide();
            header_->show();
            progress->show();
        }
        fade_->setDirection(enabled ? QAbstractAnimation::Forward : QAbstractAnimation::Backward);
        fade_->start();
    }
    ReaderCaption *progress;

protected:
    bool eventFilter(QObject *obj, QEvent *event) override {
        if (immersive_ && obj == canvas_ && event->type() == QEvent::MouseMove) {
            const auto point = static_cast<QMouseEvent *>(event)->position();
            if (point.y() <= 8) {
                exit_->adjustSize();
                exit_->move((canvas_->width() - exit_->width()) / 2, 0);
                exit_->show();
            } else if (point.y() > exit_->height() + 12) {
                exit_->hide();
            }
        }
        return false;
    }
private:
    QWidget *header_;
    QWidget *canvas_;
    std::function<void()> closePanels_;
    QPushButton *exit_;
    QPropertyAnimation *fade_;
    QShortcut *escape_;
    bool immersive_ = false;
};

} // namespace readtrail
