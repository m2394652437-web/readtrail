#include "../desktop/pdf_ink.h"
#include <QCoreApplication>
#include <QCryptographicHash>
#include <QDir>
#include <QFile>
#include <QImage>
#include <QStandardPaths>
#include <QTemporaryDir>
#include <cassert>

int main(int argc, char **argv) {
    QCoreApplication app(argc, argv);
    QTemporaryDir tmp;
    assert(tmp.isValid());
    qputenv("XDG_DATA_HOME", tmp.path().toUtf8());
    PdfInk ink;
    auto render = [&](int page, QRectF dirty = {}) {
        QImage image(400, 400, QImage::Format_ARGB32_Premultiplied);
        image.fill(Qt::transparent);
        QPainter p(&image);
        p.scale(4, 4);
        ink.paint(p, page, dirty);
        p.end();
        return image;
    };

    // 1. Legacy API, pressure width, persistence, stroke erase & undo
    ink.open("book");
    auto blank = render(0);
    ink.begin(0, {10, 30}, 0.1, false, 2);
    ink.move({35, 30}, 0.1);
    ink.move({55, 30}, 1);
    ink.move({85, 30}, 1);
    assert(ink.end());
    auto line = render(0);
    assert(!qAlpha(line.pixel(80, 123)) && qAlpha(line.pixel(300, 123)));
    assert(render(1) == blank);
    ink.begin(0, {20, 80}, 1, false, 2);
    assert(ink.end());
    auto both = render(0);
    assert(both != line);
    ink.open("other");
    assert(render(0) == blank);
    ink.open("book");
    assert(render(0) == both && !ink.canUndo() && !ink.canRedo());
    ink.begin(0, {70, 10}, 1, true, 2);
    ink.move({70, 60}, 1);
    assert(ink.end() && ink.canUndo());
    assert(!qAlpha(render(0).pixel(80, 120)) && qAlpha(render(0).pixel(80, 320)));
    assert(ink.undo() && render(0) == both && ink.canRedo());
    assert(ink.redo() && !qAlpha(render(0).pixel(80, 120)));
    assert(ink.undo() && render(0) == both);
    ink.open("book");
    assert(render(0) == both);

    // 2. Pen color + highlighter translucent single-path rendering + v2 round-trip
    ink.open("styles");
    InkStyle redPen{InkBrush::Pen, QColor(209, 59, 59), 2.4, 1.0};
    ink.begin(0, {10, 20}, 0.5, redPen);
    ink.move({50, 20}, 0.5);
    ink.move({90, 20}, 0.5);
    assert(ink.end());
    auto styledImg = render(0);
    QRgb redPx = styledImg.pixel(200, 80);
    assert(qAlpha(redPx) > 200 && qRed(redPx) > 180 && qBlue(redPx) < 90);

    InkStyle yellowHi{InkBrush::Highlighter, QColor(245, 216, 66), 14.0, 0.36};
    ink.begin(0, {10, 60}, 0.5, yellowHi);
    ink.move({50, 60}, 0.5);
    ink.move({90, 60}, 0.5);
    assert(ink.end());
    auto withHi = render(0);
    QRgb hiPx = withHi.pixel(200, 240);
    assert(qAlpha(hiPx) > 60 && qAlpha(hiPx) < 130); // Translucent, not opaque

    ink.open("styles");
    assert(render(0) == withHi);

    // 3. Partial erase splits a straight line in the middle
    ink.open("partial");
    ink.begin(0, {10, 50}, 0.5, InkStyle::defaultPen(), true);
    ink.move({90, 51}, 0.5, true); // Within 6 deg -> snapped horizontal at y=50
    assert(ink.end());
    auto straightImg = render(0);
    assert(qAlpha(straightImg.pixel(200, 200)) > 200);
    assert(qAlpha(straightImg.pixel(80, 200)) > 200);
    assert(qAlpha(straightImg.pixel(320, 200)) > 200);

    ink.beginErase(0, {50, 40}, 6.0, EraserMode::Partial);
    ink.move({50, 60}, 0.5);
    assert(ink.end());
    auto splitImg = render(0);
    assert(qAlpha(splitImg.pixel(200, 200)) == 0);   // Middle erased
    assert(qAlpha(splitImg.pixel(80, 200)) > 200);   // Left remains
    assert(qAlpha(splitImg.pixel(320, 200)) > 200);  // Right remains

    // 4. Hold-to-straighten (tryStraightenActive)
    ink.open("straighten");
    ink.begin(0, {10, 40}, 0.5, InkStyle::defaultPen(), false);
    ink.move({35, 42}, 0.5);
    ink.move({65, 39}, 0.5);
    ink.move({90, 40}, 0.5);
    assert(ink.tryStraightenActive());
    assert(ink.end());
    auto straightenedImg = render(0);
    assert(qAlpha(straightenedImg.pixel(200, 160)) > 200);

    // Curved stroke should NOT be straightened
    ink.begin(1, {10, 40}, 0.5, InkStyle::defaultPen(), false);
    ink.move({50, 80}, 0.5);
    ink.move({90, 40}, 0.5);
    assert(!ink.tryStraightenActive());
    assert(ink.end());

    // 5. Clear page + undo/redo
    assert(ink.hasInk(0));
    assert(ink.clearPage(0));
    assert(!ink.hasInk(0) && render(0) == blank);
    assert(ink.undo() && ink.hasInk(0) && render(0) == straightenedImg);
    assert(ink.redo() && !ink.hasInk(0) && render(0) == blank);

    // 6. Legacy v1 JSON compatibility
    const QString legacyBook = QStringLiteral("legacy-v1");
    const QString legacyDir = QStandardPaths::writableLocation(QStandardPaths::AppDataLocation) + "/pdf-ink/" +
        QString::fromLatin1(QCryptographicHash::hash(legacyBook.toUtf8(), QCryptographicHash::Sha256).toHex());
    assert(QDir().mkpath(legacyDir));
    QFile v1File(legacyDir + "/0.json");
    assert(v1File.open(QIODevice::WriteOnly));
    v1File.write("[[10,50,2,90,50,2]]");
    v1File.close();
    ink.open(legacyBook);
    assert(ink.hasInk(0));
    assert(qAlpha(render(0).pixel(200, 200)) > 200);

    // Compare dirty tiles with full rendering while drawing, after saving and after reload.
    ink.open("tiles");
    ink.begin(0, {10, 80}, 1, InkStyle::defaultHighlighter());
    ink.move({85, 80}, 1);
    assert(ink.end());
    ink.begin(0, {5, 10}, 1, InkStyle::defaultPen());
    for (int x = 6; x < 95; ++x)
        ink.move({qreal(x), 45 + 34 * std::sin(x * 0.12)}, (x % 10) / 10.0);
    auto checkTiles = [&] {
        const auto full = render(0);
        for (int y = 0; y < 400; y += 50) {
            for (int x = 0; x < 400; x += 50) {
                const QRect tile(x, y, 50, 50);
                const auto local = render(0, QRectF((x - 2) / 4., (y - 2) / 4., 13.5, 13.5));
                assert(local.copy(tile) == full.copy(tile));
            }
        }
    };
    checkTiles();
    assert(ink.end());
    checkTiles();
    ink.open("tiles");
    checkTiles();
    assert(render(0, QRectF(0, 0, 1, 1)) == blank);

    // 7. Empty book id refuses to save
    ink.open({});
    ink.begin(0, {10, 30}, 1, false, 2);
    assert(!ink.end() && render(0) == blank);
}
