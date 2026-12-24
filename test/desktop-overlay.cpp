#include "../desktop/pdf_ink_overlay.h"
#include <QApplication>
#include <QTemporaryDir>
#include <QtTest/QTest>
#include <cassert>
#include <cstdio>

class PaintCounter final : public QObject {
public:
    int count = 0;
    QRect last;
    bool eventFilter(QObject *, QEvent *event) override {
        if (event->type() == QEvent::Paint) {
            ++count;
            last = static_cast<QPaintEvent *>(event)->rect();
        }
        return false;
    }
};

int main(int argc, char **argv) {
    QTemporaryDir data;
    assert(data.isValid());
    qputenv("XDG_DATA_HOME", data.path().toUtf8());
    QApplication app(argc, argv);
    QWidget view;
    view.resize(320, 320);
    readtrail::PdfInkOverlay overlay(&view);
    PaintCounter paints;
    overlay.installEventFilter(&paints);
    overlay.open("scroll");
    view.show();
    assert(QTest::qWaitFor([&] { return paints.count > 0; }));
    auto layout = [&](int page, int y) {
        overlay.layout({{page, QRectF(0, y, 300, 150)}},
                       {{page, QTransform::fromTranslate(0, y)}});
        app.processEvents();
    };
    auto scroll = [&](bool forceUpdate) {
        paints.count = 0;
        for (int y = 0; y < 120; ++y) {
            if (forceUpdate) overlay.update();
            layout(0, y);
        }
        return paints.count;
    };
    const int forced = scroll(true);
    const int blank = scroll(false);
    std::printf("Overlay paints for 120 blank layouts: forced=%d normal=%d\n", forced, blank);
    assert(forced == 120 && blank == 0);

    overlay.setTool(readtrail::PdfInkOverlay::Pen);
    QTest::mouseClick(&view, Qt::LeftButton, Qt::NoModifier, QPoint(100, 240));
    app.processEvents();
    assert(overlay.hasInk(0));
    paints.count = 0;
    layout(0, 120);
    assert(paints.count == 1);
    layout(0, 120);
    assert(paints.count == 1);
    layout(1, 0);
    assert(paints.count == 2);
    layout(0, 120);
    assert(paints.count == 3);
    overlay.undo();
    app.processEvents();
    assert(!overlay.hasInk(0));
    assert(scroll(false) == 0);

    overlay.setTool(overlay.Read);
    QPointingDevice stylus("test", 42, QInputDevice::DeviceType::Stylus,
                           QPointingDevice::PointerType::Pen, QInputDevice::Capability::Pressure, 1, 1);
    app.processEvents();
    paints.count = 0;
    for (int x = 50; x < 200; ++x) {
        const QPoint pos(x, 180);
        QTabletEvent hover(QEvent::TabletMove, &stylus, pos, view.mapToGlobal(pos),
                           0, 0, 0, 0, 0, 0, {}, Qt::NoButton, Qt::NoButton);
        app.sendEvent(&view, &hover);
        app.processEvents();
        assert(hover.isAccepted());
    }
    assert(paints.count == 0 && !view.cursor().pixmap().isNull());
    QTest::mouseMove(&view, QPoint(40, 180));
    assert(view.cursor().pixmap().isNull());

    for (auto tool : {overlay.Pen, overlay.Eraser, overlay.Pen}) {
        overlay.setTool(tool);
        const auto expected = view.cursor();
        view.setCursor(Qt::CrossCursor);
        assert(view.cursor() == expected);
        app.processEvents();
        paints.count = 0;
        for (int x = 50; x < 200; ++x) {
            QTest::mouseMove(&view, QPoint(x, 180));
            app.processEvents();
        }
        assert(!view.cursor().pixmap().isNull());
        assert(paints.count == 0);
    }
    QTest::mousePress(&view, Qt::LeftButton, Qt::NoModifier, QPoint(50, 180));
    app.processEvents();
    for (int x = 51; x <= 180; ++x) {
        paints.count = 0;
        QTest::mouseMove(&view, QPoint(x, 180));
        app.processEvents();
        assert(paints.count && paints.last.contains(QPoint(x, 180)));
        assert(paints.last.width() <= 16 && paints.last.height() <= 16);
    }
    QTest::mouseRelease(&view, Qt::LeftButton, Qt::NoModifier, QPoint(180, 180));
    app.processEvents();
    assert(overlay.hasInk(0));
    std::printf("Last stroke repaint: %dx%d\n", paints.last.width(), paints.last.height());

    // The stroke is at page y=61. Check scrolling, edits and scale changes
    // after a full render has populated the page raster.
    auto visible = [&](int x, int y) {
        QImage image(overlay.size(), QImage::Format_ARGB32_Premultiplied);
        image.fill(Qt::transparent);
        overlay.render(&image, QPoint(), QRegion(), QWidget::RenderFlags());
        return image.pixelColor(x, y).alpha() > 0;
    };
    assert(visible(100, 180));
    layout(0, 10);
    assert(visible(100, 71) && !visible(100, 180));
    QTest::mouseClick(&view, Qt::LeftButton, Qt::NoModifier, QPoint(90, 100));
    assert(visible(90, 100));
    overlay.undo();
    assert(!visible(90, 100) && visible(100, 71));
    overlay.redo();
    assert(visible(90, 100));
    overlay.layout({{0, QRectF(0, 0, 600, 300)}}, {{0, QTransform::fromScale(2, 2)}});
    assert(visible(200, 122) && !visible(100, 71));
    overlay.clearPage(0);
    assert(!visible(200, 122));

    auto activation = [&](QEvent::Type type) {
        QEvent event(type);
        app.sendEvent(&view, &event);
    };
    activation(QEvent::WindowDeactivate);
    activation(QEvent::WindowActivate);
    QTest::mousePress(&view, Qt::LeftButton, Qt::NoModifier, QPoint(50, 80));
    QTest::mouseMove(&view, QPoint(120, 80));
    QTest::mouseRelease(&view, Qt::LeftButton, Qt::NoModifier, QPoint(120, 80));
    assert(!overlay.hasInk(0));
    QTest::mouseClick(&view, Qt::LeftButton, Qt::NoModifier, QPoint(70, 80));
    assert(overlay.hasInk(0));
    overlay.undo();
    assert(!overlay.hasInk(0));

    overlay.setTool(overlay.Read);
    auto contact = [&](QEvent::Type type) {
        QPoint pos(70, 80);
        bool down = type == QEvent::TabletPress;
        QTabletEvent event(type, &stylus, pos, view.mapToGlobal(pos), down ? 0.7 : 0,
                           0, 0, 0, 0, 0, {}, Qt::LeftButton, down ? Qt::LeftButton : Qt::NoButton);
        app.sendEvent(&view, &event);
    };
    activation(QEvent::WindowDeactivate);
    contact(QEvent::TabletPress);
    activation(QEvent::WindowActivate);
    contact(QEvent::TabletRelease);
    assert(!overlay.hasInk(0));
    contact(QEvent::TabletPress);
    contact(QEvent::TabletRelease);
    assert(overlay.hasInk(0));
}
