#include "../desktop/pdf_ink_export.h"
#include <QGuiApplication>
#include <cassert>

int main(int argc, char **argv) {
    QTemporaryDir dir;
    assert(dir.isValid());
    qputenv("XDG_DATA_HOME", dir.path().toUtf8());
    QGuiApplication app(argc, argv);
    const auto source = dir.filePath("source.pdf");
    const auto dest = dir.filePath("带笔记.pdf");
    {
        QPdfWriter pdf(source);
        pdf.setResolution(72);
        pdf.setPageSize(QPageSize(QPageSize::A4));
        QPainter painter(&pdf);
        painter.drawText(50, 80, "Original text");
        pdf.setPageOrientation(QPageLayout::Landscape);
        assert(pdf.newPage());
        painter.drawText(50, 80, "Second page");
    }
    QPdfDocument doc;
    assert(doc.load(source) == QPdfDocument::Error::None);
    PdfInk ink;
    ink.open("test");
    ink.begin(1, {100, 150}, 1, InkStyle::defaultHighlighter());
    ink.move({250, 150}, 1);
    assert(ink.end());
    assert(!readtrail::exportInkPdf(ink, doc, source, source).isEmpty());
    assert(readtrail::exportInkPdf(ink, doc, source, dest).isEmpty());
    assert(!readtrail::exportInkPdf(ink, doc, source, dest).isEmpty());
    QPdfDocument out;
    assert(out.load(dest) == QPdfDocument::Error::None && out.pageCount() == 2);
    for (int i : {0, 1}) {
        assert(doc.pagePointSize(i) == out.pagePointSize(i));
        assert(doc.getAllText(i).text() == out.getAllText(i).text());
        auto size = doc.pagePointSize(i).toSize();
        auto a = doc.render(i, size), b = out.render(i, size);
        if (!i) assert(a == b);
        else {
            auto color = b.pixelColor(180, 150);
            assert(color.alpha() > 0 && color.alpha() < 255 && color.red() > color.blue());
        }
    }
}
