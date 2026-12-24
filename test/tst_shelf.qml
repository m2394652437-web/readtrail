import QtQuick
import QtTest
import "../desktop"

TestCase {
    name: "ShelfMotion"
    when: windowShown
    property QtObject bridge: QtObject {
        property var tiles: []
        property string folderId: "root"
        property real zoom: 1
        property bool benchmarking: false
        property bool isDark: false
        property bool selectionMode: false
        property string emptyText: ""
        property color bg: "white"
        property color shadow: "gray"
        property color placeholderTop: "white"
        property color placeholderBottom: "gray"
        property color placeholderText: "black"
        property color ink: "black"
        property color ink2: "black"
        property color line: "gray"
        property color accent: "green"
        property color onAccent
        property color emptyDashed: "gray"
        property bool busy: false
        signal tileSelectionChanged(int gridIndex, string key, bool selected)
        signal coverReady(string bookId, string fileUrl)
        signal scrollToY(real y)
        signal cancelDragRequested()
        signal moveBooksToFolder(var keys, string targetFolderKey)
        signal startFolderOpen(real x, real y, real w, real h, int count, int lean, var items)
        signal startFolderClose(string key, var items, real y, var origin)
        function reportTransitionActive(active) { busy = active }
        function setDraggingState(active) {}
        property bool manualSort: true
        function canDropIntoFolder(key, id) { return id !== "blocked" }
        property var requested: []
        function requestCover(id) { requested.push(id) }
        function setScrollY(y) {}
    }
    ShelfCanvas { id: shelf; width: 650; height: 400 }

    function findCard(node, key) {
        if (node.itemKey === key) return node
        for (const child of node.children) {
            const card = findCard(child, key)
            if (card) return card
        }
        return null
    }

    function test_bufferAcrossResizeAndSort() {
        const books = []
        for (let i = 0; i < 100; ++i)
            books.push({key:"resize"+i, id:"resize"+i, title:"Book"})
        bridge.folderId = "resize"
        bridge.tiles = books
        function checkWindow(y) {
            bridge.scrollToY(y)
            const first = shelf.bufferStart(y) * shelf.columns
            const end = Math.min(books.length, shelf.bufferEnd(y) * shelf.columns)
            compare(shelf.bufferedCards.length, end-first)
            for (let i = 0; i < books.length; ++i) {
                const card = findCard(shelf, books[i].key)
                compare(card.inBuffer, i >= first && i < end)
            }
        }
        checkWindow(0)
        shelf.width = 980
        shelf.height = 580
        checkWindow(0)
        checkWindow(shelf.rowHeight * 4)
        books.reverse()
        bridge.tiles = books.slice()
        checkWindow(shelf.rowHeight * 4)
        shelf.width = 650
        shelf.height = 400
        checkWindow(shelf.maxScrollY)
        bridge.tiles = []
        compare(shelf.bufferedCards.length, 0)
        wait(100)
    }

    function test_bufferedCardsAndFiltering() {
        const books = []
        for (let i = 0; i < 240; ++i)
            books.push({key: "b"+i, id: String(i), title: "Book "+i})
        bridge.folderId = "buffered"
        bridge.tiles = books
        bridge.scrollToY(0)
        const first = findCard(shelf, "b0")
        const last = findCard(shelf, "b239")
        verify(first.visualsLoaded && !last.visualsLoaded)
        const cover = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="
        bridge.coverReady("239", cover)
        compare(last.resolvedBookCover, "")
        bridge.scrollToY(shelf.maxScrollY)
        verify(!first.visualsLoaded && last.visualsLoaded)
        compare(last.resolvedBookCover, cover)
        bridge.scrollToY(0)
        verify(first.visualsLoaded && !last.visualsLoaded)
        bridge.tiles = [books[4], books[5], books[100], books[199]]
        compare(shelf.tileCount, 4)
        compare(shelf.hitTestCard(shelf.gridX(2)+1, shelf.gridTop+1).key, "b100")
        bridge.tiles = []
        compare(shelf.tileCount, 0)
    }

    SignalSpy { id: dropChanges; target: shelf; signalName: "dropKindChanged" }
    function test_dragTargetStaysActive() {
        bridge.folderId = "drag"
        bridge.tiles = [{key:"src", id:"src", title:"Book"},
                        {key:"mid", id:"mid", title:"Other"},
                        {key:"dest", id:"folder", title:"Folder", folder:true},
                        {key:"blocked", id:"blocked", title:"Blocked", folder:true}]
        bridge.scrollToY(0)
        shelf.dragKey = "src"
        shelf.dragIndex = 0
        shelf.dragging = true
        const x = shelf.gridX(2) + shelf.cardWidth / 2
        const y = shelf.gridTop + 20
        dropChanges.clear()
        for (let i = 0; i < 10; ++i) shelf.updateDropTarget(x+i, y)
        compare(dropChanges.count, 1)
        compare(shelf.dropKind, "into")
        compare(shelf.dropTargetId, "folder")
        shelf.updateDropTarget(shelf.gridX(2)+1, y)
        compare(shelf.dropKind, "insert")
        compare(shelf.dropInsertIndex, 2)
        compare(shelf.dropTargetKey, "")
        compare(shelf.dropTargetId, "")
        shelf.updateDropTarget(shelf.gridX(3)+shelf.cardWidth/2, y)
        compare(shelf.dropInsertIndex, 4)
        shelf.updateDropTarget(shelf.gridX(0)+1, y)
        compare(shelf.dropKind, "")
        compare(shelf.dropInsertIndex, -1)
        shelf.updateDropTarget(x, y)
        shelf.updateDropTarget(x, 0)
        compare(shelf.dropKind, "")
        shelf.updateDropTarget(x, y)
        shelf.cancelDrag()
        compare(shelf.dropKind, "")
        compare(shelf.dropTargetId, "")
    }

    function test_densePilePreview() {
        bridge.folderId = "dense"
        for (const n of [128, 129, 500, 12, 3, 2, 1]) {
            const pile = []
            for (let i = 0; i < n; ++i) pile.push({id:"dense"+i, url:""})
            bridge.tiles = [{key:"group:dense", id:"dense", title:"Pile", folder:true, pileCovers:pile}]
            bridge.scrollToY(0)
            bridge.requested = []
            shelf.requestVisibleCovers()
            const card = findCard(shelf, "group:dense")
            compare(card.folderPile.length, n)
            function previewIds() {
                const ids = []
                function collect(node) {
                    if (node.entry) ids.push(node.entry.id)
                    for (const child of node.children) collect(child)
                }
                collect(card)
                return ids
            }
            const requested = bridge.requested.slice()
            const ids = previewIds()
            compare(ids.length, Math.min(n, 128))
            compare(ids, requested)
            for (let i = 0; i < ids.length; ++i) {
                if (i) verify(Number(ids[i].slice(5)) > Number(ids[i-1].slice(5)))
                if (i < 8) compare(ids[i], "dense"+i)
                if (i >= ids.length-8) compare(ids[i], "dense"+(n-ids.length+i))
            }
            shelf.hoveredKey = card.itemKey
            compare(previewIds(), ids)
            shelf.hoveredKey = ""
            compare(previewIds(), ids)
        }
    }

    function test_scrollCoverRequests() {
        const books = [{key:"group:g", id:"g", title:"Group", folder:true,
                        pileCovers:[{id:"inside", url:""}]}]
        for (let i = 0; i < 100; ++i)
            books.push({key:"k"+i, id:"scroll"+i, title:"Book"})
        bridge.folderId = "scrollRequests"
        bridge.tiles = books
        bridge.scrollToY(0)
        bridge.requested = []
        bridge.scrollToY(1)
        bridge.scrollToY(2)
        compare(bridge.requested.length, 0)
        bridge.scrollToY(shelf.maxScrollY)
        verify(bridge.requested.includes("scroll99"))
        bridge.scrollToY(0)
        verify(bridge.requested.includes("inside"))
        books[1] = {key:"changed", id:"replacement", title:"New"}
        bridge.tiles = books.slice()
        verify(bridge.requested.includes("replacement"))
    }

    function test_pointerStateAcrossBuffer() {
        const books = [{key:"group:top", id:"top", title:"Top", folder:true}]
        for (let i = 0; i < 100; ++i)
            books.push({key:"p"+i, id:"p"+i, title:"Book"})
        bridge.folderId = "pointer"
        bridge.tiles = books
        bridge.scrollToY(0)
        const folder = findCard(shelf, "group:top")
        const source = findCard(shelf, "p0")
        shelf.hoveredKey = folder.itemKey
        verify(folder.isHovered)
        bridge.scrollToY(shelf.maxScrollY)
        verify(!folder.isHovered)
        bridge.scrollToY(0)
        verify(folder.isHovered)
        shelf.hoveredKey = ""
        shelf.dragKey = source.itemKey
        shelf.dragIndex = 1
        shelf.dragging = true
        shelf.dropKind = "into"
        shelf.dropTargetKey = folder.itemKey
        verify(folder.isDropTarget && !folder.isHovered)
        bridge.scrollToY(shelf.maxScrollY)
        verify(source.visualsLoaded && !folder.isDropTarget)
        compare(source.opacity, 0)
        shelf.cancelDrag()
        verify(!source.visualsLoaded)
        compare(source.opacity, 1)
        bridge.scrollToY(0)
        verify(!folder.isDropTarget)
    }

    function test_coverBurstDuringFan() {
        const cover = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="
        bridge.folderId = "coverBurst"
        bridge.tiles = [{key:"group:fan", id:"fan", title:"Group", folder:true,
                         pileCovers:[{id:"fanBook", url:""}, {id:"other", url:""}, {id:"third", url:""}, {id:"fourth", url:""}]},
                        {key:"single", id:"single", title:"Book"}]
        bridge.scrollToY(0)
        shelf.hoveredKey = "group:fan"
        const folder = findCard(shelf, "group:fan")
        const single = findCard(shelf, "single")
        function findLayer(node) {
            if (node.entry && node.entry.id === "fanBook") return node
            for (const child of node.children) {
                const layer = findLayer(child)
                if (layer) return layer
            }
            return null
        }
        const layer = findLayer(folder)
        verify(!!layer)
        const revision = shelf.coverRev
        bridge.coverReady("fanBook", "")
        bridge.coverReady("single", cover)
        bridge.coverReady("fanBook", cover)
        compare(shelf.resolveCoverUrl("fanBook", ""), cover)
        tryCompare(shelf, "coverRev", revision + 1)
        compare(layer.coverUrl, cover)
        compare(single.resolvedBookCover, cover)
        tryVerify(() => layer.x > 0)
        shelf.hoveredKey = ""
        tryCompare(layer, "x", 0)
        bridge.coverReady("fanBook", "")
        tryCompare(layer, "coverUrl", "")
    }

    function test_gridAfterReorder() {
        const books = []
        for (let i = 0; i < 60; ++i)
            books.push({key: "b"+i, id: String(i), title: "Book "+i})
        bridge.folderId = "sorted"
        bridge.tiles = books
        const sorted = books.slice(1).reverse()
        sorted.splice(1, 0, {key: "new", id: "new", title: "New"})
        bridge.tiles = sorted
        bridge.scrollToY(0)
        compare(shelf.hitTestCard(shelf.gridX(1)+1, shelf.gridTop+1).key, "new")
        compare(shelf.hitTestCard(shelf.gridX(1)-1, shelf.gridTop+1), null)
        shelf.dragKey = "new"
        shelf.dragIndex = 1
        shelf.dragging = true
        shelf.updateDropTarget(shelf.gridX(3)+1, shelf.gridTop+1)
        compare(shelf.dropInsertIndex, 3)
        shelf.cancelDrag()

        for (const y of [0, shelf.rowHeight + 43, shelf.maxScrollY]) {
            bridge.requested = []
            bridge.scrollToY(y)
            const covers = [], visible = []
            for (let i = 0; i < sorted.length; ++i) {
                const top = shelf.gridY(i) - y
                if (top + shelf.cardHeight >= -shelf.rowHeight && top <= shelf.height + shelf.rowHeight)
                    covers.push(sorted[i].id)
                if (top + shelf.coverHeight >= 0 && top <= shelf.height)
                    visible.push(sorted[i].key)
            }
            compare(bridge.requested, covers)
            compare(shelf.captureVisibleItems("").map(item => item.key), visible)
        }
    }

    function test_selectionAfterReorder() {
        bridge.selectionMode = true
        bridge.folderId = "selection"
        const parent = {key: "__parent__", id: "", title: "Up", folder: true, parentPile: true}
        const a = {key: "a", id: "1", title: "First"}
        const b = {key: "b", id: "2", title: "Second"}
        bridge.tiles = [parent, a, b]
        bridge.tiles = [parent, b, a]
        const revision = shelf.pileRev
        const first = findCard(shelf, "a")
        const second = findCard(shelf, "b")
        bridge.tileSelectionChanged(1, "b", true)
        verify(second.isSelected && !first.isSelected)
        bridge.tileSelectionChanged(2, "b", true)
        verify(!first.isSelected)
        bridge.tileSelectionChanged(1, "b", false)
        verify(!second.isSelected)
        compare(shelf.pileRev, revision)
        bridge.selectionMode = false
    }

    function test_reorderAroundViewport() {
        bridge.folderId = "reorderMotion"
        const books = []
        for (let i = 0; i < 200; ++i)
            books.push({key:"r"+i, id:"r"+i, title:"Book"})
        bridge.tiles = books
        bridge.scrollToY(shelf.maxScrollY / 2)
        tryVerify(() => !shelf.resizing)
        const far = findCard(shelf, "r0")
        const near = findCard(shelf, "r100")
        const before = near.y
        bridge.tiles = books.slice().reverse()
        compare(far.y, shelf.gridY(199))
        verify(!far.visualsLoaded)
        compare(near.y, before)
        tryCompare(near, "y", shelf.gridY(99))
        bridge.scrollToY(shelf.maxScrollY)
        verify(far.visualsLoaded)
        bridge.tiles = books.slice()
        verify(far.y > shelf.gridY(0))
        tryCompare(far, "y", shelf.gridY(0))
        bridge.scrollToY(0)
        verify(far.visualsLoaded)
    }

    function test_searchFlightsStayBuffered() {
        bridge.folderId = "searchFlights"
        bridge.tiles = [{key:"group:g", id:"g", title:"Group", folder:true}]
        bridge.scrollToY(0)
        tryVerify(() => !shelf.resizing)
        const books = []
        for (let i = 0; i < 200; ++i)
            books.push({key:"s"+i, id:"s"+i, title:"Book", homeFolderKey:"group:g"})
        bridge.tiles = books
        const first = findCard(shelf, "s0")
        const last = findCard(shelf, "s199")
        verify(first.flightActive && first.visualsLoaded)
        verify(!last.flightActive && !last.visualsLoaded)
        bridge.scrollToY(shelf.maxScrollY)
        verify(!last.flightActive && last.visualsLoaded)
        tryVerify(() => !first.flightActive && !first.visualsLoaded)
        bridge.scrollToY(0)
        verify(!first.flightActive && first.visualsLoaded)
    }

    function test_reorderWithMetadataAndAdditions() {
        bridge.folderId = "metadata"
        const a = {key:"a", id:"a", title:"A"}
        const b = {key:"b", id:"b", title:"B"}
        bridge.tiles = [a, b]
        bridge.scrollToY(0)
        const card = findCard(shelf, "b")
        bridge.tiles = [{key:"b", id:"b", title:"Updated", subtitle:"Author", progress:0.6},
                        {key:"c", id:"c", title:"C"}, a, {key:"d", id:"d", title:"D"}]
        compare(card.itemTitle, "Updated")
        compare(card.subtitleText, "Author")
        compare(card.readProgress, 0.6)
        compare(shelf.modelRows, [1, 2, 0, 3])
        bridge.tiles = [a, b]
        compare(card.subtitleText, "")
        compare(card.readProgress, 0)
        tryCompare(card, "x", shelf.gridX(1))
    }

    function test_switchAndScroll() {
        const books = []
        for (let i = 0; i < 30; ++i)
            books.push({key: "b"+i, id: String(i), title: "Book "+i})
        bridge.folderId = "books"
        bridge.tiles = books
        bridge.startFolderOpen(120, 100, 80, 110, 3, 0, [])
        const first = findCard(shelf, "b0")
        const last = findCard(shelf, "b29")
        verify(first.flightActive)
        const flight = first.openFlightAnim
        verify(flight !== null)
        compare(last.openFlightAnim, null)
        bridge.startFolderOpen(110, 90, 80, 110, 3, 0, [])
        compare(first.openFlightAnim, flight)
        compare(first.poseRemaining, 1)
        tryVerify(() => first.remaining < 1 && first.remaining > 0)
        verify(first.poseRemaining > 0 && first.poseRemaining < 1)
        verify(Math.abs(first.poseRemaining + shelf.settle(1 - first.remaining) - 1) < 0.000001)
        verify(!last.flightActive)
        tryCompare(bridge, "busy", false, 1500)
        compare(first.remaining, 0)
        compare(first.openFlightAnim, null)
        compare(first.poseRemaining, 0)
        verify(!first.flightActive)
        bridge.scrollToY(shelf.maxScrollY)
        verify(!last.flightActive)
        bridge.startFolderOpen(120, 100, 80, 110, 3, 0, [])
        bridge.folderId = "root"
        bridge.tiles = [books[0]]
        bridge.startFolderClose("b0", [{x: 50, y: 20, width: 90, height: 120}], 0, {width: 0})
        verify(shelf.closingAnimActive && !shelf.openingAnimActive)
        tryCompare(bridge, "busy", false, 1500)
        verify(shelf.flipEnabled && !shelf.closingAnimActive)
    }

    function test_moveBooksToFolderAnimation() {
        const folder = {key: "group:f1", id: "f1", title: "Folder", folder: true}
        const b0 = {key: "book:0", id: "0", title: "Zero"}
        const b1 = {key: "book:1", id: "1", title: "One"}
        bridge.folderId = "moveAnim"
        bridge.tiles = [folder, b0, b1]
        bridge.scrollToY(0)
        tryVerify(() => !shelf.resizing)

        // 1. Menu / batch move into folder launches flight + catch pulse on existing folder delegate
        const folderCard = findCard(shelf, "group:f1")
        verify(!!folderCard)
        bridge.moveBooksToFolder(["book:0"], "group:f1")
        bridge.tiles = [folder, b1]
        verify(shelf.flipEnabled)
        tryVerify(() => folderCard.catchScale > 1.0, 1000)
        tryCompare(folderCard, "catchScale", 1.0, 1000)

        // 2. Drag drop into folder launches ghost flight immediately and suppresses duplicate on sync
        bridge.tiles = [folder, b0, b1]
        tryVerify(() => shelf.flipEnabled)
        verify(shelf.flyGhostIntoFolder("book:0", "group:f1", shelf.gridX(1), shelf.gridTop, "0", "", "Zero"))
        compare(shelf.draggedMovedKey, "book:0")
        bridge.tiles = [folder, b1]
        compare(shelf.draggedMovedKey, "")
        tryVerify(() => folderCard.catchScale > 1.0, 1000)
        tryCompare(folderCard, "catchScale", 1.0, 1000)

        // 3. Drag settle returns false when already at slot, true when offset
        compare(shelf.settleDragGhost(shelf.gridX(0), shelf.gridTop, 0, "f1", "", "Folder"), false)
        compare(shelf.settleDragGhost(shelf.gridX(1) + 40, shelf.gridTop + 20, 0, "f1", "", "Folder"), true)
    }

    function test_liveReorderSlideDuringDrag() {
        const items = [
            {key: "a", id: "a", title: "A"},
            {key: "b", id: "b", title: "B"},
            {key: "c", id: "c", title: "C"},
            {key: "d", id: "d", title: "D"}
        ]
        bridge.folderId = "liveSlide"
        bridge.tiles = items
        bridge.scrollToY(0)
        tryVerify(() => !shelf.resizing)
        // Same-folder sync enables FLIP animations
        bridge.tiles = items.slice()
        verify(shelf.flipEnabled)

        const cardA = findCard(shelf, "a")
        const cardB = findCard(shelf, "b")
        const cardC = findCard(shelf, "c")
        const cardD = findCard(shelf, "d")

        // Drag A (0) forward to insertIdx 2 (target slot 1)
        shelf.dragKey = "a"
        shelf.dragIndex = 0
        shelf.dragging = true
        shelf.updateDropTarget(shelf.gridX(1) + shelf.cardWidth * 0.75, shelf.gridTop + 20)
        compare(shelf.dropKind, "insert")
        compare(shelf.dropInsertIndex, 2)
        compare(cardA.visualGridIndex, 1)
        compare(cardB.visualGridIndex, 0)
        compare(cardC.visualGridIndex, 2)
        compare(cardD.visualGridIndex, 3)
        tryCompare(cardB, "x", shelf.gridX(0), 600)
        tryCompare(cardA, "x", shelf.gridX(1), 600)

        // Drag D (3) backward to insertIdx 1 (target slot 1)
        shelf.dragKey = "d"
        shelf.dragIndex = 3
        shelf.updateDropTarget(shelf.gridX(1) + 4, shelf.gridTop + 20)
        compare(shelf.dropKind, "insert")
        compare(shelf.dropInsertIndex, 1)
        compare(cardA.visualGridIndex, 0)
        compare(cardB.visualGridIndex, 2)
        compare(cardC.visualGridIndex, 3)
        compare(cardD.visualGridIndex, 1)
        tryCompare(cardB, "x", shelf.gridX(2), 600)
        tryCompare(cardC, "x", shelf.gridX(3), 600)

        // Cancel drag restores resting visual order
        shelf.cancelDrag()
        compare(cardA.visualGridIndex, 0)
        compare(cardB.visualGridIndex, 1)
        compare(cardC.visualGridIndex, 2)
        compare(cardD.visualGridIndex, 3)
    }
}
