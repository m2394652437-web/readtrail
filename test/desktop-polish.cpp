#include "../desktop/text_reader.h"
#include <QTemporaryDir>
#include <QApplication>
#include <QTcpServer>
#include <QTcpSocket>
#include <QTest>
#include <cassert>

using namespace readtrail;

int main(int argc, char **argv) {
    QTemporaryDir temp;
    assert(temp.isValid());
    qputenv("XDG_CONFIG_HOME", temp.path().toUtf8());
    qputenv("XDG_DATA_HOME", temp.path().toUtf8());
    QApplication app(argc, argv);
    QTcpServer server;
    assert(server.listen(QHostAddress::LocalHost));
    int calls = 0;
    bool truncate = false;
    QObject::connect(&server, &QTcpServer::newConnection, [&] {
        auto *s = server.nextPendingConnection();
        QObject::connect(s, &QTcpSocket::readyRead, s, [&, s, buf = QByteArray{}]() mutable {
            buf += s->readAll();
            int i = buf.indexOf("\r\n\r\n");
            if (i < 0) return;
            QByteArray data = R"({"configured":true,"model":"alpha","polishVersion":"prompt1"})";
            if (buf.startsWith("POST /api/ai/chat ")) {
                auto req = QJsonDocument::fromJson(buf.mid(i+4));
                if (req.isNull()) return;
                assert(req["action"].toString() == "polish");
                assert(req["excerpt"].toString().startsWith("正文"));
                ++calls;
                data = "data: {\"choices\":[{\"delta\":{\"content\":\"润色完成\"}}]}\n\n";
                if (req["polishOptions"]["model"].toString() == "beta")
                    data.replace("润色完成", "另一版");
                if (!truncate) data += "data: [DONE]\n\n";
            }
            s->write("HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: " +
                     QByteArray::number(data.size()) + "\r\n\r\n" + data);
            s->disconnectFromHost();
        });
    });
    NativeTextReader reader(QUrl("http://127.0.0.1:" + QString::number(server.serverPort())));
    reader.resize(900, 700);
    reader.show();
    auto *mode = reader.findChild<QComboBox *>("polishMode");
    auto *scope = reader.findChild<QComboBox *>("polishScope");
    auto *bridge = reader.findChild<TextBridge *>();
    assert(mode && scope && bridge);
    QJsonObject book{{"id", "fixture"}, {"name", "test.md"},
                     {"blocks", QJsonArray{QJsonObject{{"text", "# 标题"}}, QJsonObject{{"text", "正文甲"}}}}};
    reader.openBookJson(book);
    assert(mode->currentIndex() == 0 && scope->currentIndex() == 1);
    mode->setCurrentIndex(1);
    assert(QTest::qWaitFor([&]{ return bridge->polishedText(1) == "润色完成"; }, 5000));
    assert(calls == 1 && bridge->model().blocks().at(1).text == "正文甲");
    mode->setCurrentIndex(2);
    book["id"] = "other";
    reader.openBookJson(book);
    assert(mode->currentIndex() == 0 && bridge->polishedText(1).isEmpty());
    book["id"] = "fixture";
    reader.openBookJson(book);
    assert(mode->currentIndex() == 2);
    assert(QTest::qWaitFor([&]{ return !bridge->polishedText(1).isEmpty(); }, 3000));
    assert(calls == 1);
    truncate = true;
    book["blocks"] = QJsonArray{QJsonObject{{"text", "# 标题"}}, QJsonObject{{"text", "正文乙"}}};
    reader.openBookJson(book);
    assert(QTest::qWaitFor([&]{ return calls == 2; }, 3000));
    QTest::qWait(300);
    assert(bridge->polishedText(1).isEmpty());
    mode->setCurrentIndex(0);
    truncate = false;
    mode->setCurrentIndex(1);
    assert(QTest::qWaitFor([&]{ return !bridge->polishedText(1).isEmpty(); }, 3000));
    assert(calls == 3);

    // Exercise each scheduling scope independently of the window size.
    mode->setCurrentIndex(0);
    book["id"] = "ranges";
    QJsonArray rows;
    for (int i = 0; i < 12; ++i)
        rows.append(QJsonObject{{"text", i == 4 ? QString("# 第二章") : QString("正文%1").arg(i)}});
    book["blocks"] = rows;
    reader.openBookJson(book);
    AutoPolish queue;
    bool idle = false;
    queue.status = [&](const QString &s) { idle = s.isEmpty(); };
    auto run = [&](int first, int last, int range, int expected) {
        queue.update(*bridge, first, last, range, true);
        idle = false;
        assert(QTest::qWaitFor([&]{ return idle; }, 5000));
        assert(calls == expected);
    };
    run(2, 2, 0, 4);
    run(3, 5, 2, 8);
    assert(queue.text(6).isEmpty());
    run(1, 1, 1, 9);
    assert(!queue.text(6).isEmpty() && queue.text(7).isEmpty());
    run(1, 1, 3, 14);
    assert(!queue.text(11).isEmpty());

    const QJsonObject beta{{"model","beta"}};
    queue.setProfile("beta-v1", "Beta", beta);
    run(1, 1, 0, 15);
    assert(queue.text(1) == "另一版" && queue.versions(1).size() == 2);
    queue.restore(1, 1);
    assert(queue.text(1) == "润色完成");
    queue.reset();
    run(1, 1, 0, 15);
    assert(queue.text(1) == "润色完成");
    queue.regenerate(1, "beta-v1", "Beta", beta);
    assert(QTest::qWaitFor([&]{ return queue.versions(1).size() == 3; }, 3000));
    assert(queue.text(1) == "另一版");
    queue.setProfile("beta-v2", "Beta new prompt", beta);
    run(1, 1, 0, 17);
    queue.setProfile("", "default", {});
    run(1, 1, 0, 17);
    assert(queue.text(1) == "润色完成");
    queue.regenerate(1, "beta-v1", "Beta", beta);
    assert(QTest::qWaitFor([&]{ return queue.text(1) == "另一版"; }, 3000));
    assert(queue.versions(1).size() == 5 && queue.text(2).isEmpty());
    queue.setProfile("legacy", "旧版", {});
    run(1, 1, 0, 18);
    assert(queue.text(1).isEmpty());

    // Keep 接入方式 visible after expanding AI settings in a short window.
    reader.resize(900, 420);
    QPushButton *appearance = nullptr;
    QPushButton *aiSettings = nullptr;
    for (auto *button : reader.findChildren<QPushButton *>()) {
        if (button->text() == "Aa") appearance = button;
        if (button->text().contains("AI 设置")) aiSettings = button;
    }
    assert(appearance && aiSettings);
    QTest::mouseClick(appearance, Qt::LeftButton);
    QScrollArea *scroll = nullptr;
    for (auto *area : reader.findChildren<QScrollArea *>())
        if (area->isAncestorOf(aiSettings)) scroll = area;
    assert(scroll);
    auto *bar = scroll->verticalScrollBar();
    assert(QTest::qWaitFor([&]{ return scroll->isVisible() && bar->maximum() > 0; }));
    bar->setValue(bar->maximum());
    assert(QTest::qWaitFor([&]{ return !aiSettings->visibleRegion().isEmpty(); }));
    QComboBox *provider = nullptr;
    for (auto *combo : scroll->findChildren<QComboBox *>())
        if (combo->findData("codex") >= 0) provider = combo;
    assert(provider && !provider->isVisible());
    QTest::mouseClick(aiSettings, Qt::LeftButton);
    assert(QTest::qWaitFor([&]{
        return provider->isVisible() && provider->visibleRegion().contains(provider->rect().center());
    }));
}
