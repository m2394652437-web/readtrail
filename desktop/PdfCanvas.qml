import QtQuick

Rectangle {
    id: root
    color: pdf ? pdf.bg : "#f8f6ef"
    clip: true
    focus: true

    readonly property real singlePageGap: 9
    readonly property real mangaSpreadGap: 6
    readonly property real defaultPadX: 16
    readonly property real defaultPadY: 12
    readonly property real minZoom: 0.1
    readonly property real maxZoom: 10.0
    readonly property real autoMaxZoom: 1.25

    property real appliedZoom: 1.0
    property int currentRotation: pdf ? pdf.rotation : 0
    property var pageLayouts: []
    property var spreadLayouts: []
    property var visibleWindow: null
    property int activePagedSpread: -1
    property real totalContentW: Math.max(1, width)
    property real totalContentH: Math.max(1, height)
    property int layoutRev: 0
    // Bridge property notifications precede documentChanged during a book switch.
    property int layoutGeneration: -1

    // Per-page texture revisions (never cleared on zoom!)
    property var readyBasePages: null
    property var baseRevMap: ({})
    property var hiDetailMap: ({})
    property var detailRequests: ({})
    property int textureRev: 0

    // Grouped search highlights by page index
    property var highlightsByPage: ({})
    property int highlightRev: 0
    property int selectionPage: -1
    property var textSelection: ({})

    property bool suppressScrollSync: false
    property bool initialFitDone: false

    // Wheel accumulator for paged manga spread turns (aligned with src/pdf.ts)
    property real pagedWheelDistance: 0
    property real lastPagedWheelAt: 0
    property int pagedWheelDirection: 0

    function clamp(val, lo, hi) {
        return Math.max(lo, Math.min(hi, val))
    }

    function maxScrollX() {
        return Math.max(0, totalContentW - flickable.width)
    }

    function maxScrollY() {
        return Math.max(0, totalContentH - flickable.height)
    }

    function isManga() {
        return !!(pdf && pdf.mangaMode)
    }

    function isMangaTiled() {
        return !!(pdf && pdf.mangaMode && pdf.mangaTiled)
    }

    function isMangaPaged() {
        return !!(pdf && pdf.mangaMode && pdf.mangaPaged && !pdf.mangaTiled)
    }

    function isMangaVerticalSpread() {
        return !!(pdf && pdf.mangaMode && !pdf.mangaPaged && !pdf.mangaTiled)
    }

    function spreadPagesForIndex(spreadIdx, count) {
        if (!pdf || count <= 0) return []
        const first = pdf.firstPageOfSpread(spreadIdx)
        if (first < 0 || first >= count) return []
        const list = [first]
        if (first + 1 < count && pdf.spreadIndexForPage(first + 1) === spreadIdx) {
            list.push(first + 1)
        }
        return list
    }

    function stopWheelScroll() {
        wheelScrollX.cancel()
        wheelScrollY.cancel()
    }

    function computeLayout(zoomVal) {
        stopWheelScroll()
        const src = pdf ? pdf.pages : []
        const count = src ? src.length : 0
        if (count <= 0) {
            pageLayouts = []
            spreadLayouts = []
            activePagedSpread = -1
            totalContentW = Math.max(1, flickable.width)
            totalContentH = Math.max(1, flickable.height)
            layoutRev += 1
            return
        }

        function scaledSize(index) {
            const page = src[index]
            return {
                w: Math.max(40, Math.round(page.w * zoomVal)),
                h: Math.max(40, Math.round(page.h * zoomVal))
            }
        }

        if (isMangaPaged()) {
            // Keep document indices without allocating placeholders for hidden pages.
            const layouts = { length: count }
            const curSpread = pdf.spreadIndexForPage(pdf.currentPage)
            activePagedSpread = curSpread
            const sp = spreadPagesForIndex(curSpread, count)
            const sizes = {}
            for (const page of sp) sizes[page] = scaledSize(page)
            let spreadW = 0
            let spreadH = 0
            if (sp.length === 1) {
                const p0 = sp[0]
                spreadW = sizes[p0].w
                spreadH = sizes[p0].h
            } else if (sp.length === 2) {
                const p0 = sp[0]
                const p1 = sp[1]
                spreadW = sizes[p0].w + sizes[p1].w
                spreadH = Math.max(sizes[p0].h, sizes[p1].h)
            }
            const contentW = Math.max(flickable.width, spreadW + 2 * defaultPadX)
            const contentH = Math.max(flickable.height, spreadH + 2 * defaultPadY)
            const leftX = Math.round((contentW - spreadW) / 2)
            const topY = Math.round((contentH - spreadH) / 2)
            if (sp.length === 1) {
                const p0 = sp[0]
                layouts[p0] = { x: leftX, y: topY, w: sizes[p0].w, h: sizes[p0].h }
            } else if (sp.length === 2) {
                // RTL: first page (p0) on the right, second page (p1) on the left, 0 gap
                const p0 = sp[0]
                const p1 = sp[1]
                layouts[p1] = {
                    x: leftX,
                    y: topY + Math.round((spreadH - sizes[p1].h) / 2),
                    w: sizes[p1].w,
                    h: sizes[p1].h
                }
                layouts[p0] = {
                    x: leftX + sizes[p1].w,
                    y: topY + Math.round((spreadH - sizes[p0].h) / 2),
                    w: sizes[p0].w,
                    h: sizes[p0].h
                }
            }
            pageLayouts = layouts
            spreadLayouts = [{ y: topY, h: spreadH, pages: sp }]
            totalContentW = contentW
            totalContentH = contentH
            layoutRev += 1
            return
        }

        const sizes = new Array(count)
        let maxW = 0
        let maxH = 0
        let sumW = 0
        for (let i = 0; i < count; ++i) {
            const size = scaledSize(i)
            sizes[i] = size
            const pw = size.w
            const ph = size.h
            if (pw > maxW) maxW = pw
            if (ph > maxH) maxH = ph
            sumW += pw
        }

        const layouts = new Array(count)

        if (isMangaTiled()) {
            const contentW = Math.max(flickable.width, sumW)
            const contentH = Math.max(flickable.height, maxH)
            let rightEdge = contentW
            for (let i = 0; i < count; ++i) {
                const s = sizes[i]
                const px = rightEdge - s.w
                layouts[i] = { x: px, y: 0, w: s.w, h: s.h }
                rightEdge = px
            }
            pageLayouts = layouts
            spreadLayouts = []
            activePagedSpread = -1
            totalContentW = contentW
            totalContentH = contentH
            layoutRev += 1
            return
        }

        if (isMangaVerticalSpread()) {
            const sCount = pdf.spreadCount()
            const groups = new Array(sCount)
            let maxSpreadW = 0
            for (let sIdx = 0; sIdx < sCount; ++sIdx) {
                const sp = spreadPagesForIndex(sIdx, count)
                let sw = 0
                let sh = 0
                for (let k = 0; k < sp.length; ++k) {
                    const sz = sizes[sp[k]]
                    sw += sz.w
                    if (sz.h > sh) sh = sz.h
                }
                groups[sIdx] = { pages: sp, w: sw, h: sh }
                if (sw > maxSpreadW) maxSpreadW = sw
            }
            const contentW = Math.max(flickable.width, maxSpreadW + 2 * defaultPadX)
            let y = defaultPadY
            const sLayouts = new Array(sCount)
            for (let sIdx = 0; sIdx < sCount; ++sIdx) {
                const g = groups[sIdx]
                const leftX = Math.round((contentW - g.w) / 2)
                if (g.pages.length === 1) {
                    const p0 = g.pages[0]
                    layouts[p0] = { x: leftX, y: y, w: sizes[p0].w, h: sizes[p0].h }
                } else if (g.pages.length === 2) {
                    // RTL: first page (p0) on the right, second page (p1) on the left, 0 gap
                    const p0 = g.pages[0]
                    const p1 = g.pages[1]
                    layouts[p1] = {
                        x: leftX,
                        y: y + Math.round((g.h - sizes[p1].h) / 2),
                        w: sizes[p1].w,
                        h: sizes[p1].h
                    }
                    layouts[p0] = {
                        x: leftX + sizes[p1].w,
                        y: y + Math.round((g.h - sizes[p0].h) / 2),
                        w: sizes[p0].w,
                        h: sizes[p0].h
                    }
                }
                sLayouts[sIdx] = { y: y, h: g.h, pages: g.pages }
                y += g.h + mangaSpreadGap
            }
            const contentH = Math.max(flickable.height, y - mangaSpreadGap + defaultPadY)
            pageLayouts = layouts
            spreadLayouts = sLayouts
            activePagedSpread = -1
            totalContentW = contentW
            totalContentH = contentH
            layoutRev += 1
            return
        }

        // Standard vertical single-page layout
        const contentW = Math.max(flickable.width, maxW + 2 * defaultPadX)
        let y = defaultPadY
        for (let j = 0; j < count; ++j) {
            const s = sizes[j]
            const px = Math.round((contentW - s.w) / 2)
            layouts[j] = { x: px, y: y, w: s.w, h: s.h }
            y += s.h + singlePageGap
        }
        const contentH = Math.max(flickable.height, y - singlePageGap + defaultPadY)

        pageLayouts = layouts
        spreadLayouts = []
        activePagedSpread = -1
        totalContentW = contentW
        totalContentH = contentH
        layoutRev += 1
    }

    function findAnchorSpread(contentYPos) {
        const spreads = spreadLayouts
        const n = spreads.length
        if (n <= 0) return { spread: 0, page: 0, fracY: 0.0 }
        let lo = 0
        let hi = n - 1
        while (lo < hi) {
            const mid = (lo + hi) >> 1
            if (spreads[mid].y + spreads[mid].h + mangaSpreadGap * 0.5 < contentYPos) {
                lo = mid + 1
            } else {
                hi = mid
            }
        }
        const sp = spreads[lo]
        const frac = sp.h > 0 ? clamp((contentYPos - sp.y) / sp.h, 0.0, 1.0) : 0.0
        const firstPg = sp.pages.length > 0 ? sp.pages[0] : 0
        return { spread: lo, page: firstPg, fracY: frac }
    }

    function findAnchorPage(contentYPos) {
        const layouts = pageLayouts
        const n = layouts.length
        if (n <= 0) return { page: 0, fracY: 0.0 }
        let lo = 0
        let hi = n - 1
        while (lo < hi) {
            const mid = (lo + hi) >> 1
            if (layouts[mid].y + layouts[mid].h + singlePageGap * 0.5 < contentYPos) {
                lo = mid + 1
            } else {
                hi = mid
            }
        }
        const p = layouts[lo]
        const frac = p.h > 0 ? clamp((contentYPos - p.y) / p.h, 0.0, 1.0) : 0.0
        return { page: lo, fracY: frac }
    }

    function findAnchorPageHorizontal(contentXPos) {
        const layouts = pageLayouts
        const n = layouts.length
        if (n <= 0) return { page: 0, fracX: 0.0 }
        // In RTL tiled mode, layouts[i].x decreases as i increases (page 0 is rightmost)
        let lo = 0
        let hi = n - 1
        while (lo < hi) {
            const mid = (lo + hi) >> 1
            if (layouts[mid].x > contentXPos) {
                lo = mid + 1
            } else {
                hi = mid
            }
        }
        const p = layouts[lo]
        const frac = p.w > 0 ? clamp((contentXPos - p.x) / p.w, 0.0, 1.0) : 0.0
        return { page: lo, fracX: frac }
    }

    function isAutoResponsiveMode(mode) {
        return mode === "auto" || mode === "page-fit" || mode === "page-width"
    }

    function applyZoomAtAnchor(nextZoom, anchorViewX, anchorViewY, markCustom) {
        stopWheelScroll()
        const clamped = clamp(nextZoom, minZoom, maxZoom)
        if (Math.abs(clamped - appliedZoom) < 0.0005) {
            if (markCustom && pdf) {
                pdf.setCustomZoom(clamped)
            } else if (pdf && Math.abs(pdf.zoom - clamped) >= 0.001) {
                pdf.setZoom(clamped)
            }
            return
        }

        const oldZoom = appliedZoom
        const oldContentW = totalContentW
        const oldContentH = totalContentH
        const anchorContentX = flickable.contentX + anchorViewX
        const anchorContentY = flickable.contentY + anchorViewY
        const relXFromCenter = (anchorContentX - oldContentW * 0.5) / oldZoom
        const relYFromCenter = (anchorContentY - oldContentH * 0.5) / oldZoom

        let vAnchor = null
        let hAnchor = null
        let sAnchor = null
        if (isMangaTiled()) {
            hAnchor = findAnchorPageHorizontal(anchorContentX)
        } else if (isMangaVerticalSpread()) {
            sAnchor = findAnchorSpread(anchorContentY)
        } else if (!isMangaPaged()) {
            vAnchor = findAnchorPage(anchorContentY)
        }

        suppressScrollSync = true
        appliedZoom = clamped
        if (pdf) {
            if (markCustom) {
                pdf.setCustomZoom(clamped)
            } else if (Math.abs(pdf.zoom - clamped) >= 0.001) {
                pdf.setZoom(clamped)
            }
        }
        computeLayout(appliedZoom)

        if (pageLayouts.length > 0) {
            let targetContentX = totalContentW * 0.5 + relXFromCenter * appliedZoom - anchorViewX
            let targetContentY = totalContentH * 0.5 + relYFromCenter * appliedZoom - anchorViewY
            if (isMangaTiled() && hAnchor) {
                const p = pageLayouts[Math.min(hAnchor.page, pageLayouts.length - 1)]
                targetContentX = p.x + hAnchor.fracX * p.w - anchorViewX
            } else if (isMangaVerticalSpread() && sAnchor && spreadLayouts.length > 0) {
                const sp = spreadLayouts[Math.min(sAnchor.spread, spreadLayouts.length - 1)]
                targetContentY = sp.y + sAnchor.fracY * sp.h - anchorViewY
            } else if (!isMangaPaged() && vAnchor) {
                const p = pageLayouts[Math.min(vAnchor.page, pageLayouts.length - 1)]
                targetContentY = p.y + vAnchor.fracY * p.h - anchorViewY
            }
            flickable.contentX = clamp(targetContentX, 0, maxScrollX())
            flickable.contentY = clamp(targetContentY, 0, maxScrollY())
        }
        suppressScrollSync = false

        updateVisiblePages()
        scheduleHiResRender()
    }

    function computePresetZoom(mode) {
        if (mode === "page-actual") return 1.0
        const src = pdf ? pdf.pages : []
        if (!src || src.length <= 0 || flickable.width <= 60 || flickable.height <= 60) return 1.0
        const idx = pdf ? clamp(pdf.currentPage, 0, src.length - 1) : 0
        let baseW = src[idx].w
        let baseH = src[idx].h
        if (isMangaVerticalSpread() || isMangaPaged()) {
            const sIdx = pdf.spreadIndexForPage(idx)
            const sp = spreadPagesForIndex(sIdx, src.length)
            if (sp.length > 0) {
                let totalW = 0
                let maxH = 0
                for (let k = 0; k < sp.length; ++k) {
                    totalW += src[sp[k]].w
                    if (src[sp[k]].h > maxH) maxH = src[sp[k]].h
                }
                if (totalW > 0) baseW = totalW
                if (maxH > 0) baseH = maxH
            }
        }
        if (baseW <= 0 || baseH <= 0) return 1.0
        const hPad = isMangaTiled() ? 0 : 2 * defaultPadX
        const vPad = isMangaTiled() ? 0 : 2 * defaultPadY
        const pageWidthScale = Math.max(minZoom, (flickable.width - hPad) / baseW)
        const pageHeightScale = Math.max(minZoom, (flickable.height - vPad) / baseH)
        if (mode === "page-width") {
            return clamp(pageWidthScale, minZoom, maxZoom)
        }
        if (mode === "page-fit") {
            return clamp(Math.min(pageWidthScale, pageHeightScale), minZoom, maxZoom)
        }
        // Automatic zoom follows PDF.js's 1.25 cap; paged manga fits both width and height.
        if (isMangaPaged()) {
            return clamp(Math.min(autoMaxZoom, pageWidthScale, pageHeightScale), minZoom, maxZoom)
        }
        return clamp(Math.min(autoMaxZoom, pageWidthScale), minZoom, maxZoom)
    }

    function handleViewportResize() {
        if (!pdf || pdf.pageCount <= 0) return
        if (flickable.width <= 60 || flickable.height <= 60) return
        let needsInitialScroll = false
        if (!initialFitDone) {
            initialFitDone = true
            needsInitialScroll = true
            const fitZ = computePresetZoom(pdf.zoomMode)
            appliedZoom = fitZ
            pdf.setZoom(fitZ)
        } else if (isAutoResponsiveMode(pdf.zoomMode)) {
            const fitZ = computePresetZoom(pdf.zoomMode)
            if (Math.abs(fitZ - appliedZoom) >= 0.0005) {
                appliedZoom = fitZ
                pdf.setZoom(fitZ)
            }
        }
        suppressScrollSync = true
        computeLayout(appliedZoom)
        if (needsInitialScroll) {
            scrollToPageInternal(pdf.currentPage)
        } else {
            flickable.contentX = clamp(flickable.contentX, 0, maxScrollX())
            flickable.contentY = clamp(flickable.contentY, 0, maxScrollY())
        }
        suppressScrollSync = false
        updateVisiblePages()
        scheduleHiResRender()
    }

    function scrollToPageInternal(pageIdx) {
        stopWheelScroll()
        if (pageLayouts.length <= 0) return
        const idx = clamp(pageIdx, 0, pageLayouts.length - 1)
        if (isMangaPaged()) {
            const targetSpread = pdf.spreadIndexForPage(idx)
            if (targetSpread !== activePagedSpread) {
                computeLayout(appliedZoom)
            }
            flickable.contentX = clamp((totalContentW - flickable.width) * 0.5, 0, maxScrollX())
            flickable.contentY = 0
            return
        }
        const p = pageLayouts[idx]
        if (isMangaTiled()) {
            flickable.contentX = clamp(p.x + p.w - flickable.width, 0, maxScrollX())
            flickable.contentY = 0
            return
        }
        flickable.contentY = clamp(p.y - defaultPadY * 0.5, 0, maxScrollY())
    }

    function scrollToPage(pageIdx) {
        if (pageLayouts.length <= 0) return
        suppressScrollSync = true
        scrollToPageInternal(pageIdx)
        suppressScrollSync = false
        updateVisiblePages()
        scheduleHiResRender()
    }

    function turnSpread(step) {
        if (!pdf || pdf.pageCount <= 0) return
        const current = pdf.spreadIndexForPage(pdf.currentPage)
        const maxSpread = Math.max(0, pdf.spreadCount() - 1)
        const target = clamp(current + step, 0, maxSpread)
        if (target === current) return
        const nextPage = pdf.firstPageOfSpread(target)
        pdf.jumpToPage(nextPage)
        pdf.reportActivity()
    }

    function syncVisibleModelFromSets(keepSet, rangePages) {
        Qt.callLater(root.syncInkPages)
        const existing = {}
        for (let r = visibleModel.count - 1; r >= 0; --r) {
            const pg = visibleModel.get(r).pageIndex
            if (!keepSet[pg]) {
                visibleModel.remove(r)
            } else {
                existing[pg] = true
            }
        }
        for (let i = 0; i < rangePages.length; ++i) {
            const p = rangePages[i]
            if (!existing[p]) {
                visibleModel.append({ pageIndex: p })
            }
        }
    }

    function updateVisiblePages() {
        const layouts = pageLayouts
        const n = layouts.length
        if (n <= 0) {
            visibleWindow = null
            visibleModel.clear()
            return
        }

        if (isMangaPaged()) {
            const curSpread = activePagedSpread >= 0
                ? activePagedSpread
                : pdf.spreadIndexForPage(pdf.currentPage)
            // Panning a zoomed spread moves its ink and detail crop, but the
            // visible cards and adjacent preloads change only on relayout.
            const cached = visibleWindow
            if (cached && cached.layouts === layouts && cached.spread === curSpread) {
                requestBaseForPages(cached.pages)
                return
            }
            const sp = spreadPagesForIndex(curSpread, n)
            const keepSet = {}
            for (let i = 0; i < sp.length; ++i) keepSet[sp[i]] = true
            syncVisibleModelFromSets(keepSet, sp)

            // Request base textures for current spread + adjacent spreads for instant turns
            const preloadPages = sp.slice()
            const maxSpread = Math.max(0, pdf.spreadCount() - 1)
            if (curSpread > 0) {
                const prevSp = spreadPagesForIndex(curSpread - 1, n)
                for (let i = 0; i < prevSp.length; ++i) preloadPages.push(prevSp[i])
            }
            if (curSpread < maxSpread) {
                const nextSp = spreadPagesForIndex(curSpread + 1, n)
                for (let i = 0; i < nextSp.length; ++i) preloadPages.push(nextSp[i])
            }
            visibleWindow = { layouts: layouts, spread: curSpread, pages: preloadPages }
            requestBaseForPages(preloadPages)
            return
        }

        const tiled = isMangaTiled()
        const spreads = !tiled && isMangaVerticalSpread()
        const rows = spreads ? spreadLayouts : layouts
        if (!rows.length) {
            visibleWindow = null
            visibleModel.clear()
            return
        }
        const start = tiled ? flickable.contentX : flickable.contentY
        const end = start + (tiled ? flickable.width : flickable.height)

        // Horizontal tiles run right to left. Vertical rows run top to bottom.
        let lo = 0
        let hi = rows.length - 1
        while (lo < hi) {
            const mid = (lo + hi) >> 1
            const row = rows[mid]
            if (tiled ? row.x > end : row.y + row.h < start) lo = mid + 1
            else hi = mid
        }
        const first = lo
        let last = first
        while (last + 1 < rows.length) {
            const next = rows[last + 1]
            if (tiled ? next.x + next.w < start : next.y > end) break
            ++last
        }

        // Layout arrays are replaced on relayout. Retry missing textures while scrolling.
        const cached = visibleWindow
        if (cached && cached.layouts === rows && cached.first === first && cached.last === last) {
            requestBaseForPages(cached.pages)
            return
        }

        // Keep two extra rows on each side, but preload only one.
        const keepSet = {}
        const pages = []
        const keepEnd = Math.min(rows.length - 1, last + 2)
        for (let i = Math.max(0, first - 2); i <= keepEnd; ++i) {
            const preload = i >= first - 1 && i <= last + 1
            if (spreads) {
                const pair = rows[i].pages
                for (let k = 0; k < pair.length; ++k) {
                    keepSet[pair[k]] = true
                    if (preload) pages.push(pair[k])
                }
            } else {
                keepSet[i] = true
                if (preload) pages.push(i)
            }
        }
        syncVisibleModelFromSets(keepSet, pages)
        visibleWindow = { layouts: rows, first: first, last: last, pages: pages }
        requestBaseForPages(pages)
    }

    function requestBaseForPages(pageList, bridge = pdf) {
        if (!bridge || pageLayouts.length <= 0 || readyBasePages === pageList) return
        const src = bridge.pages
        if (!src) return
        const dpr = Math.max(1.0, Screen.devicePixelRatio || 1.0)
        let allReady = true
        for (let i = 0; i < pageList.length; ++i) {
            const p = pageList[i]
            if (p < 0 || p >= src.length) {
                allReady = false
                continue
            }
            if (baseRevMap[p] > 0 && bridge.hasBaseTexture(p)) continue
            allReady = false
            const baseW = Math.round(src[p].w * Math.min(1.25, dpr))
            const baseH = Math.round(src[p].h * Math.min(1.25, dpr))
            bridge.requestPageRender(p, baseW, baseH, true)
        }
        if (allReady) readyBasePages = pageList
    }

    function handleBaseReady(page, rot, rev) {
        // Any base insertion can evict a page, even for another rotation.
        readyBasePages = null
        if (rot !== currentRotation) return
        baseRevMap[page] = rev
        textureRev += 1
    }

    // Page-local physical pixels. Refill half a viewport only after the
    // previous crop has less than a quarter viewport of margin left.
    function detailRegion(previous, targetW, targetH, x, y, w, h) {
        if (previous && previous.width > 0 && previous.height > 0 &&
            previous.x <= Math.max(0, x - w * 0.25) &&
            previous.y <= Math.max(0, y - h * 0.25) &&
            previous.x + previous.width >= Math.min(targetW, x + w * 1.25) &&
            previous.y + previous.height >= Math.min(targetH, y + h * 1.25))
            return previous

        const grid = 256
        const left = Math.max(0, Math.floor((x - w * 0.5) / grid) * grid)
        const top = Math.max(0, Math.floor((y - h * 0.5) / grid) * grid)
        const right = Math.min(targetW, Math.ceil((x + w * 1.5) / grid) * grid)
        const bottom = Math.min(targetH, Math.ceil((y + h * 1.5) / grid) * grid)
        return Qt.rect(left, top, Math.max(0, right - left), Math.max(0, bottom - top))
    }

    function requestHiResForVisible() {
        if (!pdf || pageLayouts.length <= 0) return
        const dpr = Math.max(1.0, Screen.devicePixelRatio || 1.0)
        const tiled = isMangaTiled()
        const paged = isMangaPaged()
        const nextRequests = {}
        const w = flickable.width * dpr
        const h = flickable.height * dpr
        for (let i = 0; i < visibleModel.count; ++i) {
            const p = visibleModel.get(i).pageIndex
            if (p < 0 || p >= pageLayouts.length) continue
            const lay = pageLayouts[p]
            if (!lay || lay.w <= 0 || lay.h <= 0) continue
            if (tiled) {
                if (lay.x + lay.w < flickable.contentX - flickable.width * 0.5 ||
                    lay.x > flickable.contentX + flickable.width * 1.5) {
                    continue
                }
            } else if (!paged) {
                if (lay.y + lay.h < flickable.contentY - flickable.height * 0.5 ||
                    lay.y > flickable.contentY + flickable.height * 1.5) {
                    continue
                }
            }
            const targetW = Math.round(lay.w * dpr)
            const targetH = Math.round(lay.h * dpr)
            // PdfBridge renders these targets in full, independent of the viewport.
            if (Math.max(targetW, targetH) <= 3200) {
                if (!pdf.requestPageRender(p, targetW, targetH, false))
                    scheduleHiResRender()
                continue
            }
            const last = detailRequests[p]
            const previous = last && last.w === targetW && last.h === targetH ? last.region : null
            const region = detailRegion(previous, targetW, targetH,
                                        (flickable.contentX - lay.x) * dpr,
                                        (flickable.contentY - lay.y) * dpr, w, h)
            // Still consult the renderer for eviction and in-flight retries.
            if (pdf.requestPageRender(p, targetW, targetH, false, region))
                nextRequests[p] = { w: targetW, h: targetH, region: region }
            else {
                if (last) nextRequests[p] = last
                scheduleHiResRender()
            }
        }
        detailRequests = nextRequests
    }

    function scheduleHiResRender() {
        // A running timer samples the latest viewport even during continuous motion.
        if (!hiResTimer.running) hiResTimer.start()
    }

    function syncCurrentPageFromScroll() {
        if (suppressScrollSync || !pdf || pageLayouts.length <= 0) return
        if (isMangaPaged()) return
        if (isMangaTiled()) {
            const probeX = flickable.contentX + flickable.width * 0.62
            const anchor = findAnchorPageHorizontal(probeX)
            if (anchor.page !== pdf.currentPage) {
                pdf.setCurrentPage(anchor.page)
            }
            return
        }
        if (isMangaVerticalSpread()) {
            const probeY = flickable.contentY + flickable.height * 0.38
            const anchor = findAnchorSpread(probeY)
            const sp = spreadLayouts[anchor.spread]
            if (sp && sp.pages.indexOf(pdf.currentPage) === -1) {
                pdf.setCurrentPage(anchor.page)
            }
            return
        }
        const probeY = flickable.contentY + flickable.height * 0.38
        const anchor = findAnchorPage(probeY)
        if (anchor.page !== pdf.currentPage) {
            pdf.setCurrentPage(anchor.page)
        }
    }

    function rebuildHighlightMap() {
        const map = {}
        const list = pdf ? pdf.searchHighlights : []
        if (list) {
            for (let i = 0; i < list.length; ++i) {
                const h = list[i]
                const pg = h.page
                if (!map[pg]) map[pg] = []
                map[pg].push(h)
            }
        }
        highlightsByPage = map
        highlightRev += 1
    }

    function pageHighlights(pageIdx, _rev) {
        return highlightsByPage[pageIdx] || []
    }

    function clearTextSelection() {
        inputArea.selecting = false
        selectionPage = -1
        textSelection = ({})
    }

    property bool writing: false
    property bool erasing: false
    onWritingChanged: {
        stopWheelScroll()
        clearTextSelection()
    }

    // Send only visible page rectangles, once per layout/scroll batch.
    function syncInkPages() {
        if (!pdf || layoutGeneration !== pdf.documentGeneration) return
        const pages = {}
        for (let i = 0; i < visibleModel.count; ++i) {
            const page = visibleModel.get(i).pageIndex
            const layout = pageLayouts[page]
            if (!layout) continue
            const x = layout.x - flickable.contentX
            const y = layout.y - flickable.contentY
            if (x < width && y < height && x + layout.w > 0 && y + layout.h > 0)
                pages[page] = Qt.rect(x, y, layout.w, layout.h)
        }
        pdf.setInkPages(pages)
    }
    onLayoutRevChanged: {
        detailRequests = ({})
        Qt.callLater(syncInkPages)
    }

    function pageTextPosition(layout, x, y) {
        return Qt.point((x + flickable.contentX - layout.x) / layout.w,
                        (y + flickable.contentY - layout.y) / layout.h)
    }

    function startTextSelection(x, y) {
        for (let i = 0; i < visibleModel.count; ++i) {
            const page = visibleModel.get(i).pageIndex
            const layout = pageLayouts[page]
            if (!layout || layout.w <= 0 || layout.h <= 0) continue
            const point = pageTextPosition(layout, x, y)
            if (point.x < 0 || point.x >= 1 || point.y < 0 || point.y >= 1) continue
            if (!pdf.beginTextSelection(page, point)) return false
            selectionPage = page
            inputArea.selectionAnchor = point
            return true
        }
        return false
    }

    function updateTextSelection(x, y) {
        const layout = pageLayouts[selectionPage]
        if (!layout || layout.w <= 0 || layout.h <= 0) return
        textSelection = pdf.selectText(selectionPage, inputArea.selectionAnchor, pageTextPosition(layout, x, y))
    }

    function pageLayoutFor(pageIdx, _rev) {
        if (pageLayouts[pageIdx]) return pageLayouts[pageIdx]
        return { x: 0, y: 0, w: 0, h: 0 }
    }

    function baseRevForPage(pageIdx, _rev) {
        return baseRevMap[pageIdx] || 0
    }

    function hiDetailForPage(pageIdx, _rev) {
        return hiDetailMap[pageIdx] || null
    }

    ListModel {
        id: visibleModel
    }

    Timer {
        id: hiResTimer
        interval: 32
        repeat: false
        onTriggered: root.requestHiResForVisible()
    }

    Connections {
        target: pdf

        function onDocumentChanged() {
            root.clearTextSelection()
            root.readyBasePages = null
            root.baseRevMap = ({})
            root.hiDetailMap = ({})
            root.textureRev += 1
            root.currentRotation = pdf.rotation
            root.initialFitDone = false
            root.activePagedSpread = -1
            root.pagedWheelDistance = 0
            root.visibleWindow = null
            visibleModel.clear()
            root.suppressScrollSync = true
            root.appliedZoom = pdf.zoom
            if (pdf.pageCount > 0 && flickable.width > 60 && flickable.height > 60) {
                const fitZ = root.computePresetZoom(pdf.zoomMode)
                root.initialFitDone = true
                root.appliedZoom = fitZ
                pdf.setZoom(fitZ)
            }
            root.computeLayout(root.appliedZoom)
            if (pdf.pageCount > 0) {
                root.scrollToPageInternal(pdf.currentPage)
            } else {
                flickable.contentX = 0
                flickable.contentY = 0
            }
            root.suppressScrollSync = false
            root.layoutGeneration = pdf.documentGeneration
            if (pdf.pageCount > 0) root.requestBaseForPages([pdf.currentPage])
            root.updateVisiblePages()
            root.scheduleHiResRender()
        }

        function onMangaChanged() {
            if (!pdf || root.layoutGeneration !== pdf.documentGeneration) return
            if (!pdf || pdf.pageCount <= 0) return
            const keepPage = pdf.currentPage
            root.pagedWheelDistance = 0
            root.activePagedSpread = -1
            if (root.isAutoResponsiveMode(pdf.zoomMode) && flickable.width > 60 && flickable.height > 60) {
                const fitZ = root.computePresetZoom(pdf.zoomMode)
                root.appliedZoom = fitZ
                pdf.setZoom(fitZ)
            }
            root.suppressScrollSync = true
            root.computeLayout(root.appliedZoom)
            root.scrollToPageInternal(keepPage)
            root.suppressScrollSync = false
            root.updateVisiblePages()
            root.scheduleHiResRender()
        }

        function onCurrentPageChanged() {
            if (!pdf || root.layoutGeneration !== pdf.documentGeneration) return
            if (!pdf || pdf.pageCount <= 0) return
            if (root.isMangaPaged()) {
                const targetSpread = pdf.spreadIndexForPage(pdf.currentPage)
                if (targetSpread !== root.activePagedSpread) {
                    if (root.isAutoResponsiveMode(pdf.zoomMode) && flickable.width > 60 && flickable.height > 60) {
                        const fitZ = root.computePresetZoom(pdf.zoomMode)
                        root.appliedZoom = fitZ
                        pdf.setZoom(fitZ)
                    }
                    root.suppressScrollSync = true
                    root.computeLayout(root.appliedZoom)
                    root.scrollToPageInternal(pdf.currentPage)
                    root.suppressScrollSync = false
                    root.updateVisiblePages()
                    root.scheduleHiResRender()
                }
            }
        }

        function onPagesChanged() {
            if (!pdf || root.layoutGeneration !== pdf.documentGeneration) return
            root.currentRotation = pdf.rotation
            root.computeLayout(root.appliedZoom)
            root.updateVisiblePages()
            root.scheduleHiResRender()
        }

        function onRotationChanged() {
            if (!pdf || root.layoutGeneration !== pdf.documentGeneration) return
            root.clearTextSelection()
            const keepPage = pdf ? pdf.currentPage : 0
            root.currentRotation = pdf.rotation
            root.readyBasePages = null
            root.baseRevMap = ({})
            root.hiDetailMap = ({})
            root.textureRev += 1
            if (pdf && pdf.pageCount > 0 && root.isAutoResponsiveMode(pdf.zoomMode) &&
                flickable.width > 60 && flickable.height > 60) {
                const fitZ = root.computePresetZoom(pdf.zoomMode)
                root.appliedZoom = fitZ
                pdf.setZoom(fitZ)
            }
            root.suppressScrollSync = true
            root.computeLayout(root.appliedZoom)
            if (pdf && pdf.pageCount > 0) {
                root.scrollToPageInternal(keepPage)
            } else {
                flickable.contentX = root.clamp(flickable.contentX, 0, root.maxScrollX())
                flickable.contentY = root.clamp(flickable.contentY, 0, root.maxScrollY())
            }
            root.suppressScrollSync = false
            root.updateVisiblePages()
            root.scheduleHiResRender()
        }

        function onZoomChanged() {
            if (!pdf || root.layoutGeneration !== pdf.documentGeneration) return
            if (Math.abs(pdf.zoom - root.appliedZoom) >= 0.001) {
                root.applyZoomAtAnchor(pdf.zoom, flickable.width * 0.5, flickable.height * 0.5, false)
            }
        }

        function onZoomModeRequested(mode) {
            if (!pdf || pdf.pageCount <= 0) return
            const fitZ = root.computePresetZoom(mode)
            root.applyZoomAtAnchor(fitZ, flickable.width * 0.5, flickable.height * 0.5, false)
        }

        function onFitWidthRequested() {
            if (!pdf || pdf.pageCount <= 0) return
            const fitZ = root.computePresetZoom("page-width")
            root.applyZoomAtAnchor(fitZ, flickable.width * 0.5, flickable.height * 0.5, false)
        }

        function onScrollToPageRequested(page) {
            root.scrollToPage(page)
        }

        function onBaseReady(page, rot, rev) {
            root.handleBaseReady(page, rot, rev)
        }

        function onHiResReady(page, rot, rev, region) {
            if (rot !== root.currentRotation) return
            if (root.hiDetailMap[page] && root.hiDetailMap[page].rev === rev) return
            root.hiDetailMap[page] = {rev: rev, region: region}
            root.textureRev += 1
        }

        function onSearchHighlightsChanged() {
            root.rebuildHighlightMap()
        }
    }

    onVisibleChanged: if (!visible) stopWheelScroll()

    onWidthChanged: handleViewportResize()

    onHeightChanged: handleViewportResize()

    Shortcut {
        sequences: [StandardKey.Copy]
        enabled: root.activeFocus && !!root.textSelection.text
        onActivated: pdf.copySelectedText(root.textSelection.text)
    }

    Keys.onPressed: function(event) {
        if (!pdf || pdf.pageCount <= 0) return
        if (event.key === Qt.Key_Escape && root.selectionPage >= 0) {
            root.clearTextSelection()
            event.accepted = true
            return
        }
        if (event.key === Qt.Key_PageUp || event.key === Qt.Key_PageDown ||
            event.key === Qt.Key_Space || event.key === Qt.Key_Home || event.key === Qt.Key_End ||
            event.key === Qt.Key_Up || event.key === Qt.Key_Down ||
            event.key === Qt.Key_Left || event.key === Qt.Key_Right) {
            root.stopWheelScroll()
        }
        const stepY = Math.max(80, flickable.height * 0.85)
        const stepX = Math.max(80, flickable.width * 0.85)

        if (isMangaPaged()) {
            const noMods = !(event.modifiers & (Qt.ControlModifier | Qt.AltModifier | Qt.MetaModifier | Qt.ShiftModifier))
            if (noMods && maxScrollX() <= 1 && event.key === Qt.Key_Left) {
                turnSpread(1)
                event.accepted = true
                return
            }
            if (noMods && maxScrollX() <= 1 && event.key === Qt.Key_Right) {
                turnSpread(-1)
                event.accepted = true
                return
            }
            if (event.key === Qt.Key_PageDown || (event.key === Qt.Key_Space && !(event.modifiers & Qt.ShiftModifier))) {
                if (maxScrollY() - flickable.contentY <= 1) {
                    turnSpread(1)
                } else {
                    flickable.contentY = clamp(flickable.contentY + stepY, 0, maxScrollY())
                    pdf.reportActivity()
                }
                event.accepted = true
                return
            }
            if (event.key === Qt.Key_PageUp || (event.key === Qt.Key_Space && (event.modifiers & Qt.ShiftModifier))) {
                if (flickable.contentY <= 1) {
                    turnSpread(-1)
                } else {
                    flickable.contentY = clamp(flickable.contentY - stepY, 0, maxScrollY())
                    pdf.reportActivity()
                }
                event.accepted = true
                return
            }
            if (event.key === Qt.Key_Home) {
                pdf.jumpToPage(0)
                pdf.reportActivity()
                event.accepted = true
                return
            }
            if (event.key === Qt.Key_End) {
                pdf.jumpToPage(pdf.pageCount - 1)
                pdf.reportActivity()
                event.accepted = true
                return
            }
        }

        if (isMangaTiled()) {
            if (event.key === Qt.Key_PageDown || (event.key === Qt.Key_Space && !(event.modifiers & Qt.ShiftModifier))) {
                flickable.contentX = clamp(flickable.contentX - stepX, 0, maxScrollX())
                pdf.reportActivity()
                event.accepted = true
                return
            }
            if (event.key === Qt.Key_PageUp || (event.key === Qt.Key_Space && (event.modifiers & Qt.ShiftModifier))) {
                flickable.contentX = clamp(flickable.contentX + stepX, 0, maxScrollX())
                pdf.reportActivity()
                event.accepted = true
                return
            }
            if (event.key === Qt.Key_Home) {
                flickable.contentX = maxScrollX()
                pdf.reportActivity()
                event.accepted = true
                return
            }
            if (event.key === Qt.Key_End) {
                flickable.contentX = 0
                pdf.reportActivity()
                event.accepted = true
                return
            }
        }

        if (event.key === Qt.Key_PageDown || (event.key === Qt.Key_Space && !(event.modifiers & Qt.ShiftModifier))) {
            flickable.contentY = clamp(flickable.contentY + stepY, 0, maxScrollY())
            pdf.reportActivity()
            event.accepted = true
        } else if (event.key === Qt.Key_PageUp || (event.key === Qt.Key_Space && (event.modifiers & Qt.ShiftModifier))) {
            flickable.contentY = clamp(flickable.contentY - stepY, 0, maxScrollY())
            pdf.reportActivity()
            event.accepted = true
        } else if (event.key === Qt.Key_Home) {
            flickable.contentY = 0
            pdf.reportActivity()
            event.accepted = true
        } else if (event.key === Qt.Key_End) {
            flickable.contentY = maxScrollY()
            pdf.reportActivity()
            event.accepted = true
        } else if (event.key === Qt.Key_Down) {
            flickable.contentY = clamp(flickable.contentY + 60, 0, maxScrollY())
            pdf.reportActivity()
            event.accepted = true
        } else if (event.key === Qt.Key_Up) {
            flickable.contentY = clamp(flickable.contentY - 60, 0, maxScrollY())
            pdf.reportActivity()
            event.accepted = true
        } else if (event.key === Qt.Key_Right) {
            flickable.contentX = clamp(flickable.contentX + 60, 0, maxScrollX())
            pdf.reportActivity()
            event.accepted = true
        } else if (event.key === Qt.Key_Left) {
            flickable.contentX = clamp(flickable.contentX - 60, 0, maxScrollX())
            pdf.reportActivity()
            event.accepted = true
        }
    }

    Flickable {
        id: flickable
        anchors.fill: parent
        contentWidth: root.totalContentW
        contentHeight: root.totalContentH
        boundsBehavior: Flickable.StopAtBounds
        interactive: false

        onContentYChanged: {
            Qt.callLater(root.syncInkPages)
            if (pdf && root.layoutGeneration !== pdf.documentGeneration) return
            if (!root.isMangaTiled()) {
                root.updateVisiblePages()
                root.syncCurrentPageFromScroll()
            }
            root.scheduleHiResRender()
        }

        onContentXChanged: {
            Qt.callLater(root.syncInkPages)
            if (pdf && root.layoutGeneration !== pdf.documentGeneration) return
            if (root.isMangaTiled()) {
                root.updateVisiblePages()
                root.syncCurrentPageFromScroll()
            }
            root.scheduleHiResRender()
        }

        Item {
            id: pageLayer
            width: flickable.contentWidth
            height: flickable.contentHeight

            Repeater {
                model: visibleModel

                Item {
                    id: pageCard
                    readonly property int pg: model.pageIndex
                    readonly property var lay: root.pageLayoutFor(pg, root.layoutRev)
                    readonly property int bRev: root.baseRevForPage(pg, root.textureRev)
                    readonly property var detail: root.hiDetailForPage(pg, root.textureRev)
                    readonly property int rot: root.currentRotation

                    x: lay.x
                    y: lay.y
                    width: lay.w
                    height: lay.h
                    visible: lay.w > 0 && lay.h > 0

                    // Sharp page drop shadow (hidden in seamless manga modes)
                    Rectangle {
                        visible: !root.isManga()
                        x: 0
                        y: 3
                        width: parent.width
                        height: parent.height
                        radius: 0
                        color: pdf ? pdf.shadow : "#1d1b140f"
                    }

                    // Paper backing (borderless in manga modes for 0px seamless spreads)
                    Rectangle {
                        anchors.fill: parent
                        radius: 0
                        color: "#ffffff"
                        border.color: pdf ? pdf.line : "#e4dfd3"
                        border.width: root.isManga() ? 0 : 1

                        // Layer 1: Base-resolution texture (always retained during zoom — zero white flash!)
                        Image {
                            id: baseImage
                            anchors.fill: parent
                            fillMode: Image.Stretch
                            cache: false
                            asynchronous: false
                            smooth: true
                            mipmap: true
                            source: pageCard.bRev > 0
                                ? ("image://pdf/base/" + pageCard.pg + "/" + pageCard.rot + "/" + pageCard.bRev)
                                : ""
                        }

                        // Layer 2: Detail at screen resolution, covering the whole page or a visible region.
                        Image {
                            x: pageCard.detail ? pageCard.detail.region.x * pageCard.width : 0
                            y: pageCard.detail ? pageCard.detail.region.y * pageCard.height : 0
                            width: pageCard.detail ? pageCard.detail.region.width * pageCard.width : 0
                            height: pageCard.detail ? pageCard.detail.region.height * pageCard.height : 0
                            fillMode: Image.Stretch
                            cache: false
                            asynchronous: false
                            smooth: true
                            mipmap: true
                            source: pageCard.detail
                                ? ("image://pdf/hi/" + pageCard.pg + "/" + pageCard.rot + "/" + pageCard.detail.rev)
                                : ""
                            visible: pageCard.detail !== null && status === Image.Ready
                        }

                        // Search highlights overlay
                        Repeater {
                            model: root.pageHighlights(pageCard.pg, root.highlightRev)

                            Rectangle {
                                x: modelData.x * pageCard.width
                                y: modelData.y * pageCard.height
                                width: Math.max(4, modelData.w * pageCard.width)
                                height: Math.max(4, modelData.h * pageCard.height)
                                radius: 0
                                color: modelData.current ? "#66e07a1f" : "#4cf2c94c"
                                border.color: modelData.current ? "#d96200" : "transparent"
                                border.width: modelData.current ? 1.5 : 0
                            }
                        }

                        Repeater {
                            model: root.selectionPage === pageCard.pg ? (root.textSelection.rectangles || []) : []

                            Rectangle {
                                x: modelData.x * pageCard.width
                                y: modelData.y * pageCard.height
                                width: modelData.width * pageCard.width
                                height: modelData.height * pageCard.height
                                color: "#604a90e2"
                            }
                        }
                    }
                }
            }
        }
    }

    ReaderScroll {
        id: wheelScrollX
        view: flickable
        horizontal: true
        maximum: root.maxScrollX()
    }

    ReaderScroll {
        id: wheelScrollY
        view: flickable
        maximum: root.maxScrollY()
    }

    // Mouse wheel, Ctrl+wheel zoom, text selection, and drag-to-pan
    MouseArea {
        id: inputArea
        anchors.fill: parent
        acceptedButtons: Qt.LeftButton | Qt.MiddleButton
        hoverEnabled: false

        property bool panning: false
        property bool selecting: false
        property point selectionAnchor
        property real lastMouseX: 0
        property real lastMouseY: 0

        cursorShape: {
            if (panning) return Qt.ClosedHandCursor
            if (root.erasing || root.writing) return Qt.CrossCursor
            if (selecting) return Qt.IBeamCursor
            if (flickable.contentWidth > flickable.width + 2) return Qt.OpenHandCursor
            return Qt.ArrowCursor
        }

        onPressed: function(mouse) {
            root.forceActiveFocus()
            root.stopWheelScroll()
            root.clearTextSelection()
            if (pdf && mouse.button === Qt.LeftButton && root.startTextSelection(mouse.x, mouse.y)) {
                selecting = true
                return
            }
            if (flickable.contentWidth > flickable.width + 2 || flickable.contentHeight > flickable.height + 2) {
                panning = true
                lastMouseX = mouse.x
                lastMouseY = mouse.y
            }
        }

        onPositionChanged: function(mouse) {
            if (selecting) {
                root.updateTextSelection(mouse.x, mouse.y)
                return
            }
            if (!panning) return
            const dx = mouse.x - lastMouseX
            const dy = mouse.y - lastMouseY
            lastMouseX = mouse.x
            lastMouseY = mouse.y
            flickable.contentX = root.clamp(flickable.contentX - dx, 0, root.maxScrollX())
            flickable.contentY = root.clamp(flickable.contentY - dy, 0, root.maxScrollY())
            if (pdf) pdf.reportActivity()
        }

        onReleased: function(mouse) {
            if (selecting) root.updateTextSelection(mouse.x, mouse.y)
            selecting = false
            panning = false
        }

        onCanceled: {
            if (selecting) root.clearTextSelection()
            panning = false
        }

        onWheel: function(wheel) {
            root.forceActiveFocus()
            if (!pdf || pdf.pageCount <= 0) {
                wheel.accepted = true
                return
            }

            if (wheel.modifiers & Qt.ControlModifier) {
                let angleY = wheel.angleDelta.y
                if (angleY === 0 && wheel.pixelDelta.y !== 0) {
                    angleY = wheel.pixelDelta.y * 2.0
                }
                if (angleY !== 0) {
                    const steps = angleY / 120.0
                    const factor = Math.pow(1.1, steps)
                    root.applyZoomAtAnchor(root.appliedZoom * factor, wheel.x, wheel.y, true)
                    pdf.reportActivity()
                }
                wheel.accepted = true
                return
            }

            // A small pixel delta alongside a full notch can come from a Wayland mouse wheel.
            const useAngleY = wheel.pixelDelta.y === 0 || (Math.abs(wheel.pixelDelta.y) < 30 && Math.abs(wheel.angleDelta.y) >= 120)
            const useAngleX = wheel.pixelDelta.x === 0 || (Math.abs(wheel.pixelDelta.x) < 30 && Math.abs(wheel.angleDelta.x) >= 120)
            let dy = useAngleY ? wheel.angleDelta.y : (wheel.pixelDelta.y * 1.35)
            let dx = useAngleX ? wheel.angleDelta.x : (wheel.pixelDelta.x * 1.35)
            const hasShift = !!(wheel.modifiers & Qt.ShiftModifier)
            const hasOtherMod = !!(wheel.modifiers & (Qt.AltModifier | Qt.MetaModifier))
            const animate = !root.isMangaPaged() && (dx === 0 || useAngleX) && (dy === 0 || useAngleY)
            if (!animate) root.stopWheelScroll()

            if (root.isMangaTiled() && !hasShift && !hasOtherMod && Math.abs(dy) > Math.abs(dx)) {
                if (root.maxScrollX() > 0) {
                    // Downward wheel (dy < 0) moves left (contentX decreases) towards higher RTL pages
                    if (animate) {
                        wheelScrollX.scrollByAngle(dy)
                    } else {
                        flickable.contentX = root.clamp(flickable.contentX + dy, 0, root.maxScrollX())
                    }
                    pdf.reportActivity()
                }
                wheel.accepted = true
                return
            }

            if (root.isMangaPaged() && !hasShift && !hasOtherMod && Math.abs(dy) > Math.abs(dx)) {
                const direction = dy < 0 ? 1 : -1
                const remaining = direction > 0
                    ? (root.maxScrollY() - flickable.contentY)
                    : flickable.contentY
                if (remaining > 2) {
                    root.pagedWheelDistance = 0
                    flickable.contentY = root.clamp(flickable.contentY - dy, 0, root.maxScrollY())
                    pdf.reportActivity()
                } else {
                    const now = Date.now()
                    const discreteNotch = useAngleY && Math.abs(wheel.angleDelta.y) >= 60
                    if (discreteNotch) {
                        root.pagedWheelDistance = 0
                        root.pagedWheelDirection = direction
                        root.lastPagedWheelAt = now
                        const spreads = Math.max(1, Math.round(Math.abs(wheel.angleDelta.y) / 120))
                        root.turnSpread(direction * spreads)
                    } else {
                        if (root.pagedWheelDirection !== direction || now - root.lastPagedWheelAt > 350) {
                            root.pagedWheelDistance = 0
                        }
                        root.pagedWheelDirection = direction
                        root.lastPagedWheelAt = now
                        const stepDist = wheel.pixelDelta.y !== 0
                            ? Math.abs(wheel.pixelDelta.y)
                            : Math.abs(wheel.angleDelta.y)
                        root.pagedWheelDistance += stepDist
                        if (root.pagedWheelDistance >= 24) {
                            root.pagedWheelDistance = 0
                            root.turnSpread(direction)
                        }
                    }
                }
                wheel.accepted = true
                return
            }

            if (hasShift && dx === 0) {
                dx = dy
                dy = 0
            }

            if (dx !== 0 || dy !== 0) {
                if (animate) {
                    wheelScrollX.scrollByAngle(-dx)
                    wheelScrollY.scrollByAngle(-dy)
                } else {
                    if (dx !== 0) flickable.contentX = root.clamp(flickable.contentX - dx, 0, root.maxScrollX())
                    if (dy !== 0) flickable.contentY = root.clamp(flickable.contentY - dy, 0, root.maxScrollY())
                }
                pdf.reportActivity()
            }
            wheel.accepted = true
        }
    }

    TransientScrollIndicator { view: flickable }
    TransientScrollIndicator { view: flickable; horizontal: true }

    // Loading / error overlay
    Rectangle {
        visible: pdf ? (pdf.loading || (pdf.pageCount === 0 && pdf.statusText.length > 0)) : false
        anchors.fill: parent
        color: pdf ? pdf.bg : "#f8f6ef"

        Text {
            anchors.centerIn: parent
            text: pdf ? pdf.statusText : ""
            color: pdf ? pdf.ink2 : "#6f6a5e"
            font.pixelSize: 15
        }
    }
}
