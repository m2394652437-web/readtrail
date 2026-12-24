#pragma once
#include "word_voice.h"

#include "shelf_bridge.h"
#include "vocab_store.h"
#include <QAbstractItemView>
#include <QButtonGroup>
#include <QCheckBox>
#include <QComboBox>
#include <QDialog>
#include <QFile>
#include <QFileDialog>
#include <QFontMetrics>
#include <QFrame>
#include <QHBoxLayout>
#include <QKeySequence>
#include <QLabel>
#include <QLineEdit>
#include <QListWidget>
#include <QMessageBox>
#include <QPainter>
#include <QPainterPath>
#include <QPlainTextEdit>
#include <QProgressBar>
#include <QPushButton>
#include <QShortcut>
#include <QSplitter>
#include <QStyle>
#include <QStyledItemDelegate>
#include <QVBoxLayout>
#include <QWidget>
#include <algorithm>
#include <functional>

namespace readtrail {

inline QString vocabDialogStyle(const ThemePalette &p) {
    const QString dangerHover = p.isDark ? QStringLiteral("#4a2626") : QStringLiteral("#f9e5e4");
    const QString dangerInk = p.isDark ? QStringLiteral("#f09b98") : QStringLiteral("#a3302b");
    const QString dangerBorder = p.isDark ? QStringLiteral("#6b3634") : QStringLiteral("#e5bcbc");
    const QString accentSoft = p.isDark
        ? QStringLiteral("rgba(145, 199, 172, 0.16)")
        : QStringLiteral("rgba(33, 89, 64, 0.10)");
    const QString accentSoftStrong = p.isDark
        ? QStringLiteral("rgba(145, 199, 172, 0.24)")
        : QStringLiteral("rgba(33, 89, 64, 0.15)");
    const QString scrollThumb = p.isDark ? QStringLiteral("rgba(238, 233, 222, 0.18)")
                                         : QStringLiteral("rgba(36, 42, 38, 0.16)");
    const QString scrollThumbHover = p.isDark ? QStringLiteral("rgba(238, 233, 222, 0.30)")
                                              : QStringLiteral("rgba(36, 42, 38, 0.28)");

    return QStringLiteral(
        "QDialog { background: %1; color: %7; }"
        "QWidget#vocabBody, QWidget#vocabListPane, QWidget#vocabDetailPane { background: transparent; color: %7; }"
        "QFrame#vocabDetailCard {"
        "  background: %3; border: 1px solid %5; border-radius: 0;"
        "}"
        "QFrame#vocabListCard {"
        "  background: %3; border: 1px solid %5; border-radius: 0;"
        "}"
        "QFrame#vocabHeaderBar {"
        "  background: %1; border-bottom: 1px solid %5;"
        "}"
        "QFrame#vocabFooterBar {"
        "  background: %1; border-top: 1px solid %5;"
        "}"
        "QFrame#vocabSegmented {"
        "  background: %2; border: 1px solid %5; border-radius: 0;"
        "}"
        "QFrame#vocabDivider { background: %5; max-height: 1px; min-height: 1px; border: none; }"
        "QLabel { color: %7; background: transparent; }"
        "QLabel#vocabTitle { font-size: 18px; font-weight: 700; color: %7; letter-spacing: 0.2px; }"
        "QLabel#vocabStatPill {"
        "  font-size: 12px; color: %8; background: %2; border: 1px solid %5;"
        "  border-radius: 0; padding: 2px 9px;"
        "}"
        "QLabel#vocabStatAccent {"
        "  font-size: 12px; font-weight: 600; color: %12; background: %16;"
        "  border-radius: 0; padding: 2px 9px;"
        "}"
        "QLabel#vocabSectionLabel {"
        "  font-size: 11px; font-weight: 600; color: %8; padding-top: 2px;"
        "}"
        "QLabel#vocabMuted { font-size: 12px; color: %8; }"
        "QLabel#vocabHint { font-size: 12px; color: %9; }"
        "QLabel#vocabSourcePill {"
        "  font-size: 12px; color: %8; background: %2; border: 1px solid %5;"
        "  border-radius: 0; padding: 4px 10px;"
        "}"
        "QLabel#vocabDirtyBadge {"
        "  font-size: 11px; font-weight: 600; color: %12; background: %16;"
        "  border-radius: 0; padding: 2px 8px;"
        "}"
        "QLabel#vocabQuote {"
        "  border-left: 3px solid %10; padding: 6px 12px; color: %8;"
        "  background: %2; border-radius: 0;"
        "}"
        "QLabel#vocabEmptyTitle { font-size: 14px; font-weight: 600; color: %8; }"
        "QLabel#vocabEmptySub { font-size: 12px; color: %9; }"
        "QProgressBar#vocabProgress {"
        "  background: %2; border: none; border-radius: 0; min-height: 6px; max-height: 6px;"
        "}"
        "QProgressBar#vocabProgress::chunk { background: %10; border-radius: 0; }"
        "QLineEdit, QPlainTextEdit, QComboBox {"
        "  background: %3; color: %7; border: 1px solid %6; border-radius: 0;"
        "  padding: 7px 10px; selection-background-color: %10; selection-color: %11;"
        "}"
        "QLineEdit:hover, QPlainTextEdit:hover, QComboBox:hover { border-color: %9; }"
        "QLineEdit:focus, QPlainTextEdit:focus, QComboBox:focus { border-color: %10; }"
        "QLineEdit:disabled, QPlainTextEdit:disabled { background: %2; color: %9; border-color: %5; }"
        "QLineEdit#vocabSearch {"
        "  background: %3; border: 1px solid %5; border-radius: 0; padding: 7px 12px; font-size: 13px;"
        "}"
        "QLineEdit#vocabSearch:focus { border-color: %10; }"
        "QLineEdit#vocabTermEdit {"
        "  font-size: 18px; font-weight: 700; padding: 6px 10px; border: 1px solid transparent;"
        "  background: transparent; border-radius: 0;"
        "}"
        "QLineEdit#vocabTermEdit:hover { background: %2; border-color: %5; }"
        "QLineEdit#vocabTermEdit:focus { background: %3; border-color: %10; }"
        "QLineEdit#vocabTermEdit:disabled { background: transparent; border-color: transparent; color: %9; }"
        "QPlainTextEdit#vocabDefEdit {"
        "  background: %1; border: 1px solid %5; border-radius: 0; padding: 9px 11px; font-size: 13px;"
        "}"
        "QPlainTextEdit#vocabDefEdit:focus { background: %3; border-color: %10; }"
        "QPlainTextEdit#vocabCtxEdit {"
        "  background: %2; border: 1px solid %5; border-left: 3px solid %10;"
        "  border-radius: 0;"
        "  padding: 8px 11px; font-size: 13px; color: %8;"
        "}"
        "QPlainTextEdit#vocabCtxEdit:focus { background: %3; border-color: %10; border-left: 3px solid %10; color: %7; }"
        "QComboBox {"
        "  combobox-popup: 0; padding: 6px 28px 6px 10px; background: %3; border: 1px solid %5;"
        "  border-radius: 0; font-size: 13px;"
        "}"
        "QComboBox:hover { border-color: %6; }"
        "QComboBox::drop-down { subcontrol-origin: padding; subcontrol-position: center right; width: 24px; border: none; }"
        "QComboBox::down-arrow { width: 10px; height: 10px; }"
        "QComboBox QFrame { background: %3; border: 1px solid %6; border-radius: 0; padding: 2px; }"
        "QComboBox QAbstractItemView {"
        "  background: %3; color: %7; selection-background-color: %16;"
        "  selection-color: %12; padding: 2px; margin: 0; outline: none; border: none;"
        "}"
        "QComboBox QAbstractItemView::item { padding: 6px 10px; border-radius: 0; }"
        "QListWidget#vocabList {"
        "  background: transparent; color: %7; border: none; outline: none;"
        "  padding: 6px;"
        "}"
        "QListWidget#vocabList::item { background: transparent; border: none; }"
        "QPushButton {"
        "  background: %3; color: %7; border: 1px solid %6; border-radius: 0;"
        "  padding: 6px 14px; font-size: 13px; font-weight: 500;"
        "}"
        "QPushButton:hover { background: %4; border-color: %9; }"
        "QPushButton:pressed { background: %2; }"
        "QPushButton:disabled { color: %9; border-color: %5; background: %2; }"
        "QPushButton#primaryBtn {"
        "  background: %10; color: %11; border: 1px solid %10; font-weight: 600;"
        "}"
        "QPushButton#primaryBtn:hover { background: %12; border-color: %12; }"
        "QPushButton#primaryBtn:disabled { background: %4; color: %9; border-color: %5; }"
        "QPushButton#ghostBtn {"
        "  background: transparent; color: %8; border: 1px solid %5; padding: 5px 11px; font-size: 12px;"
        "}"
        "QPushButton#ghostBtn:hover { background: %4; color: %7; border-color: %6; }"
        "QPushButton#ghostBtn:disabled { color: %9; border-color: %5; background: transparent; }"
        "QPushButton#vocabJumpBtn {"
        "  background: %16; color: %12; border: 1px solid transparent; border-radius: 0;"
        "  padding: 4px 10px; font-size: 12px; font-weight: 600;"
        "}"
        "QPushButton#vocabJumpBtn:hover { background: %17; }"
        "QPushButton#vocabJumpBtn:disabled { background: transparent; color: %9; border-color: %5; }"
        "QPushButton#dangerBtn {"
        "  color: %14; border: 1px solid transparent; background: transparent; font-size: 13px;"
        "}"
        "QPushButton#dangerBtn:hover { background: %15; border-color: %13; }"
        "QPushButton#dangerBtn:disabled { color: %9; background: transparent; border-color: transparent; }"
        "QPushButton#segBtn {"
        "  background: transparent; color: %8; border: none; border-radius: 0;"
        "  padding: 4px 12px; font-size: 12px; font-weight: 500;"
        "}"
        "QPushButton#segBtn:hover { color: %7; background: %4; }"
        "QPushButton#segBtn:checked {"
        "  background: %3; color: %12; font-weight: 600; border: 1px solid %5;"
        "}"
        "QCheckBox#vocabMasteredCheck {"
        "  color: %8; spacing: 6px; padding: 5px 11px; border-radius: 0;"
        "  background: %2; border: 1px solid %5; font-size: 12px; font-weight: 600;"
        "}"
        "QCheckBox#vocabMasteredCheck:hover { border-color: %10; color: %7; }"
        "QCheckBox#vocabMasteredCheck:checked {"
        "  background: %16; border-color: %10; color: %12;"
        "}"
        "QCheckBox#vocabMasteredCheck:disabled { color: %9; border-color: %5; background: %2; }"
        "QCheckBox#vocabMasteredCheck::indicator { width: 13px; height: 13px; border-radius: 0; "
        "  border: 1.5px solid %9; background: transparent; }"
        "QCheckBox#vocabMasteredCheck::indicator:checked { background: %10; border-color: %10; }"
        "QSplitter::handle { background: transparent; width: 12px; }"
        "QScrollBar:vertical { background: transparent; width: 8px; margin: 2px 1px; }"
        "QScrollBar::handle:vertical { background: %18; min-height: 28px; border-radius: 0; }"
        "QScrollBar::handle:vertical:hover { background: %19; }"
        "QScrollBar::add-line:vertical, QScrollBar::sub-line:vertical, "
        "QScrollBar::add-page:vertical, QScrollBar::sub-page:vertical { background: none; height: 0; }"
        "QScrollBar:horizontal { background: transparent; height: 8px; margin: 1px 2px; }"
        "QScrollBar::handle:horizontal { background: %18; min-width: 28px; border-radius: 0; }"
        "QScrollBar::handle:horizontal:hover { background: %19; }"
        "QScrollBar::add-line:horizontal, QScrollBar::sub-line:horizontal, "
        "QScrollBar::add-page:horizontal, QScrollBar::sub-page:horizontal { background: none; width: 0; }")
        .arg(p.bg.name(),
             p.paper.name(),
             p.surface.name(),
             p.surface2.name(),
             p.line.name(),
             p.lineStrong.name(),
             p.ink.name(),
             p.ink2.name(),
             p.ink3.name(),
             p.accent.name(),
             p.onAccent.name(),
             p.accentInk.name(),
             dangerBorder,
             dangerInk,
             dangerHover,
             accentSoft,
             accentSoftStrong,
             scrollThumb,
             scrollThumbHover);
}

class VocabItemDelegate : public QStyledItemDelegate {
public:
    enum Roles {
        EntryIdRole = Qt::UserRole,
        TermRole = Qt::UserRole + 1,
        DefinitionRole = Qt::UserRole + 2,
        BookTitleRole = Qt::UserRole + 3,
        MasteredRole = Qt::UserRole + 4,
    };

