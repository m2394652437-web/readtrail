#include "../desktop/reader_chrome.h"
#include <cassert>

int main() {
    using readtrail::ReaderBody;
    const QSize viewport(1000, 700);
    for (const QRect text : {QRect(100, 100, 70, 24), QRect(930, 660, 60, 24),
                             QRect(260, 55, 520, 24), QRect(260, 580, 520, 24)}) {
        for (int height : {280, 440}) {
            const QSize size(340, height);
            const QRect panel(ReaderBody::translationPosition(viewport, size, text), size);
            assert(QRect(QPoint{}, viewport).contains(panel));
            assert(!panel.intersects(text));
            assert(panel.intersects(text.adjusted(-12, -12, 12, 12)));
        }
    }
}
