#pragma once
#include "word_lookup.h"
#include <QProcess>
#include <QPushButton>

namespace readtrail {
class WordVoice : public QPushButton {
    QProcess speech_, ipa_;
    QString word_, pending_, pronunciation_;

    void refreshLabel() {
        setText(QStringLiteral("Google 朗读") + pronunciation_);
    }
public:
    explicit WordVoice(QWidget *parent) : QPushButton(parent) {
        hide();
        setToolTip(QStringLiteral("点击后将当前单词发送至 Google 翻译。音标仅供参考，多音词的读法可能不同。"));
        connect(this, &QPushButton::clicked, this, [this] {
            if (word_.isEmpty()) return;
            setEnabled(false);
            setText(QStringLiteral("正在朗读…"));
            speech_.start(QStringLiteral("desktop/speak.sh"), {"play", word_});
        });
        connect(&speech_, &QProcess::finished, this, [this](int code) {
            setEnabled(true);
            refreshLabel();
            if (code && speech_.arguments().value(1) == word_)
                setText(QStringLiteral("Google 朗读失败 · 重试") + pronunciation_);
        });
        connect(&speech_, &QProcess::errorOccurred, this, [this] {
            setEnabled(true);
            setText(QStringLiteral("朗读失败 · 重试"));
        });
        connect(&ipa_, &QProcess::finished, this, [this](int code) {
            const auto result = QString::fromUtf8(ipa_.readAllStandardOutput()).trimmed();
            if (pending_ != word_) {
                setWord(word_);
            } else if (!code && !result.isEmpty()) {
                pronunciation_ = QStringLiteral("  /%1/（推算）").arg(result);
                if (isEnabled()) refreshLabel();
            }
        });
    }
    void setWord(const QString &term) {
        word_ = englishWord(term);
        setVisible(!word_.isEmpty());
        pronunciation_.clear();
        refreshLabel();
        if (word_.isEmpty() || ipa_.state() != QProcess::NotRunning) return;
        const auto gloss = wordGloss(word_);
        if (gloss.startsWith('/')) {
            pronunciation_ = QStringLiteral("  ") + gloss.section('\n', 0, 0);
            refreshLabel();
        } else {
            pending_ = word_;
            ipa_.start(QStringLiteral("desktop/speak.sh"), {"ipa", word_});
        }
    }
};
}