    explicit VocabItemDelegate(const ThemePalette &palette, QObject *parent = nullptr)
        : QStyledItemDelegate(parent), p_(palette) {}

    QSize sizeHint(const QStyleOptionViewItem &option, const QModelIndex &index) const override {
        const QString book = index.data(BookTitleRole).toString();
        const int h = book.isEmpty() ? 64 : 80;
        return QSize(option.rect.width(), h);
    }

    void paint(QPainter *painter, const QStyleOptionViewItem &option,
               const QModelIndex &index) const override {
        painter->save();
        painter->setRenderHint(QPainter::Antialiasing, true);

        const QRectF outer = option.rect;
        const QRectF card = outer.adjusted(2, 2, -2, -3);
        const bool selected = (option.state & QStyle::State_Selected);
        const bool hovered = (option.state & QStyle::State_MouseOver);

        if (selected) {
            QColor bg = p_.accent;
            bg.setAlphaF(p_.isDark ? 0.17 : 0.09);
            painter->setBrush(bg);
            QColor border = p_.accent;
            border.setAlphaF(p_.isDark ? 0.45 : 0.30);
            painter->setPen(QPen(border, 1.0));
            painter->drawRect(card);

            // Subtle left accent bar
            const QRectF bar(card.left() + 3.0, card.top() + 12.0, 3.0, card.height() - 24.0);
            painter->setPen(Qt::NoPen);
            painter->setBrush(p_.accent);
            painter->drawRect(bar);
        } else if (hovered) {
            painter->setBrush(p_.surface2);
            painter->setPen(Qt::NoPen);
            painter->drawRect(card);
        }

        const QString term = index.data(TermRole).toString();
        const QString defRaw = index.data(DefinitionRole).toString().simplified();
        const QString book = index.data(BookTitleRole).toString();
        const bool mastered = index.data(MasteredRole).toBool();

        const qreal textLeft = card.left() + 14.0;
        const qreal badgeSize = 16.0;
        const qreal badgeRight = card.right() - 12.0;
        const qreal textRight = badgeRight - badgeSize - 8.0;
        const qreal textWidth = std::max<qreal>(40.0, textRight - textLeft);

        // Term line
        QFont termFont = option.font;
        termFont.setPixelSize(14);
        termFont.setWeight(QFont::DemiBold);
        painter->setFont(termFont);
        painter->setPen(selected ? p_.accentInk : p_.ink);
        const QString termElided = QFontMetrics(termFont).elidedText(term, Qt::ElideRight, int(textWidth));
        const QRectF termRect(textLeft, card.top() + 10.0, textWidth, 20.0);
        painter->drawText(termRect, Qt::AlignLeft | Qt::AlignVCenter, termElided);

        // Mastery badge on right
        const QRectF badgeRect(badgeRight - badgeSize, card.top() + 12.0, badgeSize, badgeSize);
        if (mastered) {
            painter->setBrush(p_.accent);
            painter->setPen(Qt::NoPen);
            painter->drawRect(badgeRect);
            QPainterPath check;
            check.moveTo(badgeRect.left() + 4.3, badgeRect.center().y() + 0.3);
            check.lineTo(badgeRect.left() + 6.9, badgeRect.center().y() + 2.9);
            check.lineTo(badgeRect.right() - 4.0, badgeRect.center().y() - 2.6);
            painter->setBrush(Qt::NoBrush);
            painter->setPen(QPen(p_.onAccent, 1.6, Qt::SolidLine, Qt::RoundCap, Qt::RoundJoin));
            painter->drawPath(check);
        } else {
            QColor ring = p_.lineStrong;
            painter->setBrush(Qt::NoBrush);
            painter->setPen(QPen(ring, 1.4));
            painter->drawRect(badgeRect.adjusted(1.5, 1.5, -1.5, -1.5));
        }

        // Definition preview line
        QFont defFont = option.font;
        defFont.setPixelSize(12);
        defFont.setWeight(QFont::Normal);
        defFont.setItalic(defRaw.isEmpty());
        painter->setFont(defFont);
        painter->setPen(defRaw.isEmpty() ? p_.ink3 : p_.ink2);
        const QString defText = defRaw.isEmpty() ? QStringLiteral("暂无释义") : defRaw;
        const QString defElided = QFontMetrics(defFont).elidedText(defText, Qt::ElideRight, int(card.width() - 28.0));
        const QRectF defRect(textLeft, card.top() + 32.0, card.width() - 28.0, 18.0);
        painter->drawText(defRect, Qt::AlignLeft | Qt::AlignVCenter, defElided);

        // Optional book pill row
        if (!book.isEmpty()) {
            QFont metaFont = option.font;
            metaFont.setPixelSize(11);
            painter->setFont(metaFont);
            const QFontMetrics mf(metaFont);
            const qreal maxPillText = std::max<qreal>(40.0, card.width() - 44.0);
            const QString bookElided = mf.elidedText(book, Qt::ElideRight, int(maxPillText));
            const qreal pillW = std::min<qreal>(card.width() - 28.0, mf.horizontalAdvance(bookElided) + 14.0);
            const QRectF pillRect(textLeft, card.top() + 53.0, pillW, 18.0);
            painter->setBrush(selected ? p_.surface : p_.paper);
            painter->setPen(QPen(p_.line, 1.0));
            painter->drawRect(pillRect);
            painter->setPen(p_.ink3);
            painter->drawText(pillRect.adjusted(7.0, 0, -7.0, 0), Qt::AlignLeft | Qt::AlignVCenter, bookElided);
        }

        // Subtle separator between unselected items
        if (!selected && !hovered) {
            painter->setPen(QPen(p_.line, 0.8));
            const qreal y = outer.bottom() - 0.5;
            painter->drawLine(QPointF(card.left() + 14.0, y), QPointF(card.right() - 14.0, y));
        }

        painter->restore();
    }

private:
    ThemePalette p_;
};

class VocabDialog : public QDialog {
public:
    using JumpCallback = std::function<void(const QString &bookId, int blockIndex, int docStart)>;

