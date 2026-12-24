#pragma once

#include <QHash>
#include <QImage>
#include <QMutex>
#include <QMutexLocker>
#include <algorithm>
#include <list>

namespace readtrail {

class PdfTextureStore final {
public:
    static constexpr qint64 kMaxBaseBytes = 64LL * 1024 * 1024;
    static constexpr int kMaxBaseCount = 64;
    static constexpr qint64 kMaxHiResBytes = 192LL * 1024 * 1024;
    static constexpr int kMaxHiResCount = 48;

    void put(bool isBase, int page, int rotation, const QImage &image) {
        if (image.isNull()) return;
        QMutexLocker lock(&mutex_);
        auto &cache = isBase ? base_ : hiRes_;
        const quint64 key = makeKey(page, rotation);
        const qint64 bytes = std::max<qint64>(1, image.sizeInBytes());
        auto it = cache.map.find(key);
        if (it != cache.map.end()) {
            const auto node = it.value();
            cache.totalBytes -= node->bytes;
            node->image = image;
            node->bytes = bytes;
            cache.lru.splice(cache.lru.begin(), cache.lru, node);
        } else {
            cache.lru.push_front(Entry{key, image, bytes});
            cache.map.insert(key, cache.lru.begin());
        }
        cache.totalBytes += bytes;

        const qint64 maxBytes = isBase ? kMaxBaseBytes : kMaxHiResBytes;
        const int maxCount = isBase ? kMaxBaseCount : kMaxHiResCount;
        while (!cache.lru.empty() &&
               (cache.totalBytes > maxBytes || int(cache.lru.size()) > maxCount)) {
            const auto &back = cache.lru.back();
            cache.totalBytes -= back.bytes;
            cache.map.remove(back.key);
            cache.lru.pop_back();
        }
    }

    QImage get(bool isBase, int page, int rotation) const {
        QMutexLocker lock(&mutex_);
        auto &cache = isBase ? base_ : hiRes_;
        const quint64 key = makeKey(page, rotation);
        auto it = cache.map.find(key);
        if (it == cache.map.end()) return {};
        cache.lru.splice(cache.lru.begin(), cache.lru, it.value());
        return it.value()->image;
    }

    bool contains(bool isBase, int page, int rotation) const {
        QMutexLocker lock(&mutex_);
        const auto &cache = isBase ? base_ : hiRes_;
        return cache.map.contains(makeKey(page, rotation));
    }

    void clearAll() {
        QMutexLocker lock(&mutex_);
        base_.map.clear();
        base_.lru.clear();
        base_.totalBytes = 0;
        hiRes_.map.clear();
        hiRes_.lru.clear();
        hiRes_.totalBytes = 0;
    }

private:
    struct Entry {
        quint64 key;
        QImage image;
        qint64 bytes = 0;
    };

    struct LruCache {
        std::list<Entry> lru;
        QHash<quint64, std::list<Entry>::iterator> map;
        qint64 totalBytes = 0;
    };

    static constexpr quint64 makeKey(int page, int rotation) {
        // Preserve both 32-bit values without formatting strings under the lock.
        return (quint64(quint32(page)) << 32) | quint32(rotation);
    }

    mutable QMutex mutex_;
    mutable LruCache base_;
    mutable LruCache hiRes_;
};

} // namespace readtrail
