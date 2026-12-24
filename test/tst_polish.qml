import QtQuick
import QtTest
import QtCore
import "../desktop"
TestCase {
    name: "Polish"
    when: windowShown
    visible: true
    width: 600; height: 300
    property var textBridge: bridge
    ListModel { id: blocks }
    QtObject {
        id: bridge
        property int polishMode: 0
        property int polishRevision: 0
        property string copied: ""
        function copyText(value) { copied = value }
        property string action: ""
        function polishAction(i,key) { action=i + ":" + key }
        property color surface2: "gray"
        property int calls: 0
        property int first: -1
        property int last: -1
        property int fontSize: 20
        property int readingWidth: 600
        property string readingFont: "Serif"
        property real lineHeight: 1.85
        property string statusText: ""
        property bool loading: false
        property var blockModel: blocks
        property color bg: "white"
        property color ink: "black"
        property color ink2: "black"
        property color paper: "white"
        property color line: "black"
        property color surface: "white"
        property color lineStrong: "black"
        property color accent: "red"
        signal documentReset()
        signal scrollToBlockRequested(int blockIndex)
        function reportVisibleBlock(i) {}
        function blockPlainText(i) { return blocks.get(i).plainText }
        function hasUnderlineInSelection(a,b,c) { return false }
        function hasUnderlineInRange(a,b,c,d) { return false }
        function polishedText(i) { return calls ? "润色" + i : "" }
        function polishViewport(a,b) { first=a;last=b;calls++;polishRevision++ }
    }
    TextCanvas {
        id: reader
        width: 600; height: 300
        menuSettingsFile: StandardPaths.writableLocation(StandardPaths.CacheLocation) + "/menu-test-" + Date.now() + ".ini"
    }
    function test_range() {
        for(let i=0;i<60;i++) blocks.append({plainText:"原文",richHtml:"原文",blockIndex:i,headingLevel:0,isBlank:false,images:[]})
        bridge.polishMode=1
        tryCompare(bridge, "first",0)
        verify(bridge.last<20)
        const view=reader.children.find(c=>c instanceof ListView)
        const column=view.itemAtIndex(0).children[0]
        const draft = findChild(column, "draftEditor")
        verify(draft instanceof TextEdit)
        const editor = column.children.find(c => c instanceof TextEdit && c !== draft)
        tryCompare(editor, "visible", false)
        waitForRendering(draft, 100)
        const start = draft.positionToRectangle(0)
        const end = draft.positionToRectangle(2)
        mouseDrag(draft, start.x + 1, start.y + start.height / 2, end.x - start.x, 0)
        compare(draft.selectedText, "润色")
        const copy = findChild(reader, "draftCopy")
        tryCompare(copy, "visible", true)
        compare(editor.visible, false)
        mouseClick(copy)
        compare(bridge.copied, "润色")
        compare(editor.visible, false)
        mouseClick(draft, 10, 8)
        tryCompare(editor,"visible",true)
        for (const key of ["retry","other","compare"]) {
            mouseClick(key === "other" ? editor : draft, 10, 8, Qt.RightButton)
            compare(reader.polishMenuBlock, 0)
            mouseClick(findChild(reader, "polish-" + key))
            compare(bridge.action, "0:" + key)
            compare(reader.polishMenuBlock, -1)
        }
        // Long-press and drag menu item to reorder without triggering action
        bridge.action = ""
        mouseClick(draft, 10, 8, Qt.RightButton)
        compare(reader.polishMenuBlock, 0)
        const retryBtn = findChild(reader, "polish-retry")
        mousePress(retryBtn, 20, 18)
        wait(400)
        mouseMove(retryBtn, 20, 56)
        mouseRelease(retryBtn, 20, 56)
        compare(reader.polishMenuOrder, ["other", "retry", "compare"])
        compare(bridge.action, "")
        compare(reader.polishMenuBlock, 0)
        mouseClick(findChild(reader, "polish-other"))
        compare(bridge.action, "0:other")
        compare(reader.polishMenuBlock, -1)
        // Long-press and drag horizontally in selection popup to reorder buttons
        reader.draftSelection = false
        reader.popupVisible = true
        reader.popupX = 10
        reader.popupY = 10
        const noteBtn = findChild(reader, "selection-note")
        verify(!!noteBtn && noteBtn.visible)
        const notePos = noteBtn.mapToItem(reader, 26, 25)
        mousePress(reader, notePos.x, notePos.y)
        wait(400)
        mouseMove(reader, notePos.x + 60, notePos.y)
        mouseRelease(reader, notePos.x + 60, notePos.y)
        compare(reader.selectionMenuOrder[0], "vocab")
        compare(reader.selectionMenuOrder[1], "note")
        verify(reader.popupVisible)
        reader.popupVisible = false
        reader.selectionMenuOrder = reader.selectionKeys.slice()
        reader.popupVisible = true
        compare(reader.selectionMenuOrder[0], "vocab")
        const translateBtn = findChild(reader, "selection-translate")
        const pos = translateBtn.mapToItem(reader, 26, 25)
        mousePress(reader, pos.x, pos.y)
        wait(400)
        verify(translateBtn.isDragged)
        mouseMove(reader, 20, pos.y)
        mouseRelease(reader, 20, pos.y)
        compare(reader.selectionMenuOrder[0], "translate")
        verify(reader.popupVisible)
        reader.popupVisible = false
        reader.popupVisible = true
        const more = findChild(reader, "selection-customize")
        const done = findChild(reader, "selection-done")
        mouseClick(more)
        verify(done.visible)
        mouseClick(findChild(reader, "toggle-translate"))
        mouseClick(done)
        verify(!translateBtn.visible && noteBtn.visible)
        reader.popupVisible = false
        reader.hiddenActions = []
        reader.popupVisible = true
        verify(!translateBtn.visible)
        mouseClick(more)
        for (const key of reader.selectionKeys) {
            if (key !== "translate") mouseClick(findChild(reader, "toggle-" + key))
        }
        mouseClick(done)
        verify(more.visible && !noteBtn.visible)
        mouseClick(more)
        mouseClick(findChild(reader, "selection-restore"))
        mouseClick(done)
        verify(translateBtn.visible && noteBtn.visible)
        compare(reader.selectionMenuOrder[0], "translate")
        reader.popupVisible = false
        // Real mouseDrag single-paragraph selection on body editor
        bridge.polishMode = 0
        bridge.scrollToBlockRequested(0)
        waitForRendering(reader, 100)
        const del0 = view.itemAtIndex(0)
        const del1 = view.itemAtIndex(1)
        verify(!!del0 && !!del1 && !!del0.bodyEditor && !!del1.bodyEditor)
        const p0 = del0.bodyEditor.positionToRectangle(0)
        const p0End = del0.bodyEditor.positionToRectangle(2)
        const g0 = del0.bodyEditor.mapToItem(reader, p0.x + 1, p0.y + p0.height / 2)
        const g0End = del0.bodyEditor.mapToItem(reader, p0End.x + 1, p0End.y + p0End.height / 2)
        mouseDrag(reader, g0.x, g0.y, g0End.x - g0.x, 0)
        compare(del0.bodyEditor.selectedText, "原文")
        verify(reader.popupVisible && !reader.crossSelActive)
        reader.clearSelectionAndHide()

        // Real mouseDrag cross-paragraph selection across block 0 -> block 1
        const p1End = del1.bodyEditor.positionToRectangle(2)
        const g1End = del1.bodyEditor.mapToItem(reader, p1End.x + 1, p1End.y + p1End.height / 2)
        mouseDrag(reader, g0.x, g0.y, g1End.x - g0.x, g1End.y - g0.y)
        verify(reader.crossSelActive && reader.popupVisible)
        compare(reader.popupBlockIndex, 0)
        compare(reader.popupEndBlockIndex, 1)
        compare(reader.popupSelectedText, "原文\n\n原文")
        reader.clearSelectionAndHide()
        verify(!reader.crossSelActive && !reader.popupVisible)
        bridge.polishMode = 1
        bridge.scrollToBlockRequested(25)
        tryVerify(()=>bridge.first>10)
        compare(bridge.first,view.indexAt(200,view.contentY))
        bridge.polishMode=2
        wait(700)
        verify(bridge.calls<10)
    }
}