    explicit VocabDialog(VocabStore &store, const QString &initialBookId = {},
                         QWidget *parent = nullptr, JumpCallback onJump = {},
                         const ThemePalette &palette = themePalette(false))
        : QDialog(parent), store_(store), onJump_(std::move(onJump)), palette_(palette) {
        setObjectName(QStringLiteral("vocabDialog"));
        setWindowTitle(QStringLiteral("单词本"));
        resize(900, 620);
        setMinimumSize(720, 480);
        setStyleSheet(vocabDialogStyle(palette_));

        auto *outer = new QVBoxLayout(this);
        outer->setContentsMargins(0, 0, 0, 0);
        outer->setSpacing(0);

        // --- Header bar ---
        auto *header = new QFrame(this);
        header->setObjectName(QStringLiteral("vocabHeaderBar"));
        auto *headerLayout = new QHBoxLayout(header);
        headerLayout->setContentsMargins(20, 14, 20, 12);
        headerLayout->setSpacing(12);

        auto *titleBlock = new QVBoxLayout();
        titleBlock->setSpacing(4);
        auto *titleRow = new QHBoxLayout();
        titleRow->setSpacing(10);
        auto *titleLabel = new QLabel(QStringLiteral("单词本"), header);
        titleLabel->setObjectName(QStringLiteral("vocabTitle"));
        totalStatLabel_ = new QLabel(header);
        totalStatLabel_->setObjectName(QStringLiteral("vocabStatPill"));
        masteredStatLabel_ = new QLabel(header);
        masteredStatLabel_->setObjectName(QStringLiteral("vocabStatAccent"));
        titleRow->addWidget(titleLabel);
        titleRow->addWidget(totalStatLabel_);
        titleRow->addWidget(masteredStatLabel_);
        titleRow->addStretch(1);

        auto *progressRow = new QHBoxLayout();
        progressRow->setSpacing(8);
        progressBar_ = new QProgressBar(header);
        progressBar_->setObjectName(QStringLiteral("vocabProgress"));
        progressBar_->setTextVisible(false);
        progressBar_->setFixedWidth(180);
        progressTextLabel_ = new QLabel(header);
        progressTextLabel_->setObjectName(QStringLiteral("vocabHint"));
        progressRow->addWidget(progressBar_);
        progressRow->addWidget(progressTextLabel_);
        progressRow->addStretch(1);

        titleBlock->addLayout(titleRow);
        titleBlock->addLayout(progressRow);
        headerLayout->addLayout(titleBlock, 1);

        // Book filter dropdown in header
        bookFilter_ = new QComboBox(header);
        bookFilter_->setObjectName(QStringLiteral("vocabBookFilter"));
        bookFilter_->setMinimumWidth(180);
        bookFilter_->setMaximumWidth(260);
        headerLayout->addWidget(bookFilter_);

        outer->addWidget(header);

        // --- Body ---
        auto *body = new QWidget(this);
        body->setObjectName(QStringLiteral("vocabBody"));
        auto *bodyLayout = new QVBoxLayout(body);
        bodyLayout->setContentsMargins(20, 14, 20, 14);
        bodyLayout->setSpacing(12);

        // Filter toolbar
        auto *filterRow = new QHBoxLayout();
        filterRow->setSpacing(10);
        searchEdit_ = new QLineEdit(body);
        searchEdit_->setObjectName(QStringLiteral("vocabSearch"));
        searchEdit_->setPlaceholderText(QStringLiteral("搜索单词、释义、例句或书名…  (Ctrl+F)"));
        searchEdit_->setClearButtonEnabled(true);

        // Segmented mastery filter
        auto *segFrame = new QFrame(body);
        segFrame->setObjectName(QStringLiteral("vocabSegmented"));
        auto *segLayout = new QHBoxLayout(segFrame);
        segLayout->setContentsMargins(3, 3, 3, 3);
        segLayout->setSpacing(2);
        masteryGroup_ = new QButtonGroup(this);
        masteryGroup_->setExclusive(true);

        auto addSegBtn = [&](const QString &label, int value, const QString &objName = {}) {
            auto *btn = new QPushButton(label, segFrame);
            btn->setObjectName(objName.isEmpty() ? QStringLiteral("segBtn") : objName);
            btn->setCheckable(true);
            btn->setCursor(Qt::PointingHandCursor);
            masteryGroup_->addButton(btn, value);
            segLayout->addWidget(btn);
            return btn;
        };
        auto *allBtn = addSegBtn(QStringLiteral("全部"), -1);
        addSegBtn(QStringLiteral("学习中"), 0);
        addSegBtn(QStringLiteral("已掌握"), 1);
        allBtn->setChecked(true);

        countLabel_ = new QLabel(body);
        countLabel_->setObjectName(QStringLiteral("vocabHint"));

        filterRow->addWidget(searchEdit_, 1);
        filterRow->addWidget(segFrame);
        filterRow->addWidget(countLabel_);
        bodyLayout->addLayout(filterRow);

        // --- Main split view ---
        auto *splitter = new QSplitter(Qt::Horizontal, body);
        splitter->setChildrenCollapsible(false);

        // Left card: list + empty state
        auto *listCard = new QFrame(splitter);
        listCard->setObjectName(QStringLiteral("vocabListCard"));
        listCard->setMinimumWidth(270);
        auto *listCardLayout = new QVBoxLayout(listCard);
        listCardLayout->setContentsMargins(0, 0, 0, 0);
        listCardLayout->setSpacing(0);

        list_ = new QListWidget(listCard);
        list_->setObjectName(QStringLiteral("vocabList"));
        list_->setItemDelegate(new VocabItemDelegate(palette_, list_));
        list_->setVerticalScrollMode(QAbstractItemView::ScrollPerPixel);
        list_->setHorizontalScrollBarPolicy(Qt::ScrollBarAlwaysOff);
        list_->setMouseTracking(true);
        list_->setSpacing(2);

        emptyWrap_ = new QWidget(listCard);
        auto *emptyLayout = new QVBoxLayout(emptyWrap_);
        emptyLayout->setContentsMargins(20, 40, 20, 40);
        emptyLayout->setSpacing(6);
        emptyLayout->addStretch(1);
        emptyTitle_ = new QLabel(QStringLiteral("还没有匹配的词条"), emptyWrap_);
        emptyTitle_->setObjectName(QStringLiteral("vocabEmptyTitle"));
        emptyTitle_->setAlignment(Qt::AlignCenter);
        emptySub_ = new QLabel(QStringLiteral("阅读时选中单词或句子，即可加入单词本"), emptyWrap_);
        emptySub_->setObjectName(QStringLiteral("vocabEmptySub"));
        emptySub_->setAlignment(Qt::AlignCenter);
        emptySub_->setWordWrap(true);
        emptyLayout->addWidget(emptyTitle_);
        emptyLayout->addWidget(emptySub_);
        emptyLayout->addStretch(1);
        emptyWrap_->setVisible(false);

        listCardLayout->addWidget(list_, 1);
        listCardLayout->addWidget(emptyWrap_, 1);

        // Right card: detail editor
        auto *detailCard = new QFrame(splitter);
        detailCard->setObjectName(QStringLiteral("vocabDetailCard"));
        detailCard->setMinimumWidth(340);
        auto *detailLayout = new QVBoxLayout(detailCard);
        detailLayout->setContentsMargins(22, 18, 22, 18);
        detailLayout->setSpacing(12);

        // Headword + mastery pill row
        auto *headRow = new QHBoxLayout();
        headRow->setSpacing(10);
        termEdit_ = new QLineEdit(detailCard);
        termEdit_->setObjectName(QStringLiteral("vocabTermEdit"));
        termEdit_->setPlaceholderText(QStringLiteral("词条（单词 / 词组 / 句子）"));
        masteredCheck_ = new QCheckBox(QStringLiteral("已掌握"), detailCard);
        masteredCheck_->setObjectName(QStringLiteral("vocabMasteredCheck"));
        masteredCheck_->setCursor(Qt::PointingHandCursor);
        headRow->addWidget(termEdit_, 1);
        headRow->addWidget(masteredCheck_);
        detailLayout->addLayout(headRow);
        auto *voice = new WordVoice(detailCard);
        detailLayout->addWidget(voice);
        connect(termEdit_, &QLineEdit::textChanged, voice, &WordVoice::setWord);

        // Source pill + Jump button row
        auto *metaRow = new QHBoxLayout();
        metaRow->setSpacing(8);
        sourceLabel_ = new QLabel(detailCard);
        sourceLabel_->setObjectName(QStringLiteral("vocabSourcePill"));
        sourceLabel_->setWordWrap(true);
        jumpBtn_ = new QPushButton(QStringLiteral("跳转原文 ↗"), detailCard);
        jumpBtn_->setObjectName(QStringLiteral("vocabJumpBtn"));
        jumpBtn_->setCursor(Qt::PointingHandCursor);
        metaRow->addWidget(sourceLabel_, 1);
        metaRow->addWidget(jumpBtn_);
        detailLayout->addLayout(metaRow);

        auto *cardDivider = new QFrame(detailCard);
        cardDivider->setObjectName(QStringLiteral("vocabDivider"));
        detailLayout->addWidget(cardDivider);

        // Definition editor
        auto *defLabel = new QLabel(QStringLiteral("释义"), detailCard);
        defLabel->setObjectName(QStringLiteral("vocabSectionLabel"));
        defEdit_ = new QPlainTextEdit(detailCard);
        defEdit_->setObjectName(QStringLiteral("vocabDefEdit"));
        defEdit_->setPlaceholderText(QStringLiteral("输入词义、用法或个人备注…"));

        // Context quote editor
        auto *ctxLabel = new QLabel(QStringLiteral("上下文例句"), detailCard);
        ctxLabel->setObjectName(QStringLiteral("vocabSectionLabel"));
        ctxEdit_ = new QPlainTextEdit(detailCard);
        ctxEdit_->setObjectName(QStringLiteral("vocabCtxEdit"));
        ctxEdit_->setPlaceholderText(QStringLiteral("未记录例句"));
        ctxEdit_->setMaximumHeight(112);

        detailLayout->addWidget(defLabel);
        detailLayout->addWidget(defEdit_, 1);
        detailLayout->addWidget(ctxLabel);
        detailLayout->addWidget(ctxEdit_);

        // Detail action row
        auto *actionRow = new QHBoxLayout();
        actionRow->setSpacing(10);
        dirtyBadge_ = new QLabel(QStringLiteral("有未保存的修改"), detailCard);
        dirtyBadge_->setObjectName(QStringLiteral("vocabDirtyBadge"));
        dirtyBadge_->setVisible(false);

        deleteBtn_ = new QPushButton(QStringLiteral("删除词条"), detailCard);
        deleteBtn_->setObjectName(QStringLiteral("dangerBtn"));
        deleteBtn_->setCursor(Qt::PointingHandCursor);

        saveBtn_ = new QPushButton(QStringLiteral("保存修改"), detailCard);
        saveBtn_->setObjectName(QStringLiteral("primaryBtn"));
        saveBtn_->setCursor(Qt::PointingHandCursor);

        actionRow->addWidget(deleteBtn_);
        actionRow->addWidget(dirtyBadge_);
        actionRow->addStretch(1);
        actionRow->addWidget(saveBtn_);
        detailLayout->addLayout(actionRow);

        splitter->addWidget(listCard);
        splitter->addWidget(detailCard);
        splitter->setStretchFactor(0, 4);
        splitter->setStretchFactor(1, 6);
        splitter->setSizes({330, 520});
        bodyLayout->addWidget(splitter, 1);

        outer->addWidget(body, 1);

        // --- Footer bar ---
        auto *footer = new QFrame(this);
        footer->setObjectName(QStringLiteral("vocabFooterBar"));
        auto *bottomRow = new QHBoxLayout(footer);
        bottomRow->setContentsMargins(20, 11, 20, 12);
        bottomRow->setSpacing(8);

        auto *exportMdBtn = new QPushButton(QStringLiteral("导出 Markdown…"), footer);
        exportMdBtn->setObjectName(QStringLiteral("vocabExportMdBtn"));
        exportMdBtn->setProperty("class", QStringLiteral("ghost"));
        exportMdBtn->setCursor(Qt::PointingHandCursor);

        auto *exportTsvBtn = new QPushButton(QStringLiteral("导出 TSV…"), footer);
        exportTsvBtn->setObjectName(QStringLiteral("vocabExportTsvBtn"));
        exportTsvBtn->setCursor(Qt::PointingHandCursor);

        auto *shortcutHint = new QLabel(QStringLiteral("Ctrl+S 保存 · Ctrl+F 搜索"), footer);
        shortcutHint->setObjectName(QStringLiteral("vocabHint"));

        auto *closeBtn = new QPushButton(QStringLiteral("关闭"), footer);
        closeBtn->setCursor(Qt::PointingHandCursor);

        bottomRow->addWidget(exportMdBtn);
        bottomRow->addWidget(exportTsvBtn);
        bottomRow->addSpacing(8);
        bottomRow->addWidget(shortcutHint);
        bottomRow->addStretch(1);
        bottomRow->addWidget(closeBtn);
        outer->addWidget(footer);

        // Shortcuts
        auto *findShortcut = new QShortcut(QKeySequence::Find, this);
        connect(findShortcut, &QShortcut::activated, this, [this] {
            searchEdit_->setFocus();
            searchEdit_->selectAll();
        });
        auto *saveShortcut = new QShortcut(QKeySequence::Save, this);
        connect(saveShortcut, &QShortcut::activated, this, [this] {
            if (saveBtn_->isEnabled()) saveCurrent();
        });

        // Signals
        connect(searchEdit_, &QLineEdit::textChanged, this, [this] { refreshList(); });
        connect(bookFilter_, qOverload<int>(&QComboBox::currentIndexChanged), this, [this] { refreshList(); });
        connect(masteryGroup_, &QButtonGroup::idClicked, this, [this](int) { refreshList(); });
        connect(list_, &QListWidget::currentRowChanged, this, [this](int) { loadSelected(); });
        connect(masteredCheck_, &QCheckBox::toggled, this, [this](bool checked) {
            if (loadingDetail_ || selectedId_.isEmpty()) return;
            store_.setMastered(selectedId_, checked);
            refreshList(selectedId_);
        });
        auto markDirty = [this] {
            if (loadingDetail_ || selectedId_.isEmpty()) return;
            updateDirtyState();
        };
        connect(termEdit_, &QLineEdit::textChanged, this, markDirty);
        connect(defEdit_, &QPlainTextEdit::textChanged, this, markDirty);
        connect(ctxEdit_, &QPlainTextEdit::textChanged, this, markDirty);
        connect(saveBtn_, &QPushButton::clicked, this, [this] { saveCurrent(); });
        connect(jumpBtn_, &QPushButton::clicked, this, [this] {
            if (!onJump_ || selectedId_.isEmpty()) return;
            const auto entry = store_.entryById(selectedId_);
            if (!entry || entry->bookId.isEmpty()) return;
            onJump_(entry->bookId, entry->blockIndex, entry->docStart);
            accept();
        });
        connect(deleteBtn_, &QPushButton::clicked, this, [this] {
            if (selectedId_.isEmpty()) return;
            store_.removeEntry(selectedId_);
            selectedId_.clear();
            refreshBookFilter();
            refreshList();
        });
        connect(exportMdBtn, &QPushButton::clicked, this, [this] { exportFile(false); });
        connect(exportTsvBtn, &QPushButton::clicked, this, [this] { exportFile(true); });
        connect(closeBtn, &QPushButton::clicked, this, &QDialog::accept);

        refreshBookFilter(initialBookId);
        refreshList();
    }

private:
    QString currentBookFilter() const {
        return bookFilter_->currentData().toString();
    }

