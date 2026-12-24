#pragma once

#include "reading_calendar.h"
#include "web_button.h"
#include <QButtonGroup>
#include <QGridLayout>
#include <QLabel>
#include <QVBoxLayout>
#include <array>

namespace readtrail {

class CalendarGrid final : public QWidget {
public:
    explicit CalendarGrid(QWidget *parent = nullptr) : QWidget(parent) {
        auto *layout = new QVBoxLayout(this);
        layout->setContentsMargins(0, 0, 0, 0);
        auto *grid = new QWidget(this);
        grid->setMaximumWidth(320);
        layout->addWidget(grid);
        cells_ = new QGridLayout(grid);
        cells_->setContentsMargins(0, 0, 0, 0);
        cells_->setSpacing(4);
        const QString weekdays = QStringLiteral("日一二三四五六");
        for (int c = 0; c < 7; ++c) {
            cells_->setColumnStretch(c, 1);
            auto *label = new QLabel(weekdays.mid(c, 1), grid);
            label->setAlignment(Qt::AlignCenter);
            label->setObjectName(QStringLiteral("sideMuted"));
            cells_->addWidget(label, 0, c);
        }
        for (int i = 0; i < int(buttons_.size()); ++i) {
            auto *btn = new WebButton(QString::number(i + 1), grid);
            btn->setFixedHeight(30);
            btn->setCheckable(true);
            btn->hide();
            group_.addButton(btn);
            buttons_[i] = btn;
            connect(btn, &QPushButton::clicked, this, [this, i] {
                if (i < days_.size()) showDay(days_.at(i));
            });
        }
        detail_ = new QLabel(this);
        detail_->setObjectName(QStringLiteral("historyDay"));
        detail_->setTextFormat(Qt::PlainText);
        detail_->setWordWrap(true);
        detail_->hide();
        layout->addWidget(detail_);
    }

    QDate selectedDate() const { return selected_; }

    void clearSelection() {
        if (auto *btn = group_.checkedButton()) {
            group_.setExclusive(false);
            btn->setChecked(false);
            group_.setExclusive(true);
        }
        selected_ = {};
        detail_->hide();
    }

    void setMonth(QVector<CalendarDay> days, const ThemePalette &pal) {
        const int index = selected_.day() - 1;
        if (index < 0 || index >= days.size() || days.at(index).date != selected_)
            clearSelection();
        days_ = std::move(days);
        const int firstCol = days_.isEmpty() ? -1 : days_.first().date.dayOfWeek() % 7;
        const auto styles = dayStyles(pal);
        for (int i = 0; i < int(buttons_.size()); ++i) {
            auto *btn = buttons_[i];
            if (firstCol != firstCol_ && firstCol >= 0) {
                const int slot = firstCol + i;
                cells_->addWidget(btn, 1 + slot / 7, slot % 7);
            }
            if (i >= days_.size()) {
                btn->hide();
                continue;
            }
            const auto &day = days_.at(i);
            const auto &style = styles[std::clamp(day.level, 0, 4)];
            if (btn->styleSheet() != style) btn->setStyleSheet(style);
            btn->setToolTip(QStringLiteral("%1 · %2").arg(dateLabel(day), formatDuration(day.ms)));
            btn->show();
            if (day.date == selected_) showDay(day);
        }
        firstCol_ = firstCol;
    }

private:
    static std::array<QString, 5> dayStyles(const ThemePalette &pal) {
        const double accentShare[] = {0, .30, .55, .78, 1};
        std::array<QString, 5> styles;
        for (int level = 0; level <= 4; ++level) {
            const double t = accentShare[level];
            auto mix = [t](int base, int accent) { return qRound(base * (1 - t) + accent * t); };
            const QColor bg(mix(pal.surface2.red(), pal.accent.red()),
                            mix(pal.surface2.green(), pal.accent.green()),
                            mix(pal.surface2.blue(), pal.accent.blue()));
            const auto fg = level == 4 ? pal.onAccent.name() : pal.ink.name();
            styles[level] = QStringLiteral(
                "QPushButton { background:%1;color:%2;border:2px solid transparent;padding:0;font-size:12px; }"
                "QPushButton:hover, QPushButton:focus, QPushButton:checked { border-color:%3; }")
                .arg(bg.name(), fg, pal.ink.name());
        }
        return styles;
    }

    static QString formatDuration(qint64 ms) {
        if (ms <= 0) return QStringLiteral("0 分钟");
        const qint64 mins = ms / 60000;
        if (mins == 0) return QStringLiteral("不足 1 分钟");
        const qint64 hrs = mins / 60;
        return hrs > 0 ? QStringLiteral("%1 小时 %2 分钟").arg(hrs).arg(mins % 60)
                       : QStringLiteral("%1 分钟").arg(mins);
    }

    static QString dateLabel(const CalendarDay &day) {
        return day.date.toString(QStringLiteral("yyyy年M月d日"));
    }

    void showDay(const CalendarDay &day) {
        selected_ = day.date;
        QStringList lines;
        lines << QStringLiteral("%1 · 总时长 %2").arg(dateLabel(day), formatDuration(day.ms));
        if (day.books.isEmpty()) lines << QStringLiteral("当天没有阅读记录。");
        for (const auto &book : day.books)
            lines << QStringLiteral("· %1（%2）").arg(book.first, formatDuration(book.second));
        detail_->setText(lines.join(QLatin1Char('\n')));
        detail_->show();
    }

    QGridLayout *cells_ = nullptr;
    QButtonGroup group_;
    std::array<WebButton *, 31> buttons_{};
    QLabel *detail_ = nullptr;
    QVector<CalendarDay> days_;
    QDate selected_;
    int firstCol_ = -1;
};

} // namespace readtrail
