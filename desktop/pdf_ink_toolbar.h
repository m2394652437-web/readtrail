#pragma once

#include "pdf_ink_overlay.h"
#include "reader_chrome.h"

#include <QButtonGroup>
#include <QColorDialog>
#include <QFrame>
#include <QGraphicsDropShadowEffect>
#include <QHBoxLayout>
#include <QLabel>
#include <QPainter>
#include <QPushButton>
#include <QSettings>
#include <QSlider>
#include <QStackedWidget>
#include <QWidget>
#include <array>
#include <cmath>
#include <functional>

namespace readtrail {

class PdfInkSwatchButton final : public QPushButton {
public:
    PdfInkSwatchButton(const QColor &color, bool customButton, QWidget *parent)
        : QPushButton(parent), color_(color), custom_(customButton) {
        setCheckable(true);
        setFixedSize(22, 22);
        setCursor(Qt::PointingHandCursor);
        setFlat(true);
    }

    QColor color() const { return color_; }
    void setColor(const QColor &c) {
        color_ = c;
        update();
    }
    void setRingColors(const QColor &accent, const QColor &border, const QColor &ink) {
        accent_ = accent;
        border_ = border;
        ink_ = ink;
        update();
    }

protected:
    void paintEvent(QPaintEvent *) override {
        QPainter p(this);
        p.setRenderHint(QPainter::Antialiasing, false);
        const QRect outer = rect().adjusted(1, 1, -2, -2);
        const QRect inner = rect().adjusted(4, 4, -5, -5);
        if (isChecked()) {
            p.setPen(QPen(accent_, 2));
            p.setBrush(Qt::NoBrush);
            p.drawRect(outer);
        }
        if (custom_ && !color_.isValid()) {
            p.setPen(QPen(border_, 1, Qt::DashLine));
            p.setBrush(Qt::NoBrush);
            p.drawRect(inner);
            const QPoint c = rect().center();
            p.setPen(QPen(ink_, 1));
            p.drawLine(c.x() - 3, c.y(), c.x() + 3, c.y());
            p.drawLine(c.x(), c.y() - 3, c.x(), c.y() + 3);
            return;
        }
        p.setPen(QPen(border_, 1));
        p.setBrush(color_);
        p.drawRect(inner);
        if (custom_) {
            const QPoint c = rect().center();
            p.setPen(QPen(color_.lightness() < 128 ? Qt::white : QColor(32, 32, 32), 1));
            p.drawLine(c.x() - 3, c.y(), c.x() + 3, c.y());
            p.drawLine(c.x(), c.y() - 3, c.x(), c.y() + 3);
        }
    }

private:
    QColor color_;
    bool custom_ = false;
    QColor accent_{32, 103, 224};
    QColor border_{160, 160, 160};
    QColor ink_{60, 60, 60};
};

class PdfInkSizeButton final : public QPushButton {
public:
    PdfInkSizeButton(qreal dotRadius, QWidget *parent)
        : QPushButton(parent), dotRadius_(dotRadius) {
        setCheckable(true);
        setFixedSize(24, 24);
        setCursor(Qt::PointingHandCursor);
        setFlat(true);
    }

    void setDotColors(const QColor &ink, const QColor &accent, const QColor &hoverBg) {
        ink_ = ink;
        accent_ = accent;
        hoverBg_ = hoverBg;
        update();
    }

protected:
    void paintEvent(QPaintEvent *) override {
        QPainter p(this);
        p.setRenderHint(QPainter::Antialiasing);
        if (isChecked() || underMouse()) {
            p.setPen(isChecked() ? QPen(accent_, 1.4) : Qt::NoPen);
            p.setBrush(hoverBg_);
            p.drawRect(rect().adjusted(1, 1, -2, -2));
        }
        p.setPen(Qt::NoPen);
        p.setBrush(isChecked() ? accent_ : ink_);
        p.drawEllipse(QRectF(rect()).center(), dotRadius_, dotRadius_);
    }

private:
    qreal dotRadius_;
    QColor ink_{60, 60, 60};
    QColor accent_{32, 103, 224};
    QColor hoverBg_{0, 0, 0, 20};
};

// Floating bottom-center annotation toolbar for PDF ink mode.
class PdfInkToolbar final : public QFrame {
public:
    std::function<void(PdfInkOverlay::Tool)> onToolSelected;
    std::function<void()> onUndoRequested;
    std::function<void()> onRedoRequested;
    std::function<void()> onClearPageRequested;
    std::function<void()> onCloseRequested;

