// Run with desktop/test.sh
#include "../desktop/calendar_grid.h"
#include "../desktop/session_list_model.h"
#include <QApplication>
#include <cassert>

using namespace readtrail;

int main(int argc, char **argv) {
    QApplication app(argc, argv);
    SessionListModel sessions;
    int resets = 0;
    QObject::connect(&sessions, &SessionListModel::modelReset, [&] { ++resets; });
    assert(sessions.rowCount() == 1);
    assert(sessions.index(0).data().toString().contains("暂无"));
    const QString live = "2026-12-12T12:00:00Z";
    QJsonArray records{
        QJsonObject{{"start", "2026-12-11T11:20:00Z"}, {"end", "2026-12-11T12:00:00Z"},
                    {"from", QJsonObject{{"block", 4}}}, {"to", QJsonObject{{"block", 6}}}},
        QJsonObject{{"start", live}}
    };
    sessions.setSessions(records, live);
    sessions.setSessions(records, live);
    assert(resets == 1 && sessions.rowCount() == 2);
    assert(sessions.index(0).data().toString().contains("阅读中"));
    assert(sessions.index(1).data().toString() == "2026-12-11 11:20 → 12:00 · 第5→7段");
    sessions.setSessions(records, {});
    assert(sessions.index(0).data().toString().contains("结束缺失"));

    CalendarGrid grid;
    const auto buttons = grid.findChildren<QPushButton *>();
    assert(buttons.size() == 31);
    auto month = [](int year, int m) {
        return calendarMonth({year, m, 1}, 0, {}, {}, {});
    };
    grid.show();
    auto *cells = grid.findChild<QGridLayout *>();
    assert(cells);
    for (int m = 1; m <= 12; ++m) {
        const auto days = month(2024, m);
        grid.setMonth(days, themePalette(false));
        app.processEvents();
        const int offset = days.first().date.dayOfWeek() % 7;
        for (int i = 0; i < days.size(); ++i) {
            const int slot = offset + i;
            auto *cell = cells->itemAtPosition(1 + slot / 7, slot % 7);
            assert(cell && cell->widget()->isVisible());
            auto *button = qobject_cast<QPushButton *>(cell->widget());
            assert(button && button->text().toInt() == i + 1);
        }
    }
    grid.setMonth(month(2024, 1), themePalette(false));
    QPushButton *last = nullptr;
    for (auto *b : buttons) if (b->text() == "31") last = b;
    assert(last && !last->isHidden());
    last->click();
    assert(grid.selectedDate() == QDate(2024, 1, 31));
    auto january = month(2024, 1);
    january.last().books.append({"Updated", 60000});
    january.last().ms = 60000;
    january.last().level = 1;
    grid.setMonth(january, themePalette(true));
    assert(last->isChecked());
    auto *detail = grid.findChild<QLabel *>("historyDay");
    assert(detail && detail->text().contains("Updated"));
    grid.clearSelection();
    grid.setMonth(month(2024, 2), themePalette(true));
    assert(!grid.selectedDate().isValid() && last->isHidden() && !last->isChecked());
    assert(detail->isHidden());
    grid.setMonth(month(2024, 3), themePalette(true));
    assert(!last->isHidden() && grid.findChildren<QPushButton *>().size() == 31);
    last->click();
    assert(grid.selectedDate() == QDate(2024, 3, 31));
}
