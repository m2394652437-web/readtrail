#include "../desktop/live_session.h"
// c++ -std=c++20 -O2 -fPIC test/desktop-text.cpp $(pkg-config --cflags --libs Qt6Core) -o /tmp/desktop-text && /tmp/desktop-text
#include "../desktop/text_position.h"
#include "../desktop/text_search.h"
#include <cassert>

using namespace readtrail;
struct Block { QString text; int offset = 0; };

int main() {
    LiveSessionCursor cursor;
    const QJsonObject live{{"start", "active"}}, old{{"start", "old"}};
    const QJsonObject first{{"block", 1}}, second{{"block", 2}};
    QJsonObject record{{"sessions", QJsonArray{old, live}}};
    cursor.update(record, "active", first);
    cursor.update(record, "active", second);
    cursor.update(record, "active", second);
    auto sessions = record.value("sessions").toArray();
    assert(sessions.at(0) == old && sessions.at(1).toObject().value("to") == second);
    record.insert("sessions", QJsonArray{live, live, old});
    cursor.reset();
    cursor.update(record, "active", first);
    sessions = record.value("sessions").toArray();
    assert(sessions.at(0).toObject().value("to") == first && sessions.at(1) == live);
    cursor.update(record, "missing", second);
    assert(record.value("sessions").toArray() == sessions);
    cursor.update(record, "old", second);
    assert(record.value("sessions").toArray().at(2).toObject().value("to") == second);

    QVector<Block> blocks;
    assert(indexAtOrBefore(blocks, 0, &Block::offset) == -1);
    blocks = {{"😀Ab", 1}, {"Cd", 5}, {"", 7}, {"abcd", 7}};
    assert(indexAtOrBefore(blocks, 0, &Block::offset) == -1);
    assert(indexAtOrBefore(blocks, 4, &Block::offset) == 0);
    assert(indexAtOrBefore(blocks, 7, &Block::offset) == 3);
    assert(indexAtOrBefore(blocks, 100, &Block::offset) == 3);

    QVector<SearchHit> hits;
    searchTextBlocks(blocks, " abCD ", hits);
    assert(hits.size() == 2);
    assert(hits[0].block == 0 && hits[0].start == 2 && hits[0].length == 2);
    assert(hits[0].preview.endsWith("AbCd"));
    assert(hits[1].block == 3 && hits[1].start == 0 && hits[1].length == 4);
    searchTextBlocks(blocks, "da", hits);
    assert(hits.empty());
    searchTextBlocks(blocks, "d", hits);
    assert(hits.size() == 2);
    searchTextBlocks(blocks, "  ", hits);
    assert(hits.empty());
    blocks = {{QString(210, 'a')}, {"a"}};
    searchTextBlocks(blocks, "aa", hits);
    assert(hits.size() == 100 && hits.last().start == 198);
    blocks = {{"😃北方北方风和"}, {"日丽风和日丽"}, {"abCDefABCdef"}, {"𐐀abc"}};
    searchTextBlocks(blocks, "北方", hits);
    assert(hits.size() == 2 && hits[0].start == 2 && hits[1].start == 4);
    searchTextBlocks(blocks, "风和日丽", hits);
    assert(hits.size() == 2 && hits[0].start == 6 && hits[0].length == 2);
    assert(hits[1].block == 1 && hits[1].start == 2 && hits[1].length == 4);
    searchTextBlocks(blocks, "abcdef", hits);
    assert(hits.size() == 2 && hits[0].start == 0 && hits[1].start == 6);
    searchTextBlocks(blocks, "𐐨ABC", hits);
    assert(hits.size() == 1 && hits[0].block == 3 && hits[0].length == 5);
    return 0;
}