    explicit PdfInkToolbar(QWidget *host, PdfInkOverlay *overlay)
        : QFrame(host), host_(host), overlay_(overlay) {
        setObjectName(QStringLiteral("pdfInkFloatingBar"));
        setFrameShape(QFrame::NoFrame);
        setAttribute(Qt::WA_StyledBackground, true);

        auto *shadow = new QGraphicsDropShadowEffect(this);
        shadow->setBlurRadius(20);
        shadow->setOffset(0, 4);
        shadow->setColor(QColor(0, 0, 0, 48));
        setGraphicsEffect(shadow);

        auto *root = new QHBoxLayout(this);
        root->setContentsMargins(10, 6, 10, 6);
        root->setSpacing(6);

        auto makeToolBtn = [&](const QString &label, const QString &tip) {
            auto *btn = new QPushButton(label, this);
            btn->setObjectName(QStringLiteral("inkBarTool"));
            btn->setCheckable(true);
            btn->setCursor(Qt::PointingHandCursor);
            btn->setToolTip(tip);
            btn->setFixedHeight(26);
            return btn;
        };

        penBtn_ = makeToolBtn(QStringLiteral("钢笔"), QStringLiteral("钢笔 (P) — 按住 Shift 或停顿自动拉直"));
        highlighterBtn_ = makeToolBtn(QStringLiteral("荧光笔"), QStringLiteral("荧光笔 (H) — 按住 Shift 或停顿自动拉直"));
        eraserBtn_ = makeToolBtn(QStringLiteral("橡皮"), QStringLiteral("橡皮擦 (E)"));
        root->addWidget(penBtn_);
        root->addWidget(highlighterBtn_);
        root->addWidget(eraserBtn_);

        root->addWidget(makeDivider());

        // Context stack: page 0 = pen/highlighter color+width, page 1 = eraser mode+size
        contextStack_ = new QStackedWidget(this);
        contextStack_->setSizePolicy(QSizePolicy::Fixed, QSizePolicy::Fixed);

        // --- Draw context (colors + widths) ---
        auto *drawPage = new QWidget(contextStack_);
        auto *drawLayout = new QHBoxLayout(drawPage);
        drawLayout->setContentsMargins(0, 0, 0, 0);
        drawLayout->setSpacing(4);

        for (int i = 0; i < 5; ++i) {
            auto *sw = new PdfInkSwatchButton(penPresets_[i], false, drawPage);
            swatches_[i] = sw;
            drawLayout->addWidget(sw);
            connect(sw, &QPushButton::clicked, this, [this, i] { selectPresetColor(i); });
        }
        customSwatch_ = new PdfInkSwatchButton(QColor(), true, drawPage);
        customSwatch_->setToolTip(QStringLiteral("自定义颜色"));
        drawLayout->addWidget(customSwatch_);
        connect(customSwatch_, &QPushButton::clicked, this, [this] { pickCustomColor(); });

        drawLayout->addWidget(makeDivider(drawPage));

        const qreal dotRadii[3] = {2.2, 3.6, 5.2};
        const QString sizeTips[3] = {QStringLiteral("细"), QStringLiteral("中"), QStringLiteral("粗")};
        for (int i = 0; i < 3; ++i) {
            auto *sb = new PdfInkSizeButton(dotRadii[i], drawPage);
            sb->setToolTip(sizeTips[i]);
            sizeButtons_[i] = sb;
            drawLayout->addWidget(sb);
            connect(sb, &QPushButton::clicked, this, [this, i] { selectPresetWidth(i); });
        }

        widthSlider_ = new QSlider(Qt::Horizontal, drawPage);
        widthSlider_->setObjectName(QStringLiteral("inkBarSlider"));
        widthSlider_->setFixedWidth(68);
        widthSlider_->setToolTip(QStringLiteral("微调笔粗"));
        drawLayout->addWidget(widthSlider_);
        connect(widthSlider_, &QSlider::valueChanged, this, [this](int val) {
            if (syncing_) return;
            applySliderWidth(val);
        });

        // --- Eraser context ---
        auto *eraserPage = new QWidget(contextStack_);
        auto *eraserLayout = new QHBoxLayout(eraserPage);
        eraserLayout->setContentsMargins(0, 0, 0, 0);
        eraserLayout->setSpacing(4);

        strokeEraseBtn_ = makeToolBtn(QStringLiteral("整笔"), QStringLiteral("整笔擦除：碰到即删除整条笔画"));
        partialEraseBtn_ = makeToolBtn(QStringLiteral("局部"), QStringLiteral("局部擦除：仅擦除划过的片段"));
        eraserLayout->addWidget(strokeEraseBtn_);
        eraserLayout->addWidget(partialEraseBtn_);
        eraserLayout->addWidget(makeDivider(eraserPage));

        auto *sizeLabel = new QLabel(QStringLiteral("大小"), eraserPage);
        sizeLabel->setObjectName(QStringLiteral("inkBarMuted"));
        eraserLayout->addWidget(sizeLabel);

        eraserSlider_ = new QSlider(Qt::Horizontal, eraserPage);
        eraserSlider_->setObjectName(QStringLiteral("inkBarSlider"));
        eraserSlider_->setRange(5, 28);
        eraserSlider_->setFixedWidth(84);
        eraserSlider_->setToolTip(QStringLiteral("调整橡皮半径"));
        eraserLayout->addWidget(eraserSlider_);

        connect(strokeEraseBtn_, &QPushButton::clicked, this, [this] { setEraserMode(EraserMode::Stroke); });
        connect(partialEraseBtn_, &QPushButton::clicked, this, [this] { setEraserMode(EraserMode::Partial); });
        connect(eraserSlider_, &QSlider::valueChanged, this, [this](int val) {
            if (syncing_) return;
            overlay_->setEraserRadius(val);
            saveSettings();
        });

        contextStack_->addWidget(drawPage);
        contextStack_->addWidget(eraserPage);
        root->addWidget(contextStack_);

        root->addWidget(makeDivider());

        auto makeActionBtn = [&](const QString &label, const QString &tip) {
            auto *btn = new QPushButton(label, this);
            btn->setObjectName(QStringLiteral("inkBarAction"));
            btn->setCursor(Qt::PointingHandCursor);
            btn->setToolTip(tip);
            btn->setFixedHeight(26);
            return btn;
        };

        undoBtn_ = makeActionBtn(QStringLiteral("撤销"), QStringLiteral("撤销 (Ctrl+Z)"));
        redoBtn_ = makeActionBtn(QStringLiteral("重做"), QStringLiteral("重做 (Ctrl+Shift+Z)"));
        clearBtn_ = makeActionBtn(QStringLiteral("清空页"), QStringLiteral("清空当前页所有笔迹（可撤销）"));
        closeBtn_ = makeActionBtn(QStringLiteral("×"), QStringLiteral("退出手写模式 (Esc)"));
        closeBtn_->setFixedWidth(26);

        undoBtn_->setEnabled(false);
        redoBtn_->setEnabled(false);
        clearBtn_->setEnabled(false);

        root->addWidget(undoBtn_);
        root->addWidget(redoBtn_);
        root->addWidget(clearBtn_);
        root->addWidget(closeBtn_);

        connect(penBtn_, &QPushButton::clicked, this, [this] {
            if (onToolSelected) onToolSelected(PdfInkOverlay::Pen);
        });
        connect(highlighterBtn_, &QPushButton::clicked, this, [this] {
            if (onToolSelected) onToolSelected(PdfInkOverlay::Highlighter);
        });
        connect(eraserBtn_, &QPushButton::clicked, this, [this] {
            if (onToolSelected) onToolSelected(PdfInkOverlay::Eraser);
        });
        connect(undoBtn_, &QPushButton::clicked, this, [this] {
            if (onUndoRequested) onUndoRequested();
        });
        connect(redoBtn_, &QPushButton::clicked, this, [this] {
            if (onRedoRequested) onRedoRequested();
        });
        connect(clearBtn_, &QPushButton::clicked, this, [this] {
            if (onClearPageRequested) onClearPageRequested();
        });
        connect(closeBtn_, &QPushButton::clicked, this, [this] {
            if (onCloseRequested) onCloseRequested();
        });

        host_->installEventFilter(this);
        loadSettings();
        syncUiFromOverlay();
        hide();
    }