    int currentMasteryFilter() const {
        const int id = masteryGroup_->checkedId();
        return (id == 0 || id == 1) ? id : -1;
    }

    void updateHeaderStats() {
        const auto allForBook = store_.filter(currentBookFilter(), {}, -1);
        const int total = allForBook.size();
        int mastered = 0;
        for (const auto &e : allForBook) {
            if (e.mastered) ++mastered;
        }
        const int learning = total - mastered;
        totalStatLabel_->setText(QStringLiteral("%1 词 · %2 学习中").arg(total).arg(learning));
        masteredStatLabel_->setText(QStringLiteral("已掌握 %1").arg(mastered));
        progressBar_->setRange(0, std::max(1, total));
        progressBar_->setValue(mastered);
        const int pct = total > 0 ? int(double(mastered) * 100.0 / double(total) + 0.5) : 0;
        progressTextLabel_->setText(total > 0 ? QStringLiteral("掌握率 %1%").arg(pct) : QStringLiteral("暂无词条"));
    }

    void updateDirtyState() {
        const bool dirty = !selectedId_.isEmpty() &&
            (termEdit_->text().trimmed() != savedTerm_ ||
             defEdit_->toPlainText().trimmed() != savedDef_ ||
             ctxEdit_->toPlainText().trimmed() != savedCtx_);
        dirtyBadge_->setVisible(dirty);
        saveBtn_->setText(dirty ? QStringLiteral("保存修改 *") : QStringLiteral("保存修改"));
    }

