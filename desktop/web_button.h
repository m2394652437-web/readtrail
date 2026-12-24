#pragma once

#include "shelf_bridge.h"
#include <QPainter>
#include <QVariantAnimation>
#include <QPushButton>
#include <cmath>

namespace readtrail {

class WebButton : public QPushButton {
public:
    explicit WebButton(QWidget *parent = nullptr) : WebButton(QString{}, parent) {}
    explicit WebButton(const QString &text, QWidget *parent = nullptr) : QPushButton(text, parent) {
        fade.setDuration(140);
        connect(&fade, &QVariantAnimation::valueChanged, this, [this] { update(); });
        setCursor(Qt::PointingHandCursor);
    }

    static void setTheme(const ThemePalette &theme) { theme_ = theme; }

    QSize sizeHint() const override {
        if (usesLocalStyle()) return QPushButton::sizeHint();
        const bool heading = objectName() == "shelfTitleButton";
        const bool brand = objectName().endsWith("BrandButton");
        const qreal px = font().pixelSize() > 0 ? font().pixelSize() : 15;
        const qreal line = heading ? px * 1.2 : (brand ? px : px * 1.35);
        const qreal paddingX = heading ? 6 : (brand ? 8.25 : (isTop() ? 10.5 : 11.25));
        const qreal paddingY = heading ? 2 : (isTop() || brand ? 6 : 6.75);
        return QSize(int(std::ceil(fontMetrics().horizontalAdvance(text()) + 2 * paddingX + 2 + (showsMenuArrow() ? 12 : 0))),
                     int(std::ceil(line + 2 * paddingY + 2)));
    }
    QSize minimumSizeHint() const override { return sizeHint(); }

protected:
    void enterEvent(QEnterEvent *event) override {
        QPushButton::enterEvent(event);
        animateHover(1.);
    }
    void leaveEvent(QEvent *event) override {
        QPushButton::leaveEvent(event);
        animateHover(0.);
    }

    void paintEvent(QPaintEvent *event) override {
        // Color swatches, history cells and the embedded PDF.js toolbar have
        // their own web counterparts, so retain their explicit compact styling.
        if (usesLocalStyle()) { QPushButton::paintEvent(event); return; }
        const auto &p = theme_;
        const bool top = isTop();
        const bool plain = top || objectName().endsWith("BrandButton") ||
                           objectName() == "shelfTitleButton" || objectName() == "aiCollapseBtn";
        const bool primary = objectName() == "importButton" || objectName() == "primaryBtn";
        const auto hover = isEnabled() ? fade.currentValue().toDouble() : 0.;
        QColor bg = plain ? QColor(Qt::transparent) : p.surface;
        QColor fg = top ? p.ink2 : p.ink;
        QColor border = plain ? QColor(Qt::transparent) : p.lineStrong;
        if (primary) { bg = p.accent; fg = p.onAccent; border = bg; }
        else if (isChecked()) {
            bg = p.isDark ? QColor("#2d3b30") : QColor("#e3ebe1");
            fg = p.accentInk;
        }
        if (!isEnabled() && !plain) bg = p.surface;
        QPainter painter(this);
        if (!isEnabled() && objectName() != "shelfBrandButton") painter.setOpacity(0.45);
        painter.fillRect(rect(), bg);
        if (hover > 0) {
            painter.setOpacity(hover);
            painter.fillRect(rect(), primary ? p.accentInk : p.surface2);
            painter.setOpacity(1);
        }
        painter.setPen(QPen(border, 1));
        painter.drawRect(rect().adjusted(0, 0, -1, -1));
        painter.setFont(font());
        painter.setPen(fg);
        QRect textRect = rect().adjusted(8, 0, showsMenuArrow() ? -20 : -8, 0);
        painter.drawText(textRect, Qt::AlignVCenter | (objectName() == "aiCollapseBtn" ? Qt::AlignLeft : Qt::AlignHCenter) | Qt::TextShowMnemonic, text());
        if (showsMenuArrow()) painter.drawText(QRect(width() - 18, 0, 14, height()), Qt::AlignCenter, QStringLiteral("▾"));
        if (hasFocus()) {
            // Inset focus ring stays inside the QWidget paint clip.
            painter.setPen(QPen(p.accent, 2));
            painter.setBrush(Qt::NoBrush);
            painter.drawRect(rect().adjusted(2, 2, -3, -3));
        }
    }

private:
    QVariantAnimation fade;
    void animateHover(double target) {
        if (usesLocalStyle()) return;
        fade.stop();
        fade.setStartValue(fade.currentValue().toDouble());
        fade.setEndValue(target);
        fade.start();
    }
    bool showsMenuArrow() const { return menu() && objectName() != "shelfMoreButton"; }
    bool isTop() const { return objectName() == "textTopBtn"; }
    bool usesLocalStyle() const {
        return !styleSheet().isEmpty() ||
               (objectName().startsWith("pdf") && objectName() != "pdfBrandButton");
    }
    inline static ThemePalette theme_ = themePalette(false);
};

class ReaderBrand final : public WebButton {
public:
    static constexpr int leftInset = 12;
    static constexpr int topInset = 8;

    explicit ReaderBrand(QWidget *parent)
        : WebButton(QStringLiteral("阅迹"), parent) {
        QFont brandFont(QStringLiteral("Noto Serif CJK SC"));
        brandFont.setPixelSize(20);
        brandFont.setLetterSpacing(QFont::AbsoluteSpacing, 1.56);
        brandFont.setWeight(QFont::DemiBold);
        setFont(brandFont);
        setFixedSize(64, 32);
    }
};

} // namespace readtrail