    void syncTool(PdfInkOverlay::Tool tool) {
        penBtn_->setChecked(tool == PdfInkOverlay::Pen);
        highlighterBtn_->setChecked(tool == PdfInkOverlay::Highlighter);
        eraserBtn_->setChecked(tool == PdfInkOverlay::Eraser);
        if (tool == PdfInkOverlay::Read) {
            hide();
            return;
        }
        syncUiFromOverlay();
        show();
        raise();
        reposition();
    }

    void setHistoryState(bool canUndo, bool canRedo, bool hasPageInk) {
        undoBtn_->setEnabled(canUndo);
        redoBtn_->setEnabled(canRedo);
        clearBtn_->setEnabled(hasPageInk);
    }

    void reposition() {
        if (!host_ || !isVisible()) return;
        adjustSize();
        const int margin = 16;
        const int x = qMax(8, (host_->width() - width()) / 2);
        const int y = qMax(8, host_->height() - height() - margin);
        move(x, y);
        raise();
    }

    void applyTheme(const ThemePalette &p) {
        if (auto *shadow = qobject_cast<QGraphicsDropShadowEffect *>(graphicsEffect())) {
            shadow->setColor(p.shadow);
        }
        const QColor swatchHover = p.isDark ? QColor(255, 255, 255, 26) : QColor(0, 0, 0, 16);
        for (auto *sw : swatches_) sw->setRingColors(p.accent, p.lineStrong, p.ink);
        customSwatch_->setRingColors(p.accent, p.lineStrong, p.ink);
        for (auto *sb : sizeButtons_) sb->setDotColors(p.ink, p.accent, swatchHover);

        setStyleSheet(QStringLiteral(
            "QFrame#pdfInkFloatingBar {"
            "  background: %1; border: 1px solid %2; border-radius: 0;"
            "}"
            "QFrame#inkBarDivider { background: %3; }"
            "QLabel#inkBarMuted { color: %5; font-size: 12px; }"
            "QPushButton#inkBarTool, QPushButton#inkBarAction {"
            "  background: transparent; color: %4; border: 1px solid transparent;"
            "  border-radius: 0; padding: 2px 8px; font-size: 12px;"
            "}"
            "QPushButton#inkBarTool:hover, QPushButton#inkBarAction:hover { background: %6; }"
            "QPushButton#inkBarTool:checked {"
            "  background: %7; color: %8; border-color: %7;"
            "}"
            "QPushButton#inkBarAction:disabled { color: %9; }"
            "QSlider#inkBarSlider::groove:horizontal {"
            "  height: 3px; background: %3; border-radius: 0;"
            "}"
            "QSlider#inkBarSlider::handle:horizontal {"
            "  width: 10px; height: 12px; margin: -5px 0; border-radius: 0;"
            "  background: %7; border: 1px solid %1;"
            "}")
            .arg(p.paper.name(),
                 p.lineStrong.name(),
                 p.line.name(),
                 p.ink.name(),
                 p.ink2.name(),
                 p.surface2.name(),
                 p.accent.name(),
                 p.onAccent.name(),
                 p.ink3.name()));
    }

protected:
    bool eventFilter(QObject *obj, QEvent *ev) override {
        if (obj == host_ && ev->type() == QEvent::Resize) {
            reposition();
        }
        return QFrame::eventFilter(obj, ev);
    }

private:
    static QFrame *makeDivider(QWidget *parent = nullptr) {
        auto *line = new QFrame(parent);
        line->setObjectName(QStringLiteral("inkBarDivider"));
        line->setFixedSize(1, 18);
        return line;
    }

