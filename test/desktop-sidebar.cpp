#include "../desktop/reader_chrome.h"
#include <QtTest/QTest>
#include <cassert>

int main(int argc, char **argv) {
    QApplication app(argc, argv);
    readtrail::ReaderBody body(nullptr);
    body.resize(800, 600);
    QWidget canvas, panel(&body), other(&body);
    body.setCanvas(&canvas);
    panel.hide();
    other.hide();
    body.show();
    body.showPanel(&panel);
    assert(panel.x() < 0);
    assert(QTest::qWaitFor([&] { return panel.x() == 0; }, 1000));
    body.hidePanel(&panel);
    assert(!body.currentPanel());
    assert(QTest::qWaitFor([&] { return panel.x() < 0; }, 1000));
    const int x = panel.x();
    body.showPanel(&panel);
    assert(panel.x() == x);
    body.resize(700, 450);
    assert(QTest::qWaitFor([&] { return panel.x() == 0; }, 1000));
    assert(panel.height() == 450);
    body.hidePanel(&panel);
    body.showPanel(&other);
    assert(panel.isHidden() && body.currentPanel() == &other);
    body.hidePanel(&other);
    assert(QTest::qWaitFor([&] { return other.isHidden(); }, 1000));
    body.showPanel(&panel);
    body.hidePanel(&panel);
    assert(panel.isHidden());
}