    void saveCurrent() {
        if (selectedId_.isEmpty()) return;
        const QString term = termEdit_->text().trimmed();
        if (term.isEmpty()) {
            QMessageBox::warning(this, QStringLiteral("提示"), QStringLiteral("词条不能为空。"));
            return;
        }
        store_.updateEntry(selectedId_, term, defEdit_->toPlainText(), ctxEdit_->toPlainText(),
                           masteredCheck_->isChecked());
        refreshList(selectedId_);
    }

    void refreshBookFilter(const QString &selectBookId = {}) {
        const QString target = selectBookId.isEmpty() ? currentBookFilter() : selectBookId;
        bookFilter_->blockSignals(true);
        bookFilter_->clear();
        bookFilter_->addItem(QStringLiteral("全部书籍"), QString{});
        for (const auto &b : store_.books()) {
            bookFilter_->addItem(b.second, b.first);
        }
        int idx = 0;
        if (!target.isEmpty()) {
            const int found = bookFilter_->findData(target);
            if (found >= 0) idx = found;
        }
        bookFilter_->setCurrentIndex(idx);
        bookFilter_->blockSignals(false);
    }

    void refreshList(const QString &keepId = {}) {
        const QString targetId = keepId.isEmpty() ? selectedId_ : keepId;
        visibleEntries_ = store_.filter(currentBookFilter(), searchEdit_->text(), currentMasteryFilter());
        updateHeaderStats();

        const bool filtered = !searchEdit_->text().trimmed().isEmpty() || currentMasteryFilter() != -1;
        countLabel_->setText(filtered
                                 ? QStringLiteral("匹配 %1 项").arg(visibleEntries_.size())
                                 : QStringLiteral("共 %1 项").arg(visibleEntries_.size()));

        list_->blockSignals(true);
        list_->clear();
        int targetRow = -1;
        for (int i = 0; i < visibleEntries_.size(); ++i) {
            const auto &e = visibleEntries_.at(i);
            auto *item = new QListWidgetItem(list_);
            item->setData(VocabItemDelegate::EntryIdRole, e.id);
            item->setData(VocabItemDelegate::TermRole, e.term);
            item->setData(VocabItemDelegate::DefinitionRole, e.definition);
            item->setData(VocabItemDelegate::BookTitleRole, e.bookTitle);
            item->setData(VocabItemDelegate::MasteredRole, e.mastered);
            if (!e.bookTitle.isEmpty()) item->setToolTip(e.bookTitle);
            if (e.id == targetId) targetRow = i;
        }
        list_->blockSignals(false);

        const bool isEmpty = visibleEntries_.isEmpty();
        list_->setVisible(!isEmpty);
        emptyWrap_->setVisible(isEmpty);
        if (isEmpty) {
            const bool hasQuery = !searchEdit_->text().trimmed().isEmpty();
            emptyTitle_->setText(hasQuery ? QStringLiteral("没有找到匹配的词条")
                                          : (currentMasteryFilter() == 1 ? QStringLiteral("还没有已掌握的词条")
                                                                         : QStringLiteral("单词本还是空的")));
            emptySub_->setText(hasQuery ? QStringLiteral("试试更换关键词或切换筛选状态")
                                        : QStringLiteral("阅读时选中单词或句子，点击「加入单词本」即可收集"));
            selectedId_.clear();
            clearDetail();
            return;
        }
        list_->setCurrentRow(targetRow >= 0 ? targetRow : 0);
        loadSelected();
    }

