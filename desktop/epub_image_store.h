#pragma once

#include <QBuffer>
#include <QByteArray>
#include <QHash>
#include <QImage>
#include <QImageReader>
#include <QJsonArray>
#include <QJsonValue>
#include <QMutex>
#include <QMutexLocker>
#include <QSize>
#include <QString>
#include <utility>

namespace readtrail {

class EpubImageStore final {
public:
    int setAssets(const QJsonArray &assets) {
        QHash<QString, Asset> next;
        for (const auto &val : assets) {
            const QJsonArray arr = val.toArray();
            if (arr.size() < 2) continue;
            const QString key = arr.at(0).toString();
            const QJsonValue encoded = arr.at(1);
            if (key.isEmpty() || !encoded.isString()) continue;
            const int w = arr.size() > 2 ? arr.at(2).toInt(0) : 0;
            const int h = arr.size() > 3 ? arr.at(3).toInt(0) : 0;
            const QSize size(w, h);
            next.insert(key, {encoded, size, !size.isEmpty()});
        }
        QMutexLocker lock(&mutex_);
        ++generation_;
        assets_ = std::move(next);
        return generation_;
    }

    int clear() {
        QMutexLocker lock(&mutex_);
        ++generation_;
        assets_.clear();
        return generation_;
    }

    QImage get(int gen, const QString &key, const QSize &requestedSize, QSize *outSize) const {
        QJsonValue encoded;
        {
            QMutexLocker lock(&mutex_);
            if (gen != generation_) return {};
            const auto it = assets_.constFind(key);
            if (it == assets_.constEnd()) return {};
            encoded = it->encoded;
        }

        QByteArray raw = QByteArray::fromBase64(encoded.toString().toLatin1());
        QBuffer buffer(&raw);
        buffer.open(QIODevice::ReadOnly);
        QImageReader reader(&buffer);
        QSize original = reader.size();
        if (!original.isEmpty()) {
            const QSize target = decodeSize(original, requestedSize);
            if (target != original) reader.setScaledSize(target);
        }
        QImage image = reader.read();
        if (image.isNull()) return {};
        // Some handlers only know the image dimensions after decoding.
        if (original.isEmpty()) {
            original = image.size();
            const QSize target = decodeSize(original, requestedSize);
            if (target != original)
                image = image.scaled(target, Qt::IgnoreAspectRatio, Qt::SmoothTransformation);
        }

        QMutexLocker lock(&mutex_);
        if (gen != generation_) return {};
        if (outSize) *outSize = original;
        return image;
    }

    QSize naturalSize(int gen, const QString &key) {
        QJsonValue encoded;
        {
            QMutexLocker lock(&mutex_);
            if (gen != generation_) return QSize(0, 0);
            const auto it = assets_.constFind(key);
            if (it == assets_.constEnd()) return QSize(0, 0);
            if (it->sizeKnown) return it->size;
            encoded = it->encoded;
        }

        // Older records can omit dimensions. Read image metadata without decoding the pixels.
        QByteArray raw = QByteArray::fromBase64(encoded.toString().toLatin1());
        QBuffer buffer(&raw);
        buffer.open(QIODevice::ReadOnly);
        QImageReader reader(&buffer);
        const QSize size = reader.size();

        QMutexLocker lock(&mutex_);
        if (gen != generation_) return QSize(0, 0);
        auto it = assets_.find(key);
        it->size = size.isEmpty() ? QSize(0, 0) : size;
        it->sizeKnown = true;
        return it->size;
    }

private:
    static QSize decodeSize(QSize original, QSize requested) {
        // QML can specify only one axis. Limit the other to the native size.
        if (requested.width() <= 0) requested.setWidth(original.width());
        if (requested.height() <= 0) requested.setHeight(original.height());
        if (requested.width() >= original.width() && requested.height() >= original.height())
            return original;
        return original.scaled(requested, Qt::KeepAspectRatio).expandedTo(QSize(1, 1));
    }

    struct Asset {
        QJsonValue encoded;
        QSize size;
        bool sizeKnown;
    };

    mutable QMutex mutex_;
    int generation_ = 0;
    QHash<QString, Asset> assets_;
};

} // namespace readtrail