    bool isHighlighterContext() const {
        return overlay_->tool() == PdfInkOverlay::Highlighter ||
               (overlay_->tool() == PdfInkOverlay::Read && overlay_->lastDrawTool() == PdfInkOverlay::Highlighter);
    }

    void selectPresetColor(int index) {
        if (isHighlighterContext()) {
            auto s = overlay_->highlighterStyle();
            s.color = highlighterPresets_[index];
            overlay_->setHighlighterStyle(s);
        } else {
            auto s = overlay_->penStyle();
            s.color = penPresets_[index];
            overlay_->setPenStyle(s);
        }
        saveSettings();
        syncUiFromOverlay();
    }

    void pickCustomColor() {
        const QColor initial = isHighlighterContext()
            ? (highlighterCustom_.isValid() ? highlighterCustom_ : overlay_->highlighterStyle().color)
            : (penCustom_.isValid() ? penCustom_ : overlay_->penStyle().color);
        const QColor chosen = QColorDialog::getColor(initial, window(), QStringLiteral("选择自定义颜色"));
        if (!chosen.isValid()) {
            syncUiFromOverlay();
            return;
        }
        if (isHighlighterContext()) {
            highlighterCustom_ = chosen;
            auto s = overlay_->highlighterStyle();
            s.color = chosen;
            overlay_->setHighlighterStyle(s);
        } else {
            penCustom_ = chosen;
            auto s = overlay_->penStyle();
            s.color = chosen;
            overlay_->setPenStyle(s);
        }
        saveSettings();
        syncUiFromOverlay();
    }