    void clearDetail() {
        loadingDetail_ = true;
        savedTerm_.clear();
        savedDef_.clear();
        savedCtx_.clear();
        termEdit_->clear();
        defEdit_->clear();
        ctxEdit_->clear();
        sourceLabel_->setText(QStringLiteral("暂无选中词条"));
        masteredCheck_->setChecked(false);
        termEdit_->setEnabled(false);
        defEdit_->setEnabled(false);
        ctxEdit_->setEnabled(false);
        masteredCheck_->setEnabled(false);
        saveBtn_->setEnabled(false);
        jumpBtn_->setEnabled(false);
        deleteBtn_->setEnabled(false);
        dirtyBadge_->setVisible(false);
        saveBtn_->setText(QStringLiteral("保存修改"));
        loadingDetail_ = false;
    }

    void loadSelected() {
        const auto *item = list_->currentItem();
        if (!item) {
            selectedId_.clear();
            clearDetail();
            return;
        }
        selectedId_ = item->data(VocabItemDelegate::EntryIdRole).toString();
        const auto entry = store_.entryById(selectedId_);
        if (!entry) {
            selectedId_.clear();
            clearDetail();
            return;
        }
        loadingDetail_ = true;
        termEdit_->setEnabled(true);
        defEdit_->setEnabled(true);
        ctxEdit_->setEnabled(true);
        masteredCheck_->setEnabled(true);
        saveBtn_->setEnabled(true);
        jumpBtn_->setEnabled(bool(onJump_) && !entry->bookId.isEmpty());
        deleteBtn_->setEnabled(true);

        savedTerm_ = entry->term.trimmed();
        savedDef_ = entry->definition.trimmed();
        savedCtx_ = entry->context.trimmed();
        termEdit_->setText(entry->term);
        defEdit_->setPlainText(entry->definition);
        ctxEdit_->setPlainText(entry->context);
        masteredCheck_->setChecked(entry->mastered);
        const QString source = entry->bookTitle.isEmpty() ? entry->bookId : entry->bookTitle;
        sourceLabel_->setText(source.isEmpty()
                                  ? QStringLiteral("来源：未知")
                                  : QStringLiteral("%1 · 第 %2 段").arg(source).arg(entry->blockIndex + 1));
        dirtyBadge_->setVisible(false);
        saveBtn_->setText(QStringLiteral("保存修改"));
        loadingDetail_ = false;
    }

