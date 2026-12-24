// QT_QPA_PLATFORM=offscreen /usr/lib/qt6/bin/qmltestrunner -input test/tst_pdfscroll.qml
import QtQuick
import QtTest
import "../desktop"

TestCase {
    name: "PdfScroll"
    when: windowShown
    property var pdf: null
    property var textBridge: null
    TextCanvas { id: reader; width: 600; height: 800 }

    ListModel { id: blocks }

    function test_textArrowScroll() {
        const view = reader.children.find(child => child instanceof ListView)
        const html = "Long paragraph ".repeat(200)
        blocks.append({ plainText: html, richHtml: html, blockIndex: 0,
                        headingLevel: 0, isBlank: false, images: [] })
        view.model = blocks
        try {
            tryVerify(() => view.contentHeight > view.height)
            view.positionViewAtBeginning()
            const start = view.contentY
            const editor = view.itemAtIndex(0).children[0].children.find(child => child instanceof TextEdit)
            for (const target of [reader, view, editor]) {
                target.forceActiveFocus()
                keyClick(Qt.Key_Down)
                tryVerify(() => Math.abs(view.contentY - start - 40) < 0.01, 1000)
                keyClick(Qt.Key_Up)
                tryVerify(() => Math.abs(view.contentY - start) < 0.01, 1000)
            }
            view.contentY = view.maximumY - 10
            keyClick(Qt.Key_Down)
            tryCompare(view, "contentY", view.maximumY)
            view.contentY = view.minimumY + 10
            keyClick(Qt.Key_Up)
            tryCompare(view, "contentY", view.minimumY)
        } finally {
            view.model = null
            blocks.clear()
        }
    }
    PdfCanvas { id: canvas; width: 600; height: 800 }

    QtObject {
        id: pagedBridge
        signal documentChanged()
        signal mangaChanged()
        signal zoomChanged()
        signal zoomModeRequested(string mode)
        signal fitWidthRequested()
        signal scrollToPageRequested(int page)
        signal baseReady(int page, int rot, int rev)
        signal hiResReady(int page, int rot, int rev, rect region)
        signal searchHighlightsChanged()
        property bool mangaMode: true
        property bool mangaPaged: true
        property bool mangaTiled: false
        property int currentPage: 0
        property int pageCount: pages.length
        property var pages: []
        property string bg: "white"
        property string ink2: "black"
        property string statusText: ""
        property int rotation: 0
        property color shadow: "gray"
        property color line: "black"
        property var requests: []
        function spreadCount() { return Math.ceil(pageCount / 2) }
        function requestPageRender(page, w, h, base) { requests.push(page) }
        function firstPageOfSpread(i) { return i * 2 }
        function spreadIndexForPage(i) { return Math.floor(i / 2) }
    }

    function test_pagedSpreadLayout() {
        let reads = 0
        const rows = []
        for (let i = 0; i < 5001; ++i)
            rows.push({ get w() { ++reads; return 200 }, h: i % 2 ? 300 : 400 })
        pagedBridge.pages = rows
        pdf = pagedBridge
        try {
            pdf.currentPage = 4999
            canvas.computeLayout(1.5)
            compare(reads, 2)
            compare(canvas.pageLayouts.length, 5001)
            const right = canvas.pageLayouts[4998]
            const left = canvas.pageLayouts[4999]
            compare(right.x, left.x + 300)
            compare(left.y, right.y + 75)

            pdf.currentPage = 5000
            canvas.computeLayout(1)
            compare(reads, 3)
            compare(canvas.pageLayoutFor(4998, canvas.layoutRev).w, 0)
            compare(canvas.pageLayouts[5000].x, 200)
            pdf.mangaMode = false
            canvas.computeLayout(1)
            compare(canvas.pageLayouts[0].w, 200)
            verify(canvas.pageLayouts[5000].y > canvas.pageLayouts[4999].y)
        } finally {
            pdf = null
            canvas.computeLayout(1)
        }
    }

    function test_pagedWindowReuse() {
        pagedBridge.mangaMode = true
        pagedBridge.pages = Array(7).fill({w: 500, h: 1200})
        pagedBridge.requests = []
        pdf = pagedBridge
        try {
            pdf.currentPage = 2
            canvas.computeLayout(1)
            canvas.updateVisiblePages()
            const initial = canvas.visibleWindow
            compare(initial.pages, [2, 3, 0, 1, 4, 5])
            pdf.requests = []
            canvas.updateVisiblePages()
            verify(canvas.visibleWindow === initial)
            // Missing textures must still get another request.
            compare(pdf.requests, initial.pages)

            pdf.currentPage = 6
            canvas.computeLayout(1)
            canvas.updateVisiblePages()
            compare(canvas.visibleWindow.pages, [6, 4, 5])
            const last = canvas.visibleWindow
            canvas.computeLayout(2)
            canvas.updateVisiblePages()
            verify(canvas.visibleWindow !== last)
        } finally {
            pdf = null
            canvas.computeLayout(1)
            canvas.updateVisiblePages()
        }
    }

    Flickable {
        id: viewport
        width: 200
        height: 200
        contentWidth: 1200
        contentHeight: 1200
    }
    ReaderScroll {
        id: motion
        view: viewport
        minimum: -20
        maximum: 1000
    }

    function test_wheelMotion() {
        motion.horizontal = false
        viewport.contentY = 0
        motion.scrollByAngle(120)
        tryVerify(() => viewport.contentY > 0 && viewport.contentY < 192)
        motion.scrollByAngle(120)
        tryCompare(motion, "running", false)
        fuzzyCompare(viewport.contentY, 384, 0.001)

        motion.scrollByAngle(120)
        tryVerify(() => viewport.contentY > 385)
        const turn = viewport.contentY
        motion.scrollByAngle(-120)
        tryCompare(motion, "running", false)
        fuzzyCompare(viewport.contentY, turn - 192, 0.001)

        motion.scrollByAngle(-480)
        tryCompare(motion, "running", false)
        compare(viewport.contentY, -20)
        motion.horizontal = true
        viewport.contentX = 950
        motion.scrollByAngle(120)
        tryCompare(motion, "running", false)
        compare(viewport.contentX, 1000)
        motion.scrollByAngle(-120)
        motion.cancel()
        motion.scrollByAngle(-60)
        tryCompare(motion, "running", false)
        fuzzyCompare(viewport.contentX, 904, 0.001)
        compare(viewport.contentY, -20)
    }

    function test_baseTextureReuse() {
        const rows = []
        for (let i = 0; i < 6; ++i)
            rows.push({ x: 0, y: i * 610, w: 500, h: 600 })
        let checks = 0
        let missing = -1
        const requests = []
        const bridge = {
            pages: rows,
            hasBaseTexture: function(page) { ++checks; return page !== missing },
            requestPageRender: function(page) { requests.push(page) }
        }
        canvas.pageLayouts = rows
        const pages = [0, 1, 2]
        canvas.baseRevMap = {0: 1, 1: 1, 2: 1, 3: 1}
        for (let i = 0; i < 120; ++i) {
            canvas.requestBaseForPages(pages, bridge)
        }
        compare(checks, 3)
        compare(requests, [])

        // An unrelated render can evict a visible texture. Retry until it arrives.
        missing = 1
        canvas.handleBaseReady(5, 0, 1)
        canvas.requestBaseForPages(pages, bridge)
        canvas.requestBaseForPages(pages, bridge)
        compare(requests, [1, 1])
        missing = -1
        canvas.handleBaseReady(1, 0, 2)
        canvas.requestBaseForPages(pages, bridge)
        const recovered = checks
        canvas.requestBaseForPages(pages, bridge)
        compare(checks, recovered)
        canvas.requestBaseForPages([1, 2, 3], bridge)
        compare(checks, recovered + 3)
        canvas.handleBaseReady(5, 90, 2)
        compare(canvas.readyBasePages, null)
        compare(canvas.baseRevMap[5], 1)
        canvas.baseRevMap = ({})
        canvas.pageLayouts = []
        canvas.updateVisiblePages()
    }

    function test_detailRegion() {
        function sameRect(a, b) {
            return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
        }
        // Follow a large page in both directions, including viewport overhang.
        for (const horizontal of [false, true]) {
            let previous = null
            let baseline = null
            let changes = 0
            let originalChanges = 0
            const size = 8192
            const w = 960
            const h = 800
            for (let frame = 0; frame <= 480; ++frame) {
                const offset = Math.min(frame, 480 - frame) * 32 - 128
                const x = horizontal ? offset : 384
                const y = horizontal ? 384 : offset
                const region = canvas.detailRegion(previous, size, size, x, y, w, h)
                const fresh = canvas.detailRegion(null, size, size, x, y, w, h)
                if (!previous || !sameRect(previous, region)) ++changes
                if (!baseline || !sameRect(baseline, fresh)) ++originalChanges
                verify(region.x >= 0 && region.y >= 0)
                verify(region.x + region.width <= size && region.y + region.height <= size)
                verify(region.x <= Math.max(0, x - w / 4))
                verify(region.y <= Math.max(0, y - h / 4))
                verify(region.x + region.width >= Math.min(size, x + 1.25 * w))
                verify(region.y + region.height >= Math.min(size, y + 1.25 * h))
                previous = region
                baseline = fresh
            }
            compare(originalChanges, horizontal ? 107 : 109)
            verify(changes < originalChanges)
        }
    }

    function test_detailInvalidation() {
        const first = canvas.detailRegion(null, 4096, 5120, 0, 0, 800, 600)
        const jumped = canvas.detailRegion(first, 4096, 5120, 3296.5, 4520.5, 800, 600)
        compare(jumped.x + jumped.width, 4096)
        compare(jumped.y + jumped.height, 5120)
        canvas.detailRequests = {0: {w: 4096, h: 5120, region: jumped}}
        canvas.layoutRev += 1
        verify(!canvas.detailRequests[0])
    }

    function test_windowReuse() {
        const rows = []
        for (let i = 0; i < 12; ++i)
            rows.push({ x: 0, y: i * 610, w: 500, h: 600 })
        canvas.pageLayouts = rows
        canvas.updateVisiblePages()
        const initial = canvas.visibleWindow
        compare(initial.pages, [0, 1, 2])
        canvas.updateVisiblePages()
        verify(initial === canvas.visibleWindow)

        canvas.height = 1400
        canvas.updateVisiblePages()
        compare(canvas.visibleWindow.pages, [0, 1, 2, 3])
        const expanded = canvas.visibleWindow
        canvas.pageLayouts = rows.slice()
        canvas.updateVisiblePages()
        verify(expanded !== canvas.visibleWindow)

        canvas.pageLayouts = []
        canvas.updateVisiblePages()
        compare(canvas.visibleWindow, null)
    }
}