    void selectPresetWidth(int index) {
        if (isHighlighterContext()) {
            auto s = overlay_->highlighterStyle();
            s.baseWidth = highlighterWidths_[index];
            overlay_->setHighlighterStyle(s);
        } else {
            auto s = overlay_->penStyle();
            s.baseWidth = penWidths_[index];
            overlay_->setPenStyle(s);
        }
        saveSettings();
        syncUiFromOverlay();
    }

    void applySliderWidth(int val) {
        if (isHighlighterContext()) {
            auto s = overlay_->highlighterStyle();
            s.baseWidth = static_cast<qreal>(val);
            overlay_->setHighlighterStyle(s);
        } else {
            auto s = overlay_->penStyle();
            s.baseWidth = static_cast<qreal>(val) / 10.0;
            overlay_->setPenStyle(s);
        }
        saveSettings();
        syncWidthPresets();
    }

    void setEraserMode(EraserMode mode) {
        overlay_->setEraserMode(mode);
        syncUiFromOverlay();
    }

    void syncWidthPresets() {
        const bool hi = isHighlighterContext();
        const qreal w = hi ? overlay_->highlighterStyle().baseWidth : overlay_->penStyle().baseWidth;
        const auto &presets = hi ? highlighterWidths_ : penWidths_;
        for (int i = 0; i < 3; ++i) {
            sizeButtons_[i]->setChecked(std::abs(w - presets[i]) < (hi ? 0.6 : 0.15));
        }
        widthSlider_->setToolTip(QStringLiteral("笔粗：%1 pt").arg(w, 0, 'f', hi ? 0 : 1));
    }

    void syncUiFromOverlay() {
        syncing_ = true;
        if (overlay_->tool() == PdfInkOverlay::Eraser) {
            contextStack_->setCurrentIndex(1);
            strokeEraseBtn_->setChecked(overlay_->eraserMode() == EraserMode::Stroke);
            partialEraseBtn_->setChecked(overlay_->eraserMode() == EraserMode::Partial);
            eraserSlider_->setValue(qRound(overlay_->eraserRadius()));
        } else {
            contextStack_->setCurrentIndex(0);
            const bool hi = isHighlighterContext();
            const auto &presets = hi ? highlighterPresets_ : penPresets_;
            const QColor cur = hi ? overlay_->highlighterStyle().color : overlay_->penStyle().color;
            const QColor custom = hi ? highlighterCustom_ : penCustom_;

            bool matchedPreset = false;
            for (int i = 0; i < 5; ++i) {
                swatches_[i]->setColor(presets[i]);
                const bool same = (cur == presets[i]);
                swatches_[i]->setChecked(same);
                if (same) matchedPreset = true;
            }
            customSwatch_->setColor(custom);
            customSwatch_->setChecked(!matchedPreset && cur.isValid());
            if (!matchedPreset && cur.isValid()) customSwatch_->setColor(cur);

            if (hi) {
                widthSlider_->setRange(6, 36);
                widthSlider_->setValue(qRound(overlay_->highlighterStyle().baseWidth));
            } else {
                widthSlider_->setRange(6, 60);
                widthSlider_->setValue(qRound(overlay_->penStyle().baseWidth * 10.0));
            }
            syncWidthPresets();
        }
        syncing_ = false;
        reposition();
    }

