// c++ -std=c++20 -O2 -fPIC -pthread test/desktop-cache.cpp $(pkg-config --cflags --libs Qt6Gui) -o /tmp/desktop-cache && /tmp/desktop-cache
#include "../desktop/pdf_texture_store.h"
#include <cassert>
#include <thread>

using readtrail::PdfTextureStore;

int main() {
    PdfTextureStore store;
    QImage small(2, 2, QImage::Format_RGB32);
    small.fill(Qt::white);
    QImage replacement(3, 3, QImage::Format_RGB32);
    replacement.fill(Qt::black);
    for (const bool base : {true, false}) {
        const int limit = base ? PdfTextureStore::kMaxBaseCount : PdfTextureStore::kMaxHiResCount;
        for (int i = 0; i < limit; ++i) store.put(base, i, 0, small);
        assert(store.get(base, 0, 0) == small);
        store.put(base, 1, 0, replacement);
        store.put(base, 1, 0, {});
        store.put(base, 0, 90, replacement);
        assert(!store.contains(base, 2, 0));
        assert(store.get(base, 1, 0) == replacement);
        assert(store.get(base, 0, 90) == replacement);
        assert(store.get(base, 0, 0) == small);
    }
    store.clearAll();
    assert(!store.contains(true, 0, 0) && !store.contains(false, 0, 0));

    // Implicitly shared images count separately towards the byte budget.
    QImage large(1024, 1024, QImage::Format_RGB32);
    large.fill(Qt::white);
    const int capacity = int(PdfTextureStore::kMaxBaseBytes / large.sizeInBytes());
    for (int i = 0; i < capacity; ++i) store.put(true, i, 0, large);
    store.put(true, 0, 0, small);
    store.put(true, capacity, 0, small);
    assert(store.contains(true, 1, 0));
    store.put(true, 0, 0, large);
    assert(!store.contains(true, 1, 0));
    assert(store.contains(true, 2, 0));

    auto read = [&] {
        for (int i = 0; i < 10000; ++i) {
            const auto image = store.get(false, i % 50, 270);
            assert(image.isNull() || image == small);
        }
    };
    std::thread reader(read);
    for (int i = 0; i < 10000; ++i) {
        if (i % 503 == 0) store.clearAll();
        store.put(false, i % 50, 270, small);
    }
    reader.join();
}
