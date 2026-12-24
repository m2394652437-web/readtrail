#include "pdf_reader.h"
#include <chrono>
#include <cstdio>
using namespace readtrail;
int main(int argc, char **argv) {
  QApplication app(argc, argv);
  PdfBridge b(nullptr);
  QWidget view;
  PdfInkOverlay ink(&view);
  b.inkOverlay = &ink;
  for (int k = 1; k < argc; k++) {
    if (b.loadFile(argv[k]) != QPdfDocument::Error::None)
      return 2;
    auto pages = b.pages();
    for (int i = 0; i < 4; i++)
      b.rotateClockwise();
    if (pages != b.pages())
      return 3;
    QVariantMap m;
    for (int j = 0; j < 4; j++) {
      auto t = std::chrono::steady_clock::now();
      for (int i = 0; i < 10000; i++) {
        m["0"] = QRectF(0, -i, 500, 800);
        m["1"] = QRectF(0, 800 - i, 500, 800);
        b.setInkPages(m);
      }
      printf("%d %.3f\n", b.pageCount(),
             std::chrono::duration<double, std::milli>(
                 std::chrono::steady_clock::now() - t)
                 .count());
    }
    b.closeDocument();
  }
}