    void exportFile(bool asTsv) {
        const QString title = asTsv ? QStringLiteral("导出单词本为 TSV") : QStringLiteral("导出单词本为 Markdown");
        const QString defaultName = asTsv ? QStringLiteral("单词本.tsv") : QStringLiteral("单词本.md");
        const QString filter = asTsv ? QStringLiteral("TSV 文件 (*.tsv);;所有文件 (*)")
                                     : QStringLiteral("Markdown 文件 (*.md);;所有文件 (*)");
        const QString path = QFileDialog::getSaveFileName(this, title, defaultName, filter);
        if (path.isEmpty()) return;
        QFile file(path);
        if (!file.open(QIODevice::WriteOnly | QIODevice::Truncate | QIODevice::Text)) {
            QMessageBox::warning(this, QStringLiteral("导出失败"), QStringLiteral("无法写入文件：%1").arg(path));
            return;
        }
        const QString content = asTsv ? VocabStore::exportTsv(visibleEntries_)
                                      : VocabStore::exportMarkdown(visibleEntries_);
        file.write(content.toUtf8());
        file.close();
    }

    VocabStore &store_;
    JumpCallback onJump_;
    ThemePalette palette_;
    QVector<VocabEntry> visibleEntries_;
    QString selectedId_;
    QString savedTerm_;
    QString savedDef_;
    QString savedCtx_;
    bool loadingDetail_ = false;

    QLabel *totalStatLabel_ = nullptr;
    QLabel *masteredStatLabel_ = nullptr;
    QProgressBar *progressBar_ = nullptr;
    QLabel *progressTextLabel_ = nullptr;
    QLineEdit *searchEdit_ = nullptr;
    QComboBox *bookFilter_ = nullptr;
    QButtonGroup *masteryGroup_ = nullptr;
    QLabel *countLabel_ = nullptr;
    QListWidget *list_ = nullptr;
    QWidget *emptyWrap_ = nullptr;
    QLabel *emptyTitle_ = nullptr;
    QLabel *emptySub_ = nullptr;
    QLineEdit *termEdit_ = nullptr;
    QPlainTextEdit *defEdit_ = nullptr;
    QPlainTextEdit *ctxEdit_ = nullptr;
    QLabel *sourceLabel_ = nullptr;
    QCheckBox *masteredCheck_ = nullptr;
    QLabel *dirtyBadge_ = nullptr;
    QPushButton *saveBtn_ = nullptr;
    QPushButton *jumpBtn_ = nullptr;
    QPushButton *deleteBtn_ = nullptr;
};

} // namespace readtrail
