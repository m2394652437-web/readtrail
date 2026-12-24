// Run with desktop/test.sh
#include "../desktop/epub_image_store.h"
#include <cassert>

int main() {
    readtrail::EpubImageStore store;
    QImage image(640, 320, QImage::Format_ARGB32);
    image.fill(QColor(10, 20, 30, 128));
    QByteArray bytes;
    QBuffer buffer(&bytes);
    assert(buffer.open(QIODevice::WriteOnly));
    assert(image.save(&buffer, "PNG"));
    const QString encoded = QString::fromLatin1(bytes.toBase64());
    const int gen = store.setAssets({QJsonArray{"page", encoded}, QJsonArray{"bad", "!"}});
    assert(store.naturalSize(gen, "page") == image.size());
    QSize original;
    auto get = [&](QSize request) {
        QImage result = store.get(gen, "page", request, &original);
        assert(original == image.size());
        assert(result.pixelColor(0, 0).alpha() == 128);
        return result.size();
    };
    assert(get({128, 0}) == QSize(128, 64));
    assert(get({-1, 120}) == QSize(240, 120));
    assert(get({512, 128}) == QSize(256, 128));
    assert(get({1024, 0}) == image.size());
    assert(get({}) == image.size());
    assert(store.get(gen, "bad", {}, nullptr).isNull());
    const int next = store.setAssets({QJsonValue(QJsonArray{"page", encoded, 640, 320})});
    assert(store.get(gen, "page", {}, nullptr).isNull());
    assert(store.naturalSize(next, "page") == image.size());
    store.clear();
    assert(store.get(next, "page", {}, nullptr).isNull());
}