    void loadSettings() {
        QSettings s(QStringLiteral("readtrail"), QStringLiteral("desktop"));
        auto pen = InkStyle::defaultPen();
        if (const QColor c(s.value(QStringLiteral("pdfInk/penColor")).toString()); c.isValid()) pen.color = c;
        if (s.contains(QStringLiteral("pdfInk/penWidth"))) pen.baseWidth = qBound<qreal>(0.6, s.value(QStringLiteral("pdfInk/penWidth")).toDouble(), 6.0);
        overlay_->setPenStyle(pen);

        auto hi = InkStyle::defaultHighlighter();
        if (const QColor c(s.value(QStringLiteral("pdfInk/highlighterColor")).toString()); c.isValid()) hi.color = c;
        if (s.contains(QStringLiteral("pdfInk/highlighterWidth"))) hi.baseWidth = qBound<qreal>(6.0, s.value(QStringLiteral("pdfInk/highlighterWidth")).toDouble(), 36.0);
        overlay_->setHighlighterStyle(hi);

        if (const QColor c(s.value(QStringLiteral("pdfInk/penCustomColor")).toString()); c.isValid()) penCustom_ = c;
        if (const QColor c(s.value(QStringLiteral("pdfInk/highlighterCustomColor")).toString()); c.isValid()) highlighterCustom_ = c;

        if (s.contains(QStringLiteral("pdfInk/eraserRadius"))) {
            overlay_->setEraserRadius(s.value(QStringLiteral("pdfInk/eraserRadius")).toDouble());
        }
        const QString lastTool = s.value(QStringLiteral("pdfInk/lastDrawTool")).toString();
        overlay_->setLastDrawTool(lastTool == QStringLiteral("highlighter") ? PdfInkOverlay::Highlighter : PdfInkOverlay::Pen);
    }

    void saveSettings() const {
        QSettings s(QStringLiteral("readtrail"), QStringLiteral("desktop"));
        s.setValue(QStringLiteral("pdfInk/penColor"), overlay_->penStyle().color.name(QColor::HexRgb));
        s.setValue(QStringLiteral("pdfInk/penWidth"), overlay_->penStyle().baseWidth);
        s.setValue(QStringLiteral("pdfInk/highlighterColor"), overlay_->highlighterStyle().color.name(QColor::HexRgb));
        s.setValue(QStringLiteral("pdfInk/highlighterWidth"), overlay_->highlighterStyle().baseWidth);
        if (penCustom_.isValid()) s.setValue(QStringLiteral("pdfInk/penCustomColor"), penCustom_.name(QColor::HexRgb));
        if (highlighterCustom_.isValid()) s.setValue(QStringLiteral("pdfInk/highlighterCustomColor"), highlighterCustom_.name(QColor::HexRgb));
        s.setValue(QStringLiteral("pdfInk/eraserRadius"), overlay_->eraserRadius());
        s.setValue(QStringLiteral("pdfInk/lastDrawTool"), overlay_->lastDrawTool() == PdfInkOverlay::Highlighter ? QStringLiteral("highlighter") : QStringLiteral("pen"));
    }

    QWidget *host_ = nullptr;
    PdfInkOverlay *overlay_ = nullptr;
    bool syncing_ = false;

    std::array<QColor, 5> penPresets_{
        QColor(34, 37, 42),    // 墨黑
        QColor(32, 103, 224),  // 钴蓝
        QColor(209, 59, 59),   // 批注红
        QColor(37, 122, 75),   // 森绿
        QColor(200, 109, 40)   // 橙褐
    };
    std::array<QColor, 5> highlighterPresets_{
        QColor(245, 216, 66),  // 暖黄
        QColor(123, 216, 143), // 嫩绿
        QColor(110, 193, 245), // 天蓝
        QColor(245, 142, 168), // 珊瑚粉
        QColor(191, 163, 247)  // 淡紫
    };
    std::array<qreal, 3> penWidths_{1.0, 1.8, 3.0};
    std::array<qreal, 3> highlighterWidths_{10.0, 16.0, 24.0};

    QColor penCustom_;
    QColor highlighterCustom_;

    QPushButton *penBtn_ = nullptr;
    QPushButton *highlighterBtn_ = nullptr;
    QPushButton *eraserBtn_ = nullptr;
    QStackedWidget *contextStack_ = nullptr;
    std::array<PdfInkSwatchButton *, 5> swatches_{};
    PdfInkSwatchButton *customSwatch_ = nullptr;
    std::array<PdfInkSizeButton *, 3> sizeButtons_{};
    QSlider *widthSlider_ = nullptr;
    QPushButton *strokeEraseBtn_ = nullptr;
    QPushButton *partialEraseBtn_ = nullptr;
    QSlider *eraserSlider_ = nullptr;
    QPushButton *undoBtn_ = nullptr;
    QPushButton *redoBtn_ = nullptr;
    QPushButton *clearBtn_ = nullptr;
    QPushButton *closeBtn_ = nullptr;
};

} // namespace readtrail
