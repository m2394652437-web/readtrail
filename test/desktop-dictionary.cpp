#include "../desktop/word_lookup.h"
#include <cassert>

int main() {
    using readtrail::wordGloss;
    assert(wordGloss(" HELLO ").contains("喂"));
    assert(wordGloss("world").startsWith("/"));
    assert(wordGloss("books").contains("书"));
    assert(wordGloss("two words").isEmpty());
    assert(wordGloss("中文").isEmpty());
    assert(wordGloss("zzzzzzzzzzzzz").isEmpty());

    QFile file("vendor/ecdict/words.tsv");
    assert(file.open(QIODevice::ReadOnly));
    int index = 0;
    while (!file.atEnd()) {
        const auto line = file.readLine();
        if (index++ % 127) continue;
        const auto tab = line.indexOf('\t');
        const auto expected = QString::fromUtf8(line.mid(tab + 1)).trimmed().replace("\\n", "\n");
        assert(wordGloss(QString::fromUtf8(line.left(tab))) == expected);
    }
}
