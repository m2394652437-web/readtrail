#pragma once
#include <QFile>
#include <QRegularExpression>

namespace readtrail {
inline QString englishWord(QString term) {
    static const QRegularExpression pattern(QStringLiteral("^[a-z][a-z'-]{0,79}$"));
    term = term.trimmed().toLower().replace(QChar(0x2019), QLatin1Char('\''));
    return pattern.match(term).hasMatch() ? term : QString{};
}

// Search complete records without loading the dictionary into the UI process.
inline QString wordGloss(const QString &term) {
    const auto key = englishWord(term).toLatin1();
    QFile file(QStringLiteral("vendor/ecdict/words.tsv"));
    if (key.isEmpty() || !file.open(QIODevice::ReadOnly)) return {};
    qint64 low = 0, high = file.size();
    while (low < high) {
        const auto mid = low + (high - low) / 2;
        if (!file.seek(mid)) return {};
        if (mid > low) file.readLine();
        if (file.pos() >= high) file.seek(low);
        const auto start = file.pos();
        const auto line = file.readLine();
        if (line.isEmpty()) return {};
        const auto tab = line.indexOf('\t');
        const auto word = line.left(tab);
        if (word == key)
            return QString::fromUtf8(line.mid(tab + 1)).trimmed().replace(QStringLiteral("\\n"), QStringLiteral("\n"));
        if (word < key) low = file.pos();
        else high = start;
    }
    return {};
}
}
